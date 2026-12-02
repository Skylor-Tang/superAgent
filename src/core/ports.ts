/** The ports the core depends on: state, Policy, Source scope, assessor, executor, outbox. Adapters live in `src/app`. */
import type { Assignment, ChannelRef, Decision, DecisionKind, Mandate, MandateBasis, Strength, Thread, Ticket, TicketEndBy, TicketOutcome, Trigger, TriggerDisposition }
  from './model.ts'
import type { Reason } from './reasons.ts'

/** The gate's verdict: inadmissible with a reason code, or admissible with its strength and Mandate basis. */
export type GateResult =
  | { admissible: false; reason: string }
  | { admissible: true; strength: Strength; basis: MandateBasis }

/**
 * Whether a Source receives a Trigger; `observed` when it also receives messages not addressed to the agent, and `row`
 * the receiving scope the Policy's admission table names, such as a room.
 */
export type ScopeResult =
  | { listened: true; observed: boolean; row?: string }
  | { listened: false; reason: string }

/** Source configuration as the domain sees it: what each Source listens to, per Trigger or per recorded Mandate basis. */
export interface SourceScope {
  scope(input: { source: string; meta: Record<string, unknown> }): ScopeResult
}

/** Versioned rules. `gate` decides who may originate work; Source scope is deliberately not part of it. */
export interface Policy {
  version: string
  paused: boolean
  gate(trigger: Trigger, thread: Thread, tickets: Ticket[]): GateResult
  /** Re-check a Mandate's gate-layer basis under this Policy, such as before an ended Ticket resumes. */
  revalidate(mandate: Mandate): boolean
  /** Whether an inferred candidate may be accepted on the rules its assessment matched. */
  admitsInferred(rules: readonly string[]): boolean
  /** How long an assessor may take before an Eval is recorded `unavailable`. */
  evalTimeoutMs: number
}

/** What the assessor receives: bounded facts, never authority. */
export interface Candidate {
  evalId: string
  thread: Thread
  triggers: Trigger[]
  strength: Strength
  policyVersion: string
  /** Every Ticket on the Thread, including ended ones, for the duplicate judgement. */
  tickets: Ticket[]
}

export type AssessmentOutcome =
  | { kind: 'ignore'; reason: string | Reason; audit?: Record<string, unknown> }
  | { kind: 'unavailable'; reason: string | Reason; audit?: Record<string, unknown> }
  /** An accept: `rules` the assessment matched and `acknowledgement` the accept carries. */
  | { kind: 'accept'; title: string; scope: string; reason: string | Reason; acknowledgement?: string
    rules?: string[]; audit?: Record<string, unknown>; name?: string; note?: string }
  | { kind: 'stop'; ticketId: string; reason: string | Reason; audit?: Record<string, unknown> }

/** Semantic judgement. `request` queues an assessment idempotently per `evalId`; the outcome returns through `Engine.decide`. */
export interface Assessor {
  request(candidate: Candidate): void
  /** Called whenever an Eval ends, decided or not, so the assessor drops what it kept for it. */
  release?(evalId: string): void
}

/**
 * Runs Assignments. The Engine calls it inside its own commands, so every method only queues work; the Executor reports
 * back through the Engine's callbacks.
 */
export interface Executor {
  /** Queue a pending Assignment for launch; reports back through `assignmentStarted` or a `failed` report. */
  start(ticket: Ticket, assignment: Assignment): void
  /** Queue delivery of a Ticket's waiting Inputs to its running Assignment. */
  deliver(ticket: Ticket, assignment: Assignment): void
  /** End an Assignment's work; called after the Ticket or Assignment has already ended in the domain. */
  stop(ticket: Ticket, assignment: Assignment, reason: string): void
}

/** A message for a Channel; `ticketId` names the Ticket it is for, when there is one. */
export interface OutboundMessage {
  id: string
  channel: ChannelRef
  text: string
  kind: 'acknowledgement' | 'answer' | 'reply' | 'notice' | 'attention'
  ticketId?: string
}
/** A queued message waits (`pending`), went out (`sent`), or was dropped because its conversation can never receive it. */
export type ReplyStatus = 'pending' | 'sent' | 'dropped'

/** The messages queued for Channels. The Engine queues them inside its commands; a sender delivers them later. */
export interface Outbox {
  /** Queue a message idempotently; an id queued before keeps its first message. */
  send(message: OutboundMessage): void
  /** Whether a message was queued, and what became of it. */
  status(id: string): ReplyStatus | undefined
  /** Withdraw a message that has not gone out. */
  withdraw(id: string): void
}

/** What the Engine reports after a change, by event type. */
export interface DomainEvents {
  'trigger.received': { triggerId: string; threads: string[] }
  'eval.started': { evalId: string; threadKey: string; triggerIds: string[]; strength: Strength }
  'decision.recorded': { decisionId: string; kind: DecisionKind; threadKey: string }
  'ticket.created': { ticketId: string; decisionId: string; strength: Strength }
  'ticket.resumed': { ticketId: string; triggerId: string }
  'ticket.ended': { ticketId: string; by: TicketEndBy; outcome: TicketOutcome; reason?: string }
  'assignment.started': { ticketId: string; assignmentId: string }
  'assignment.ended': { ticketId: string; assignmentId: string; reason: string }
  'thread.subscribed': { threadKey: string; ticketId: string }
  'thread.unsubscribed': { threadKey: string; ticketId: string; by: 'person' | 'executor'; reason?: string }
  'trigger.requeued': { triggerId: string }
  'policy.changed': { from: string; to: string }
}
export type DomainEvent = { [K in keyof DomainEvents]: { type: K; at: string; data: DomainEvents[K] } }[keyof DomainEvents]

/** Durable state. Every method is synchronous, so `atomic` can wrap a unit of work in one transaction. */
export interface Repositories {
  atomic<T>(work: () => T): T
  triggers: {
    get(id: string): Trigger | undefined
    save(trigger: Trigger): void
    disposition(id: string): TriggerDisposition | undefined
    saveDisposition(id: string, value: TriggerDisposition): void
    list(): Trigger[]
  }
  threads: {
    get(key: string): Thread | undefined
    save(thread: Thread): void
    list(): Thread[]
    /** Threads with Triggers queued for Eval, or an Eval in progress. */
    active(): Thread[]
  }
  tickets: {
    get(id: string): Ticket | undefined
    save(ticket: Ticket): void
    list(): Ticket[]
    open(): Ticket[]
    /** Tickets with undelivered Inputs, or a pending or running Assignment. */
    active(): Ticket[]
  }
  decisions: {
    get(id: string): Decision | undefined
    save(decision: Decision): void
    byThread(key: string): Decision[]
    list(): Decision[]
  }
}
