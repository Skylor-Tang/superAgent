/** Shared base for the Engine's parts: repositories, the clock, the current Policy, and the shared reads. */
import { UserError } from './errors.ts'
import { followupOwners, reached, threadKey } from './model.ts'
import type { Thread, ThreadRef, Ticket, Trigger } from './model.ts'
import type { Assessor, AssessmentOutcome, DomainEvent, DomainEvents, Executor, Outbox, Policy, Repositories, SourceScope } from './ports.ts'
import type { Reason } from './reasons.ts'

export interface EngineOptions {
  repo: Repositories
  policy: () => Policy
  /** Decides whether a Source listens to a Trigger; one it does not listen to is stored with a `filtered` disposition. */
  scope: SourceScope
  assessor: Assessor
  executor: Executor
  outbox: Outbox
  /** Fills in a Ticket's execution facts, such as its directory, before the first Assignment. */
  prepareTicket?: (ticket: Ticket, outcome: Extract<AssessmentOutcome, { kind: 'accept' }>) => Ticket
  now?: () => string
  emit?: (event: DomainEvent) => void
}

/**
 * The base of Intake, Evals, Tickets, Assignments and Replies. It provides the shared reads and a one-line reason
 * helper; each part mutates only its own aggregates and calls its siblings inside the transaction the Engine opened.
 */
export abstract class EnginePart {
  protected readonly repo: Repositories
  protected readonly options: EngineOptions
  constructor(options: EngineOptions) { this.repo = options.repo; this.options = options }

  protected now(): string { return this.options.now?.() ?? new Date().toISOString() }
  protected policy(): Policy { return this.options.policy() }

  /** The Tickets whose worker decides a person's follow-up (see `followupOwners`). */
  protected owners(trigger: Trigger): string[] { return followupOwners(trigger, this.repo) }

  /** Refuse a follow-up a Ticket's worker still decides, before the main Session can route it anywhere. */
  protected leftToWorkers(trigger: Trigger): void {
    const tickets = this.owners(trigger)
    if (tickets.length) throw new UserError('workerDecides', { tickets: tickets.join(', ') })
  }

  /** The Triggers queued on a Trigger's primary Thread, which one Eval judges together. */
  protected queueForEval(trigger: Trigger): void {
    const thread = this.thread(trigger.threads[0]!)
    if (!thread.pending.includes(trigger.id)) thread.pending.push(trigger.id)
    this.repo.threads.save(thread)
  }

  /** The Thread of a ref, created on first sight. */
  protected thread(ref: ThreadRef): Thread {
    const existing = this.repo.threads.get(threadKey(ref))
    if (existing) return existing
    const thread: Thread = { key: threadKey(ref), ref, createdAt: this.now(), subscriptions: [], correlated: [], pending: [], meta: {} }
    this.repo.threads.save(thread)
    return thread
  }

  /** Every Ticket on a Thread, including ended ones, which an assessment reads to avoid duplicates. */
  protected ticketsOnThread(thread: Thread): Ticket[] {
    return [...new Set(thread.subscriptions)].flatMap(id => this.repo.tickets.get(id) ?? [])
  }

  protected require(ticketId: string): Ticket {
    const ticket = this.repo.tickets.get(ticketId)
    if (!ticket) throw new UserError('unknownTicket')
    return ticket
  }

  /** The Trigger a Ticket was accepted from, as a Source and its Threads recorded it. */
  protected source(ticket: Ticket): Trigger | undefined { return this.repo.triggers.get(ticket.origin.triggerId) }

  /** Whether a Trigger reached a Ticket, `context` false excluding Threads followed only for context. */
  protected reaches(ticket: Ticket, trigger: Trigger, context = true): boolean {
    return reached(ticket, trigger, k => this.repo.threads.get(k), context)
  }

  protected emit<K extends keyof DomainEvents>(type: K, data: DomainEvents[K]): void {
    this.options.emit?.({ type, at: this.now(), data } as DomainEvent)
  }

  /** A reason with no code of its own: words from an assessor or a person. */
  protected static reason(reason: string | Reason): Reason[] {
    return [typeof reason === 'string' ? { code: 'said', values: { text: reason } } : reason]
  }
}
