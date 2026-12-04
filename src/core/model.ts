/**
 * The domain model: the concepts of a proactive agent and the rules each one keeps, with no Source, no Policy and no
 * Executor in sight. Everything here is a type or a pure predicate over stored records.
 */
import type { Reason } from './reasons.ts'

/** A person or bot in the Source's own vocabulary; the Policy decides which actors may originate work on that Source. */
export interface ActorRef { source: string; id: string }
/** A Thread's identity in the Source's vocabulary; deriving `id` from a native event belongs to the Source. */
export interface ThreadRef { source: string; id: string }
/** The write side of a Thread: an address the Source knows how to post to. */
export interface ChannelRef { source: string; thread: string; address: Record<string, string> }

/** A Thread's key across the whole domain. */
export const threadKey = (ref: ThreadRef): string => `${ref.source}:${ref.id}`

/** Whether a Thread key names a given ref. */
export const isThread = (key: string, ref: ThreadRef): boolean => key === threadKey(ref)

/**
 * Normalize timestamps to `Date#toISOString` form so stored times compare as text, both in memory and in SQL.
 * A value that does not parse is returned unchanged.
 */
export function isoTime(value: string): string {
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : value
}

/** One immutable event from a Source. `text` and `meta` are untrusted external data, never authority. */
export interface Trigger {
  id: string
  source: string
  /** Every Thread the Trigger belongs to; `threads[0]` is the primary Thread that hosts its Eval. */
  threads: ThreadRef[]
  actor: ActorRef
  /** Declared by the Source: a person wrote it, rather than a bot, CI or the agent itself. */
  human: boolean
  /** Declared by the Source: the sender addressed the agent, by mentioning it or in a direct message. */
  addressed?: 'mention' | 'direct'
  at: string
  text: string
  channel?: ChannelRef
  url?: string
  /** Source-native details for adapters and for the Source's own scope filter; the core never interprets them. */
  meta: Record<string, unknown>
}

/**
 * Where a Trigger went after intake. It grants nothing, but it decides who owns a person's follow-up
 * (see {@link followupOwners}) and keeps a second accept of the same Trigger from creating a second Ticket.
 */
export interface TriggerDisposition {
  /** Rejected by the Source's scope filter before entering the domain, for the Source's reason code. */
  filtered?: Reason
  evalId?: string
  decisionId?: string
  /** Tickets it reached by subscription fan-out or by attachment; a Ticket that ended and took nothing no longer counts. */
  fanout: string[]
  /** The Tickets of `fanout` it reached only on a Thread their Executor follows for context, which makes it none of theirs. */
  context?: string[]
  /** A person, or the main Session for a message no Ticket owns, sent it to Eval again; a hand-back does not set this. */
  requeued?: true
  /** Tickets whose Executor handed it back as beyond the Ticket, each once, with why. */
  handbacks?: { ticketId: string; reason: string; at: string }[]
  /** Tickets whose Executor acknowledged or answered it, taking it up as within the Ticket. */
  acked?: string[]
  at: string
}

/** What `followupOwners` reads: the stored Tickets, Threads and dispositions. */
export interface FollowupRecords {
  tickets: { get(id: string): Ticket | undefined }
  threads: { get(key: string): Thread | undefined }
  triggers: { disposition(id: string): TriggerDisposition | undefined }
}

/**
 * The Tickets whose worker decides a person's follow-up: the ones it reached on their own Threads that can still decide
 * it and did not hand it back. A Ticket can while it is live, and while it is ended but not by a person and the Trigger
 * waits to resume it. None once a person sent it to Eval, or while an Eval still holds it.
 *
 * While a Ticket owns a message, the message goes to no Eval, and the main Session may act on it only to stop work.
 */
export function followupOwners(trigger: Pick<Trigger, 'id' | 'human' | 'threads'>, records: FollowupRecords): string[] {
  if (!trigger.human) return []
  const disposition = records.triggers.disposition(trigger.id)
  if (!disposition || disposition.requeued) return []
  const returned = new Set(disposition.handbacks?.map(item => item.ticketId))
  const reached = disposition.fanout.filter(id => !returned.has(id) && !disposition.context?.includes(id))
  const primary = records.threads.get(threadKey(trigger.threads[0]!))
  if (!reached.length || primary?.evaluating?.triggerIds.includes(trigger.id)) return []
  return reached.filter(id => {
    const ticket = records.tickets.get(id)
    if (!ticket) return false
    if (liveTicket(ticket)) return true
    return ticket.ended?.by !== 'human'
      && ticket.inputs.some(input => input.kind === 'trigger' && input.triggerId === trigger.id && ticket.undelivered.includes(input.id))
  })
}

