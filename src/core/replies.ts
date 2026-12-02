/** Replies: the Engine's own messages to Channels, each by the rule that allows it. */
import { DOMAIN_CAPS, truncateWords } from './caps.ts'
import { UserError } from './errors.ts'
import { latestAssignment, liveTicket, ticketOutcome, type Trigger } from './model.ts'
import type { ReplyStatus } from './ports.ts'
import { EnginePart } from './part.ts'
import { key } from './ids.ts'

/**
 * A message for a Channel, by purpose: an Executor's acknowledgement of a person's request it works on, the answer to a
 * person's question once the worker reported it, the result of a Ticket that is `ready`, `completed`, `merged` or
 * `dropped`, or the Ticket's current question for a person (`attention`). When `ticketId` is omitted, the Ticket the
 * Trigger reached is used.
 */
export type ReplyRequest =
  | { purpose: 'acknowledgement'; ticketId: string; triggerId: string; text: string }
  | { purpose: 'answer' | 'result' | 'attention'; ticketId?: string; triggerId?: string; question?: string; text: string }

/** A queued message: its id, whether it went out, and whether an earlier request had queued it already. */
export interface Reply { id: string; status: ReplyStatus | undefined; reused: boolean }

/**
 * Replies writes the Engine's messages through the Outbox port. Each purpose has its own rule, which is the whole point:
 * an agent that can post anywhere will post everywhere, so a result may only be sent for a Ticket that has one, an
 * answer only for a question the worker took up, and every message is queued under a deterministic id so it goes out once.
 */
export class Replies extends EnginePart {
  /**
   * Queue a message for the Channel its purpose names: an acknowledgement or an answer goes where that person's message
   * was written, attention where the message that raised the question was, and a result to the conversation the Ticket
   * started in. Each message is queued at most once.
   * @throws UserError when the Ticket or Trigger is unknown, or the purpose's rule refuses it.
   */
  reply(request: ReplyRequest): Reply {
    return request.purpose === 'acknowledgement' ? this.acknowledge(request) : this.answer(request)
  }

  /** Queue the acknowledgement an accept carries where the message that started the Ticket was written. */
  acknowledgeAccepted(ticketId: string, trigger: Trigger, text: string): void {
    if (trigger.channel && trigger.human) {
      const capped = truncateWords(text, DOMAIN_CAPS.acknowledgementWords)
      this.options.outbox.send({ id: key('ack', trigger.id), channel: trigger.channel, text: capped, kind: 'acknowledgement', ticketId })
    }
  }

  /** Withdraw a Ticket's question for a person from the outbox, unless it went out already. */
  withdrawAttention(attentionId: string): void { this.options.outbox.withdraw(key('attention-reply', attentionId)) }

  private acknowledge(request: Extract<ReplyRequest, { purpose: 'acknowledgement' }>): Reply {
    const ticket = this.require(request.ticketId)
    if (!liveTicket(ticket)) throw new UserError('ackEnded')
    const trigger = this.repo.triggers.get(request.triggerId)
    if (!trigger) throw new UserError('unknownTrigger')
    if (!trigger.channel || !trigger.human) throw new UserError('ackNoChannel')
    const id = key('ack', trigger.id)
    const before = this.options.outbox.status(id)
    const text = truncateWords(request.text, DOMAIN_CAPS.acknowledgementWords)
    this.options.outbox.send({ id, channel: trigger.channel, text, kind: 'acknowledgement', ticketId: ticket.id })
    this.recordTakeUp(ticket.id, trigger.id)
    return { id, status: before ?? 'pending', reused: before !== undefined }
  }

  private answer(request: Extract<ReplyRequest, { purpose: 'answer' | 'result' | 'attention' }>): Reply {
    const ticket = this.require(request.ticketId ?? this.ticketOf(request.triggerId))
    const trigger = request.triggerId ? this.repo.triggers.get(request.triggerId) : undefined
    if (request.triggerId && !trigger) throw new UserError('unknownTrigger')
    if (request.purpose === 'result') {
      const report = latestAssignment(ticket)?.report?.state
      if (!liveTicket(ticket) ? !['completed', 'merged', 'dropped', 'stopped'].includes(ticketOutcome(ticket) ?? '')
        : report !== 'ready') throw new UserError('resultNotReady')
    }
    const channel = request.purpose === 'answer' || request.purpose === 'attention'
      ? trigger?.channel ?? ticket.channels[0]
      : ticket.channels[0]
    if (!channel) throw new UserError('noChannel')
    const id = key(request.purpose, ticket.id, request.question ?? request.text)
    const before = this.options.outbox.status(id)
    const kind = request.purpose === 'result' ? 'reply' : request.purpose
    this.options.outbox.send({ id, channel, text: request.text, kind, ticketId: ticket.id })
    if (request.triggerId && request.purpose === 'answer') this.recordTakeUp(ticket.id, request.triggerId)
    if (request.purpose === 'attention' && ticket.attention) this.options.outbox.withdraw(key('attention-reply', ticket.attention.id))
    return { id, status: before ?? 'pending', reused: before !== undefined }
  }

  /** The Ticket a Trigger reached, for a reply that names no Ticket. */
  private ticketOf(triggerId: string | undefined): string {
    if (!triggerId) throw new UserError('unknownTrigger')
    const disposition = this.repo.triggers.disposition(triggerId)
    const id = disposition?.fanout.at(-1)
    if (!id) throw new UserError('unknownTicket')
    return id
  }

  /** Record that a Ticket's worker took a person's message up, which ends its ownership. */
  private recordTakeUp(ticketId: string, triggerId: string): void {
    const disposition = this.repo.triggers.disposition(triggerId) ?? { fanout: [], at: this.now() }
    const acked = [...new Set([...disposition.acked ?? [], ticketId])]
    this.repo.triggers.saveDisposition(triggerId, { ...disposition, acked })
  }
}

