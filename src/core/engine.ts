/** The Engine: the single entry point of the core, and the role interfaces its callers receive. */
import { UserError } from './errors.ts'
import { liveTicket, type Decision, type PolicyEffect, type ThreadRef, type Ticket, type Trigger } from './model.ts'
import type { Candidate, Repositories } from './ports.ts'
import type { EngineOptions } from './part.ts'
import { Assignments, type WorkerReport } from './assignments.ts'
import { Evals, type Outcome } from './evals.ts'
import { Intake, type ReceiveResult } from './intake.ts'
import { Replies, type Reply, type ReplyRequest } from './replies.ts'
import { Tickets } from './tickets.ts'

export type { EngineOptions } from './part.ts'
export type { WorkerReport } from './assignments.ts'
export type { Outcome } from './evals.ts'
export type { ReceiveResult } from './intake.ts'
export type { Reply, ReplyRequest } from './replies.ts'

/**
 * The single transactional entry point that mutates Triggers, Threads, Decisions, Tickets and Assignments.
 *
 * It coordinates five parts inside synchronous repository transactions and queues external work through ports, which
 * adapters perform after the commit. Every method is synchronous on purpose: a decision and its effect are one change or
 * none, and "store first, do afterwards" is a property of the shape, not a discipline someone has to remember.
 *
 * Commands use imperative names (`stopTicket`); facts an adapter reports use past-tense names (`assignmentStarted`).
 * Callers receive only their role's `Pick` of the Engine.
 */
export class Engine {
  private readonly repo: Repositories
  private readonly replies: Replies
  private readonly tickets: Tickets
  private readonly assignments: Assignments
  private readonly evals: Evals
  private readonly intake: Intake

  private readonly options: EngineOptions

  constructor(options: EngineOptions) {
    this.options = options
    this.repo = options.repo
    this.replies = new Replies(options)
    this.tickets = new Tickets(options, this.replies)
    this.assignments = new Assignments(options, this.tickets, this.replies)
    this.evals = new Evals(options, this.tickets)
    this.intake = new Intake(options, this.tickets)
  }

  // ---- Sources ----

  /**
   * A Source asks to take in a Trigger: store it once, fan it out to the Tickets subscribed to its Threads (to an ended one
   * only a person's message, which resumes it at once unless processing is paused, and to none a person stopped), and queue
   * it for Eval on its primary Thread unless a Ticket's worker decides it. Triggers that arrive while an Eval of that Thread
   * runs wait together for the next one.
   */
  receive(trigger: Trigger): ReceiveResult { return this.repo.atomic(() => this.intake.receive(trigger)) }

  /**
   * A Source asks to make an open Ticket follow one of its Threads, `own` when the Ticket opened it.
   * @throws UserError when the Ticket is unknown or has ended.
   */
  bindThread(ticketId: string, thread: ThreadRef, own: boolean, meta?: Record<string, unknown>): Ticket {
    return this.repo.atomic(() => this.tickets.bind(ticketId, thread, own, meta))
  }

  /** A Source's fact that a Thread closed, such as its result being accepted, at the time it happened. */
  threadClosed(thread: ThreadRef, outcome: 'merged' | 'closed', at: string): void {
    this.repo.atomic(() => { this.tickets.threadClosed(thread, outcome, at) })
  }

  // ---- The clock ----

  /**
   * Requeue overdue Evals up to `REQUEUES` times before recording `unavailable` (an undelivered Eval never expires), start
   * the Evals of Threads whose queued Triggers wait, and resume ended Tickets a person's message reached during a pause.
   * While processing is paused nothing expires: each Eval in progress notes when the pause began, and its deadline moves
   * forward by the pause's length once processing resumes. Each Eval and Ticket update takes its own transaction.
   */
  evaluateDue(): void {
    const policy = this.options.policy()
    for (const thread of this.repo.threads.active()) if (thread.evaluating) this.repo.atomic(() => { this.evals.due(thread, policy) })
    if (policy.paused) return
    for (const ticket of this.repo.tickets.active()) {
      if (!liveTicket(ticket) && ticket.undelivered.length) this.repo.atomic(() => { this.tickets.wake(ticket.id) })
    }
    for (const thread of this.repo.threads.active()) {
      if (thread.pending.length && !thread.evaluating) this.repo.atomic(() => { this.evals.start(thread.key, policy) })
    }
  }

  // ---- The main Session ----

  /** The candidate of the Eval that holds a Trigger, as its assessor sees it; undefined while no Eval holds it. */
  candidate(triggerId: string): Candidate | undefined { return this.evals.candidate(triggerId) }

