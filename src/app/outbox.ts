/**
 * The Outbox: the only writer of reply receipts, and the only path from the domain to a Channel.
 *
 * `send` keeps a receipt and records the right to send in one transaction, so a message either exists in the record and
 * will be attempted, or does not exist at all. The `reply` effect then sends it through its Source. A message is dropped
 * only when its conversation can never receive it, never because attempting it was inconvenient.
 */
import type { OutboundMessage, Outbox as OutboxPort, ReplyStatus } from '../core/ports.ts'
import { Later, type Effects } from './effects.ts'
import type { SourceRegistry } from './registry.ts'
import type { Store, Receipt } from './store.ts'
import type { HealthBoard } from './health.ts'

const channelKey = (message: OutboundMessage): string =>
  `${message.channel.source}:${message.channel.thread}:${JSON.stringify(message.channel.address)}`

/**
 * The receipts of the messages the Engine and Sources queued. Idempotent by id: an id queued before keeps its first
 * message, so a retried accept never sends a second acknowledgement.
 */
export class Outbox implements OutboxPort {
  private readonly store: Store
  private readonly registry: SourceRegistry
  private readonly health: HealthBoard
  private readonly effects: Effects

  constructor(store: Store, registry: SourceRegistry, health: HealthBoard, effects: Effects) {
    this.store = store
    this.registry = registry
    this.health = health
    this.effects = effects
    this.effects.register('reply', {
      concurrency: 1,
      backoffMs: 5_000,
      maxMs: 300_000,
      ordered: true,
      handler: payload => this.deliver(payload as OutboundMessage),
    })
  }

  /** Queue a message idempotently and record its receipt, both inside the caller's transaction. */
  send(message: OutboundMessage): void {
    const receipt: Receipt = {
      id: message.id, status: 'pending', attempts: 0, failures: 0, due: null,
      channel: message.channel, text: message.text, kind: message.kind, at: new Date().toISOString(),
      ...message.ticketId ? { ticketId: message.ticketId } : {},
    }
    this.store.receiptAdd(receipt)
    this.effects.enqueue('reply', message.id, message)
  }

  status(id: string): ReplyStatus | undefined { return this.store.receipt(id)?.status }

  /** Withdraw a message that has not gone out; a withdrawn message settles as dropped, never queued again. */
  withdraw(id: string): void { this.store.receiptWithdraw(id) }

  /**
   * Send one message: wait behind an earlier message of its own Ticket to the same conversation, drop it when the
   * conversation is gone, and retry anything else.
   */
  private async deliver(message: OutboundMessage): Promise<void> {
    const receipt = this.store.receipt(message.id)
    if (!receipt || receipt.status !== 'pending') return
    if (this.store.receiptBehind(message.ticketId, channelKey(message), message.id)) throw new Later(5_000, 'An earlier message waits')
    const result = await this.registry.send(message)
    if (result === 'sent') { this.store.receiptSettle(message.id, 'sent'); this.health.ok('reply'); return }
    if (result === 'waiting') throw new Later(5_000, 'The Source is off or unreachable')
    this.store.receiptSettle(message.id, 'dropped', result === 'gone' ? 'channelGone' : 'channelIgnored')
  }
}