/**
 * Whether a Decision settled what a person's message asks for. A stop decides only that Ticket's work, routing leaves
 * the message to a Ticket's worker, and an unavailable Decision decided nothing at all.
 */
export const settled = (decision: Pick<Decision, 'kind' | 'reason'>): boolean =>
  !['stop', 'unavailable'].includes(decision.kind)
  && !decision.reason.some(reason => ['stopNotExplicit', 'stopUnknown', 'routed'].includes(reason.code))

export type Strength = 'explicit' | 'inferred'
/** The cells of a receiving scope's row in the admission table, by whether the sender is listed and addresses the agent. */
export type AdmissionCell = 'listedUnaddressed' | 'unlistedAddressed' | 'unlistedUnaddressed'
/**
 * Whether proactive candidates are assessed and accepted (`auto`), still assessed so the Decision records what it would
 * accept (`observe`), or not admitted at all (`off`).
 */
export type AcceptMode = 'off' | 'observe' | 'auto'
/** Where a Mandate's Trigger was received: its Source, the receiving scope the Source recorded, and its admission row. */
interface Received { source?: string; scope?: Record<string, unknown>; row?: string }
/**
 * How the gate admitted the Trigger a Mandate came from, which `revalidate` re-checks (see docs/002):
 * - `addressed`: a sender on the Source's list addressed the agent;
 * - `followup`: a message on a Thread that already has Tickets;
 * - `admission`: one cell of a receiving scope's admission row, `observation` marking an inferred candidate;
 * - `bot`: a message of a bot on the Source's bot list, an inferred candidate at most.
 */
export type MandateBasis = Received & { sender?: string; rules?: string[] } & (
  | { via: 'addressed'; addressed: 'mention' | 'direct' }
  | { via: 'followup'; authority?: string }
  | { via: 'admission'; cell: AdmissionCell; addressed?: 'mention' | 'direct'; observation?: { mode: AcceptMode } }
  | { via: 'bot'; addressed?: 'mention' | 'direct'; observation: { mode: AcceptMode } }
)

/** The immutable authorization an accept grants. Execution is bounded by it, and nothing changes it afterwards. */
export interface Mandate {
  strength: Strength
  policyVersion: string
  /** How the gate admitted it, for revalidation and audit. */
  basis: MandateBasis
  actor: ActorRef
  /** The work the Mandate allows, in words. */
  scope: string
}

/** The active Eval of a Thread. A Thread has at most one. */
export interface Evaluation {
  id: string
  threadKey: string
  triggerIds: string[]
  /** The admissible Trigger that gave the batch its strength; a Ticket the Eval starts takes it as its origin. */
  primary?: string
  strength: Strength
  /** Actor and gate basis of the strongest admissible Trigger; they seed the Mandate on accept. */
  actor: ActorRef
  basis: MandateBasis
  policyVersion: string
  startedAt: string
  /** When the candidate reached the assessor; its deadline counts from here and it cannot expire before. */
  delivered?: string
  deadline: string
  /** When a processing pause began; resuming moves `deadline` later by the pause's length, then clears this. */
  pausedAt?: string
}

/** The Thread aggregate: the consistency boundary of Eval, and the holder of Subscriptions and Decisions. */
export interface Thread {
  key: string
  ref: ThreadRef
  createdAt: string
  /** The time of the newest Trigger on the Thread. */
  lastAt?: string
  /** Tickets subscribed to this Thread; each receives every Trigger as context through fan-out. */
  subscriptions: string[]
  /**
   * The subscribed Tickets whose Executor follows the Thread for read-only context: its messages reach them but grant
   * nothing, and a person's message there resumes none of them that ended.
   */
  context?: string[]
  /** Keys of the Threads that shared a Trigger with this one; context only, never routing. */
  correlated: string[]
  /** Triggers waiting for the next Eval (the debounce buffer). */
  pending: string[]
  evaluating?: Evaluation
  /** How many Evals of its queued Triggers expired in a row, each of which queued them again; a Decision clears it. */
  expired?: number
  /** Source-native attributes its readers and Channels need, plus `label` and `facts` for people. */
  meta: Record<string, unknown>
}

