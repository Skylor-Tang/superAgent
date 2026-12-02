/** Intake: a Source's Trigger, stored once, fanned out to subscribed Tickets, and queued for Eval. */
import { EnginePart, type EngineOptions } from './part.ts'
import { isoTime, threadKey, liveTicket, type Ticket, type Trigger } from './model.ts'
import type { Tickets } from './tickets.ts' 

export type ReceiveResult = 'stored' | 'duplicate' | 'filtered'

/**
 * Takes in Triggers from Sources. It deduplicates by Trigger id, filters by the Source's scope before the domain sees the
 * event, records Thread correlations, fans the Trigger out to every subscribed Ticket as an Input, and queues it for Eval
 * on its primary Thread unless a Ticket's worker decides it.
 *
 * Fan-out is what makes later discussion reach a worker without anyone mentioning the agent again; queuing is what turns
 * everything else into a candidate for the main Session.
 */
export class Intake extends EnginePart {
  private readonly tickets: Tickets
  constructor(options: EngineOptions, tickets: Tickets) { super(options); this.tickets = tickets }

  receive(received: Trigger): ReceiveResult {
    const trigger = { ...received, at: isoTime(received.at) }
    if (!trigger.threads.length) throw new Error('A trigger must belong to at least one thread')
    // Idempotence at the door: a Source that replays its stream creates no second Trigger and no second Ticket.
    if (this.repo.triggers.get(trigger.id)) return 'duplicate'
    const at = this.now()
    const filter = this.options.scope.scope(trigger)
    if (!filter.listened) {
      this.repo.triggers.save(trigger)
      this.repo.triggers.saveDisposition(trigger.id, { filtered: { code: filter.reason }, fanout: [], at })
      return 'filtered'
    }
    this.repo.triggers.save(trigger)
    const keys = trigger.threads.map(threadKey)
    const reached = new Map<string, { ticket: Ticket; context: boolean }>()
    for (const ref of trigger.threads) {
      const thread = this.thread(ref)
      // Thread metadata belongs to the Source and arrives with its event: the core keeps it and never interprets it.
      thread.meta = { ...trigger.meta, ...thread.meta }
      if (!thread.lastAt || trigger.at > thread.lastAt) thread.lastAt = trigger.at
      thread.correlated = [...new Set([...thread.correlated, ...keys.filter(other => other !== thread.key)])]
      for (const ticketId of thread.subscriptions) {
        const ticket = this.repo.tickets.get(ticketId)
        // Only a person's message on a Thread that is not context-only resumes an ended Ticket; bots and CI do not, and a
        // Ticket a person stopped receives nothing because its Mandate was withdrawn.
        const followed = !!thread.context?.includes(ticketId)
        const resumes = trigger.human && ticket?.ended?.by !== 'human' && !followed
        if (!ticket || (!liveTicket(ticket) && !resumes)) continue
        reached.set(ticketId, { ticket, context: followed && (reached.get(ticketId)?.context ?? true) })
      }
      this.repo.threads.save(thread)
    }
    for (const [ticketId, { ticket, context: followed }] of reached) {
      this.tickets.addInput(ticket, {
        id: `input-${ticketId}-${trigger.id}`, kind: 'trigger', triggerId: trigger.id, at,
        ...trigger.human ? { human: true as const } : {}, ...followed ? { context: true as const } : {},
      })
    }
    const fanout = [...reached.keys()]
    const context = fanout.filter(id => reached.get(id)!.context)
    this.repo.triggers.saveDisposition(trigger.id, { fanout, ...context.length ? { context } : {}, at })
    // A person's message no Ticket decides, and every bot's message, goes to Eval. A message a Ticket's worker decides
    // stays that Ticket's, which is the whole point of Subscription ownership.
    if (!this.owners(trigger).length) this.queueForEval(trigger)
    for (const ticketId of fanout) this.tickets.wake(ticketId)
    this.emit('trigger.received', { triggerId: trigger.id, threads: keys })
    return 'stored'
  }
}
