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
 * How long a message may keep giving way to an earlier one before it takes its own turn.
 *
 * A deferral is not a failure, so nothing else would ever release a queue whose head cannot go out. Ten minutes keeps
 * ordinary ordering in place and lets a wedged conversation recover without a person noticing it was stuck.
 */
const BEHIND_DEADLINE_MS = 10 * 60_000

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

  /** Give a pending message a fresh attempt now, without waiting for its backoff. */
  retry(id: string): boolean {
    const receipt = this.store.receipt(id)
    if (!receipt || receipt.status !== 'pending') return false
    const message: OutboundMessage = {
      id: receipt.id, channel: receipt.channel, text: receipt.text, kind: receipt.kind as OutboundMessage['kind'],
      ...receipt.ticketId ? { ticketId: receipt.ticketId } : {},
    }
    this.effects.enqueue('reply', id, message)
    return true
  }

  /**
   * Send one message: wait behind an earlier message of its own Ticket to the same conversation, drop it when the
   * conversation is gone, and retry anything else.
   */
  private async deliver(message: OutboundMessage): Promise<void> {
    const receipt = this.store.receipt(message.id)
    if (!receipt || receipt.status !== 'pending') return
    if (this.waitsBehind(receipt, message)) throw new Later(5_000, 'An earlier message waits')
    let result: 'sent' | 'gone' | 'waiting'
    try {
      result = await this.registry.send(message)
    } catch (error) {
      // A delivery that failed (as opposed to a Source that is merely off) is a failed attempt on the receipt too:
      // the panel shows it, and later messages stop waiting behind this one after the threshold.
      this.store.receiptAttempt(message.id, error instanceof Error ? error.message : String(error),
        new Date(Date.now() + 5_000).toISOString())
      throw error
    }
    if (result === 'sent') { this.store.receiptSettle(message.id, 'sent'); this.health.ok('reply'); return }
    if (result === 'waiting') throw new Later(5_000, 'The Source is off or unreachable')
    this.store.receiptSettle(message.id, 'dropped', result === 'gone' ? 'channelGone' : 'channelIgnored')
  }

  /**
   * Whether this message must still give way, and for how long it may keep doing so.
   *
   * Waiting behind an earlier message keeps a conversation in order. Waiting forever does not: if the head of the queue
   * cannot go out — a Source that keeps answering `waiting`, a stuck turn — then everything behind it would defer for
   * ever, silently, because a deferral is not a failure. So a message stops giving way after `BEHIND_DEADLINE_MS` and
   * takes its own turn: a late reply is a smaller problem than a muted conversation.
   */
  private waitsBehind(receipt: Receipt, message: OutboundMessage): boolean {
    const waitedMs = Date.now() - Date.parse(receipt.at)
    if (Number.isFinite(waitedMs) && waitedMs > BEHIND_DEADLINE_MS) return false
    return this.store.receiptBehind(message.ticketId, channelKey(message), message.id)
  }
}