/** Text in both interface languages, or the same text in both. */
export type Text = string | { zh: string; en: string }
/** One fact a Source states about its Thread, such as a room name or a CI result; `problem` marks one that needs a person. */
export interface ThreadFact { label?: Text; value: Text; problem?: true }
/** A Thread's facts by id, in display order. Each writer owns its own fact ids. */
export type ThreadFacts = Record<string, ThreadFact>

export type DecisionKind = 'ignore' | 'accept' | 'stop' | 'unavailable'
/** The outcome of one Eval, recorded on its Thread. */
export interface Decision {
  id: string
  evalId: string
  threadKey: string
  triggerIds: string[]
  policyVersion: string
  at: string
  kind: DecisionKind
  /** Why, by code: one reason, or one per Trigger of the batch it concerns. */
  reason: Reason[]
  strength: Strength
  ticketId?: string
  mandate?: Mandate
  /** Assessor-supplied audit data: rule assessments, direction, evidence. */
  audit?: Record<string, unknown>
  /** A person dismissed the problem an `unavailable` Decision shows. */
  dismissed?: true
}

export type AssignmentState = 'pending' | 'running' | 'ended'
/**
 * What an Assignment reports: work is in progress (`progress`), its worker waits for a Trigger (`waiting`), a result is
 * ready (`ready`), a person must act to unblock or recover it (`blocked` or `failed`), or nothing is left to do (`dropped`).
 */
export type ReportState = 'progress' | 'waiting' | 'ready' | 'blocked' | 'failed' | 'dropped'
/** The binding of a Ticket to one Executor instance. A Ticket has several over time. */
export interface Assignment {
  id: string
  state: AssignmentState
  createdAt: string
  startedAt?: string
  endedAt?: string
  endedReason?: string
  report?: { state: ReportState; summary: string; at: string }
  /** When Inputs last reached the worker; one at or after `report.at` means the worker has been busy since that report. */
  deliveredAt?: string
  /** When a turn last ended with nothing left to run and nothing waiting. */
  idleAt?: string
}

export type TicketInput =
  /** A Trigger on one of its Threads, or attached to it; `human` when a person wrote it. */
  | { id: string; kind: 'trigger'; triggerId: string; at: string; note?: string; human?: true
    /** It reached the Ticket only on a Thread its Executor follows for context. */
    context?: true
    /** When the worker's Session took the message into a step; `null` while it waits. */
    readAt?: string | null
    /** The Assignment it was last delivered to. */
    deliveredTo?: string
    deliveredAt?: string }
  /** The Policy changed in a way that bears on this Ticket, as `effect` says. */
  | { id: string; kind: 'policy-changed'; from: string; to: string; at: string; effect?: PolicyEffect }
  /** A person's message on one of its Threads resumed the ended Ticket under its unchanged Mandate. */
  | { id: string; kind: 'resumed'; triggerId: string; at: string }
  | { id: string; kind: 'text'; text: string; at: string }
  /** A person's answer to the worker's open question; it is human input, so it lifts `waitsForPerson`. */
  | { id: string; kind: 'answer'; text: string; at: string; human: true }
  /** A fact the main Session gave the Ticket from other work: context, which asks for nothing and grants nothing. */
  | { id: string; kind: 'note'; text: string; at: string }

/**
 * How a Policy change bears on a Ticket: the rules it was accepted under that changed or no longer apply;
 * `proactive: false` once inferred work is no longer accepted, as when the accept mode leaves `auto`; and
 * `requesterAllowed: false` once the sender the Ticket is for may no longer start work there.
 */
export interface PolicyEffect {
  rules?: { id: string; name: string; change: 'changed' | 'disabled'; instruction?: string }[]
  proactive?: false
  requesterAllowed?: false
  requester?: ActorRef
}

export type TicketEndBy = 'executor' | 'human'
/** How a Ticket ended: with its result, with a Thread merged or closed, with nothing to do, or stopped by a person. */
export type TicketOutcome = 'completed' | 'merged' | 'closed' | 'dropped' | 'stopped'
/** A question for a person; `triggerId` is the human message that raised it, whose conversation it goes back to. */
export interface Attention { id: string; question: string; triggerId?: string }