  /**
   * Decide a Trigger: the Eval that holds it, or a direct Eval of it alone when none does, such as an explicit request
   * routed by hand. A proactive candidate is accepted only in `auto` mode with enabled rules its assessment matched, and a
   * Trigger that already started a Ticket returns that Ticket's Decision. An invalid stop is recorded as `ignore`; one
   * judged under an older Policy as `unavailable`.
   * @throws UserError when the Trigger is unknown or not admissible, `outcome.evalId` names a finished Eval, a Ticket's
   * worker still decides the Trigger and the outcome is not a stop, or an inferred candidate is accepted outside `auto`.
   */
  decide(triggerId: string, outcome: Outcome): Decision { return this.repo.atomic(() => this.evals.decide(triggerId, outcome)) }

  /**
   * Attach a Trigger to a Ticket the message points at: the Ticket follows the Trigger's Threads and receives it as an
   * Input with the routing note, and the Eval that holds the Trigger ends, since the Ticket has it now; the other Triggers
   * of its batch wait for a fresh Eval. An ended Ticket resumes under its Mandate, at once unless processing is paused.
   * @throws UserError for a Ticket a person stopped, or one whose Mandate the Policy no longer holds.
   */
  attach(ticketId: string, triggerId: string, note?: string): Ticket {
    return this.repo.atomic(() => {
      // A message this Ticket's worker handed back is not its work: attached here, no worker would decide it.
      const handedBack = this.repo.triggers.disposition(triggerId)?.handbacks?.some(item => item.ticketId === ticketId)
      if (handedBack) throw new UserError('handedBackHere')
      const trigger = this.tickets.attachable(ticketId, triggerId)
      this.evals.withdraw(trigger)
      this.tickets.attach(ticketId, trigger, note)
      this.evals.routed(triggerId, ticketId)
      this.tickets.wake(ticketId)
      return this.repo.tickets.get(ticketId)!
    })
  }

  /** Ask a running worker that waits for its status; any other worker is left alone. @returns whether it was asked. */
  requestStatus(ticketId: string): boolean { return this.repo.atomic(() => this.tickets.requestStatus(ticketId)) }

  /**
   * Queue a message for the Channel its purpose names. A message queued before is not queued again.
   * @throws UserError when the Ticket or Trigger is unknown, or the purpose's rule refuses it.
   */
  reply(request: ReplyRequest): Reply { return this.repo.atomic(() => this.replies.reply(request)) }

  // ---- People, through the panel or the main Session ----

  /** The assessor delivered an Eval's candidate: the Eval's deadline counts from now. */
  candidateDelivered(evalId: string): void { this.repo.atomic(() => { this.evals.delivered(evalId, this.options.policy()) }) }

  /** Queue a stored Trigger for a fresh Eval, such as a person's replay; returns false while an Eval holds it. */
  reevaluate(triggerId: string): boolean { return this.repo.atomic(() => this.evals.reevaluate(triggerId)) }

  /** A person dismisses the problem an `unavailable` Decision shows. */
  dismiss(decisionId: string): Decision { return this.repo.atomic(() => this.evals.dismiss(decisionId)) }

  /** Drop every Ticket's Subscription to a Thread, until a new Decision subscribes one again. */
  unsubscribe(thread: string): boolean { return this.repo.atomic(() => this.tickets.dropSubscriptions(thread, 'person')) }

  /**
   * A person answers the worker's open question. The answer becomes a human Input, and the same text is queued for the
   * conversation that asked it when that conversation still exists.
   */
  answer(ticketId: string, text: string): Ticket {
    return this.repo.atomic(() => {
      const triggerId = this.repo.tickets.get(ticketId)?.attention?.triggerId
      const ticket = this.tickets.answer(ticketId, text)
      try {
        this.replies.reply({ purpose: 'answer', ticketId, text, ...triggerId ? { triggerId } : {} })
      } catch (error) {
        // A Ticket without a Channel still needs the worker to receive the answer; the panel shows the Input either way.
        if (!(error instanceof UserError)) throw error
      }
      return ticket
    })
  }

  /** A person stops a Ticket, which withdraws its Mandate: it ends and receives nothing more. */
  stopTicket(ticketId: string, reason?: string): Ticket { return this.repo.atomic(() => this.tickets.stop(ticketId, reason)) }

  /** A person retries a stalled Ticket: the old Assignment ends and a new one starts under the same Mandate. */
  retryTicket(ticketId: string): Ticket { return this.repo.atomic(() => this.tickets.retry(ticketId)) }

  // ---- The Executor ----

