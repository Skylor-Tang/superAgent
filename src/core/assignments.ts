/** What the Executor and its workers report about the Assignments that run Tickets. */
import { UserError } from './errors.ts'
import { key } from './ids.ts'
import { latestAssignment, liveTicket, runningAssignment, type ReportState, type Ticket } from './model.ts'
import { EnginePart, type EngineOptions } from './part.ts'
import type { Replies } from './replies.ts'
import { automatic, type Tickets } from './tickets.ts'

/** What an Assignment reports: a worker's report, or the Executor's own (`waiting` after an idle turn, `failed` after an error). */
export interface WorkerReport {
  state: ReportState
  summary: string
  /** An open question for a person: a string asks it, `null` clears an open one, `undefined` keeps the current one. */
  question?: string | null
  /** The person's message whose request raised the question; routes the question to where it was written. */
  askedBy?: string
  /** The person's question this report answers, which the worker thereby takes up. */
  answers?: string
}
const RECOVERY_NOTE =
  'The host restarted during this ticket. Inspect the current directory, git history and external state before continuing. Do not repeat an already completed external operation. Finish the original assignment and report its status.'

/**
 * Assignments records what the Executor and its workers report: one started, Inputs reached it or failed to, a turn of a
 * worker ended, a host restart interrupted it, and a worker's report with its question for a person. It depends on
 * Tickets to restart or end a Ticket and on Replies to withdraw a question a report replaced.
 *
 * This is where "the Executor is outside the domain, but who executes is inside it" becomes code.
 */
export class Assignments extends EnginePart {
  private readonly tickets: Tickets
  private readonly replies: Replies
  constructor(options: EngineOptions, tickets: Tickets, replies: Replies) { super(options); this.tickets = tickets; this.replies = replies }

  /** Mark a non-ended Assignment running and queue delivery of the Inputs that wait. */
  started(ticketId: string, assignmentId: string): void {
    const ticket = this.require(ticketId)
    const assignment = ticket.assignments.find(item => item.id === assignmentId)
    if (!assignment || assignment.state === 'ended') return
    assignment.state = 'running'
    assignment.startedAt ??= this.now()
    ticket.updatedAt = this.now()
    this.repo.tickets.save(ticket)
    if (liveTicket(ticket) && ticket.undelivered.length) this.options.executor.deliver(ticket, assignment)
    this.emit('assignment.started', { ticketId, assignmentId })
  }

  /** Mark `inputIds` delivered on the Ticket's running Assignment and clear a failed delivery; ignored when it no longer runs. */
  delivered(ticketId: string, assignmentId: string, inputIds: string[]): void {
    const ticket = this.running(ticketId, assignmentId)
    if (!ticket) return
    ticket.undelivered = ticket.undelivered.filter(id => !inputIds.includes(id))
    ticket.updatedAt = this.now()
    runningAssignment(ticket)!.deliveredAt = ticket.updatedAt
    for (const input of ticket.inputs) {
      if (input.kind === 'trigger' && inputIds.includes(input.id)) { input.readAt ??= null; input.deliveredTo = assignmentId }
    }
    delete ticket.delivery
    this.repo.tickets.save(ticket)
  }

  /** Record when the worker took `inputIds` into a step, from which its model reads them. */
  read(ticketId: string, inputIds: string[]): void {
    const ticket = this.require(ticketId)
    if (!liveTicket(ticket)) return
    for (const input of ticket.inputs) if (input.kind === 'trigger' && inputIds.includes(input.id)) input.readAt ||= this.now()
    this.repo.tickets.save(ticket)
  }

  /** A turn of the worker ended with nothing left to run for it. */
  turnEnded(ticketId: string, assignmentId: string): void {
    const ticket = this.running(ticketId, assignmentId)
    if (!ticket) return
    runningAssignment(ticket)!.idleAt = this.now()
    this.repo.tickets.save(ticket)
  }

  /** Delivering Inputs failed; the Ticket shows it until a delivery succeeds, a new Assignment starts, or the Ticket ends. */
  deliveryFailed(ticketId: string, assignmentId: string, error: string): void {
    const ticket = this.running(ticketId, assignmentId)
    if (!ticket) return
    ticket.delivery = { error: error.slice(0, 300), at: this.now() }
    this.repo.tickets.save(ticket)
  }