/** The Ticket aggregate: an authorized unit of work with its Assignments, Channels, Threads and Inputs. */
export interface Ticket {
  id: string
  title: string
  decisionId: string
  mandate: Mandate
  /** The Channels of the messages it was accepted from; its replies go there. */
  channels: ChannelRef[]
  /** When, by whom and how it ended; an open Ticket has none. */
  ended?: { at: string; by: TicketEndBy; outcome: TicketOutcome; reason?: string }
  /** An open question for a person; cleared by the Executor or when the Ticket ends. */
  attention?: Attention
  assignments: Assignment[]
  inputs: TicketInput[]
  /** Input ids not yet handed to a running Assignment. */
  undelivered: string[]
  /**
   * The Threads a Source made the Ticket follow, such as its result's: a `ready` report ends the Ticket only once
   * {@link followsDone} holds.
   */
  follows?: Follow[]
  /** People's questions the worker answered, whose answers the main Session may send. */
  answers?: string[]
  createdAt: string
  updatedAt: string
  /** The Triggers it was accepted from: the one that started it and the batch its Eval held. */
  origin: { triggerId: string; triggerIds: string[] }
  /** What its Executor chose: its short name, directory and assignment text. */
  execution?: Execution
  /** The latest failed delivery of an Input to its worker, until a delivery succeeds. */
  delivery?: { error: string; at: string }
}

/**
 * A Thread a Ticket follows, by key: `own` when the Ticket opened it, plus when and how it closed.
 * {@link followsDone} holds once no `own` Thread is open, or, when there is none, once every followed Thread closed.
 */
export interface Follow { thread: string; own: boolean; closed?: { at: string; outcome: 'merged' | 'closed' } }
export interface Execution { name: string; directory: string; assignment: string }

/** Whether a Ticket is open: it has not ended. */
export const liveTicket = (ticket: Pick<Ticket, 'ended'>): boolean => !ticket.ended
/** How a Ticket ended. */
export const ticketOutcome = (ticket: Pick<Ticket, 'ended'>): TicketOutcome | undefined => ticket.ended?.outcome
export const runningAssignment = (ticket: Ticket): Assignment | undefined =>
  ticket.assignments.find(assignment => assignment.state === 'running')

/**
 * Whether a Trigger reached a Ticket: it started the Ticket, came to it as an Input, or is on a Thread the Ticket
 * subscribes to. With `context` false, Threads the Ticket follows only for context do not count.
 */
export function reached(ticket: Ticket, trigger: Trigger, thread: (key: string) => Thread | undefined, context = true): boolean {
  if (ticket.origin.triggerId === trigger.id) return true
  const input = ticket.inputs.some(item => item.kind === 'trigger' && item.triggerId === trigger.id)
  return trigger.threads.some(ref => {
    const current = thread(threadKey(ref))
    return current?.subscriptions.includes(ticket.id) === true && (context || !current.context?.includes(ticket.id))
  }) || (input && (context || !trigger.threads.every(ref => thread(threadKey(ref))?.context?.includes(ticket.id))))
}

export const latestAssignment = (ticket: Ticket): Assignment | undefined => ticket.assignments.at(-1)
/** The latest report any of a Ticket's Assignments made, which is what the Ticket last said. */
export const latestReport = (ticket: Pick<Ticket, 'assignments'>): Assignment['report'] =>
  ticket.assignments.findLast(assignment => assignment.report)?.report

/**
 * Until when a Ticket's worker had a turn to read what reached it: its latest report, but a `progress` report when
 * `progress` is false, or the end of its latest turn, whichever is later.
 */
export function readUntil(ticket: Pick<Ticket, 'assignments'>, progress = true): string {
  const report = ticket.assignments.findLast(assignment => assignment.report && (progress || assignment.report.state !== 'progress'))?.report
  return [report?.at ?? '', ...ticket.assignments.map(assignment => assignment.idleAt ?? '')].reduce((a, b) => a > b ? a : b)
}

/**
 * Whether a Ticket waits for a person: its latest Assignment reported `blocked` or `failed`, and no person's message
 * reached it since. A later report that is neither, a person's message, or a retry lifts it.
 */
export function waitsForPerson(ticket: Ticket): boolean {
  const report = latestAssignment(ticket)?.report
  if (report?.state !== 'blocked' && report?.state !== 'failed') return false
  return !ticket.inputs.some(input =>
    (input.kind === 'answer' || (input.kind === 'trigger' && input.human && !input.context)) && input.at >= report.at)
}