  /** The Executor's fact that an Assignment runs; the Inputs that wait for it go out. */
  assignmentStarted(ticketId: string, assignmentId: string): void {
    this.repo.atomic(() => { this.assignments.started(ticketId, assignmentId) })
  }

  /** The Executor's fact that Inputs reached the running Assignment, which clears a failed delivery. */
  inputsDelivered(ticketId: string, assignmentId: string, inputIds: string[]): void {
    this.repo.atomic(() => { this.assignments.delivered(ticketId, assignmentId, inputIds) })
  }

  /** The Executor's fact that the worker took the messages that carry Inputs into a step, from which its model reads them. */
  inputsRead(ticketId: string, inputIds: string[]): void {
    this.repo.atomic(() => { this.assignments.read(ticketId, inputIds) })
  }

  /** The Executor's fact that a turn of the worker ended, after a report too. */
  turnEnded(ticketId: string, assignmentId: string): void {
    this.repo.atomic(() => { this.assignments.turnEnded(ticketId, assignmentId) })
  }

  /** The Executor's fact that delivering Inputs failed. */
  deliveryFailed(ticketId: string, assignmentId: string, error: string): void {
    this.repo.atomic(() => { this.assignments.deliveryFailed(ticketId, assignmentId, error) })
  }

  /**
   * A worker's request, through its Executor, to mark a Thread attached to its Ticket unrelated, for `reason`: only that
   * Ticket's Subscription drops, until a new Decision subscribes it again.
   * @throws UserError when the Ticket is unknown, or for the Thread it started on, one a Source bound it to, or one it does
   * not follow.
   */
  markUnrelated(ticketId: string, thread: string, reason: string): void {
    this.repo.atomic(() => { this.tickets.markUnrelated(ticketId, thread, reason) })
  }

  /** An Executor's Subscription to a Thread it found related, for context. @returns false when already followed. */
  followForContext(ticketId: string, thread: ThreadRef): boolean {
    return this.repo.atomic(() => this.tickets.followForContext(ticketId, thread))
  }

  /** A fact the main Session gives an open Ticket's Executor: context, which asks for nothing and grants nothing. */
  note(ticketId: string, text: string): Ticket { return this.repo.atomic(() => this.tickets.note(ticketId, text)) }

  /**
   * An Executor's hand-back of a message that reached its Ticket but asks for more than it.
   * @returns whether it was queued for Eval.
   */
  handback(ticketId: string, triggerId: string, reason: string): boolean {
    return this.repo.atomic(() => this.evals.handback(ticketId, triggerId, reason))
  }

  /**
   * Record a report on an open Ticket's current Assignment. Its question for a person is asked, kept or cleared; a
   * `dropped` report ends the Ticket, and a `ready` report ends it once it is done with the Threads it follows.
   * @throws UserError for an unknown or ended Ticket, an ended Assignment, or an invalid question or answer.
   */
  report(ticketId: string, report: WorkerReport): Ticket { return this.repo.atomic(() => this.assignments.report(ticketId, report)) }

  /** Handle an Assignment that was running when the host stopped. */
  assignmentInterrupted(ticketId: string, assignmentId: string): void {
    this.repo.atomic(() => { this.assignments.interrupted(ticketId, assignmentId) })
  }

  // ---- Settings ----

  /** The Policy changed: each open Ticket in `effects` is told how, and Evals in progress start again under the new version. */
  policyChanged(from: string, to: string, effects: ReadonlyMap<string, PolicyEffect> = new Map()): void {
    this.repo.atomic(() => { this.tickets.policyChanged(from, to, effects); this.evals.policyChanged(from, to) })
  }
}

/** What Sources ask and tell the Engine. */
export type EngineForSources = Pick<Engine, 'receive' | 'bindThread' | 'threadClosed'>
/** What the main Session asks of the Engine. */
export type EngineForMainSession = Pick<Engine, 'candidate' | 'candidateDelivered' | 'decide' | 'attach' | 'reply' | 'requestStatus' | 'note'>
/** What people ask of the Engine, through the panel or the main Session. */
export type EngineForPeople = Pick<Engine, 'answer' | 'stopTicket' | 'retryTicket' | 'reevaluate' | 'unsubscribe' | 'dismiss'>
/** What Settings tells the Engine. */
export type EngineForSettings = Pick<Engine, 'policyChanged'>
/** What the Executor tells the Engine, and what its workers ask of it. */
export type EngineForExecutor = Pick<Engine, 'assignmentStarted' | 'inputsDelivered' | 'inputsRead' | 'turnEnded' | 'deliveryFailed'
  | 'assignmentInterrupted' | 'report' | 'markUnrelated' | 'handback' | 'followForContext' | 'reply'>