  /**
   * Handle a running Assignment interrupted by a host restart: restart it with a recovery note unless its latest report is
   * `waiting`, `ready`, `blocked` or `failed` with nothing delivered since, in which case it keeps its worker and gets the
   * Inputs that wait.
   */
  interrupted(ticketId: string, assignmentId: string): void {
    const ticket = this.running(ticketId, assignmentId)
    const running = ticket && runningAssignment(ticket)
    if (!ticket || !running) return
    const report = running.report
    const busy = !!running.deliveredAt && !!report && running.deliveredAt >= report.at
    const settled = !!report && ['waiting', 'ready', 'blocked', 'failed'].includes(report.state) && !busy
    if (!settled) this.tickets.restart(ticket, running, 'hostRestarted', RECOVERY_NOTE)
    else if (ticket.undelivered.length) this.options.executor.deliver(ticket, running)
  }

  /**
   * Record a worker report on an open Ticket's current Assignment. It updates the Ticket's question for a person, holds
   * back automated Inputs after a `blocked` or `failed` report, and ends the Ticket on `dropped`, or on `ready` when the
   * Ticket follows no Thread, or when it is done with the Threads it follows.
   * @throws UserError for an unknown or ended Ticket, an ended Assignment, a question with a ready result or an answer, or
   * a question or answer that names a message that is not a person's or did not reach the Ticket.
   */
  report(ticketId: string, report: WorkerReport): Ticket {
    const ticket = this.require(ticketId)
    if (!liveTicket(ticket)) throw new UserError('ticketEnded')
    if (report.question && (report.state === 'ready' || report.answers)) throw new UserError('questionWithResult')
    if (report.askedBy && !report.question) throw new UserError('askerWithoutQuestion')
    const person = (id: string, channel: boolean) => {
      const trigger = this.repo.triggers.get(id)
      return !!trigger?.human && (!channel || !!trigger.channel) && this.reaches(ticket, trigger, false)
    }
    if (report.askedBy && !person(report.askedBy, true)) throw new UserError('notAsker')
    if (report.answers && !person(report.answers, false)) throw new UserError('notAnswerable')
    const assignment = runningAssignment(ticket) ?? latestAssignment(ticket)
    if (!assignment) throw new UserError('unknownAssignment')
    if (assignment.state === 'ended') throw new UserError('assignmentEnded')
    const at = this.now()
    const previous = ticket.attention
    const asked = report.question && report.question !== previous?.question
      ? { id: key('attention', ticketId, report.question, at), question: report.question, ...(report.askedBy ? { triggerId: report.askedBy } : {}) }
      : previous
    const attention = report.question === null || report.state === 'ready' ? undefined : asked
    if (attention) ticket.attention = attention
    else delete ticket.attention
    // A replaced or cleared question withdraws any pending unsent reply for the previous one.
    if (previous && previous.id !== attention?.id) this.replies.withdrawAttention(previous.id)
    assignment.report = { state: report.state, summary: report.summary, at }
    ticket.updatedAt = at
    if (report.answers && !ticket.answers?.includes(report.answers)) ticket.answers = [...ticket.answers ?? [], report.answers]
    if (report.answers) this.takeUp(ticketId, report.answers)
    if (report.state === 'blocked' || report.state === 'failed') {
      ticket.undelivered = ticket.undelivered.filter(id => !automatic(ticket.inputs.find(input => input.id === id)))
    }
    this.repo.tickets.save(ticket)
    // A Ticket that follows Threads ends with them: a ready report ends it only once `followsDone` holds, with that outcome.
    const ready = !ticket.follows?.length ? 'completed' : this.tickets.followsDone(ticket)?.outcome
    const outcome = report.state === 'dropped' ? this.tickets.followsDone(ticket)?.outcome ?? 'dropped'
      : report.state === 'ready' ? ready : undefined
    if (outcome) this.tickets.end(ticketId, 'executor', outcome, at)
    return this.require(ticketId)
  }

  /** The Ticket, while it is open and `assignmentId` runs it. */
  private running(ticketId: string, assignmentId: string): Ticket | undefined {
    const ticket = this.require(ticketId)
    return liveTicket(ticket) && runningAssignment(ticket)?.id === assignmentId ? ticket : undefined
  }

  /** Record that the worker took a person's message up by answering it. */
  private takeUp(ticketId: string, triggerId: string): void {
    const disposition = this.repo.triggers.disposition(triggerId) ?? { fanout: [], at: this.now() }
    this.repo.triggers.saveDisposition(triggerId, { ...disposition, acked: [...new Set([...disposition.acked ?? [], ticketId])] })
  }
}
