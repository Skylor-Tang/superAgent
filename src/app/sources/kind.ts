/** The Source plugin contract: configuration, the scope it listens to, its Channel, and what the panel may do with it. */
import type { ScopeResult, OutboundMessage } from '../../core/ports.ts'
import type { Trigger } from '../../core/model.ts'
import type { SourceContext } from './context.ts'

export interface Localized { zh: string; en: string }

/** A configuration field the settings form renders. `advanced` folds a rarely changed value behind a fold. */
export interface FieldSpec {
  key: string
  label: Localized
  hint?: Localized
  type: 'text' | 'switch' | 'number' | 'rows'
  /** A text field whose value is write-only: the panel reads whether it is set, never the value. */
  secret?: true
  advanced?: true
  placeholder?: string
  rows?: { key: string; label: Localized; type: 'text' | 'switch'; placeholder?: string }[]
}

/** One receiving scope of a Source, and the admission-table row it maps to. */
export interface ReceivingScope { id: string; label: Localized | string; observed: boolean }

/** The instance a database gets for a kind it has never configured: whether it starts on, and what it holds. */
export interface SourceDefaults { enabled: boolean; config: Record<string, unknown> }

/**
 * A Source kind. A kind is reusable code; an instance is one configuration of it. The kind keeps its own words
 * internally (message, room, comment) and translates them into Triggers at the boundary.
 */
export interface SourceKind {
  id: string
  title: Localized
  description: Localized
  fields: FieldSpec[]
  /**
   * The instance this kind gets when a database has none for it.
   *
   * Seeding only happens on a brand-new database, so a kind added after an install was first seeded would otherwise exist
   * in code and nowhere else — registered, but absent from the panel and impossible to configure. A kind that can describe
   * its own starting point therefore reaches an existing install on its next start.
   */
  defaults?(): SourceDefaults
  /**
   * Validate a stored configuration and return it in canonical form. A kind that rejects it disables its instance; the
   * returned object is the only shape the rest of the kind ever receives.
   */
  validate(raw: unknown): Record<string, unknown>
  /** The receiving scopes of this configuration, each naming a row of the Policy's admission table. */
  scopes(config: Record<string, unknown>): ReceivingScope[]
  /** Whether the Source listens to a Trigger, and whether it observes messages not addressed to the agent. */
  scope(config: Record<string, unknown>, trigger: Pick<Trigger, 'meta' | 'addressed'>): ScopeResult
  /** Post a message to one of its Channels: `gone` when the conversation can never receive it, `waiting` when it may later. */
  send?(ctx: SourceContext, config: Record<string, unknown>, message: OutboundMessage): Promise<'sent' | 'gone' | 'waiting'>
  /**
   * Accept a message written by a person in the panel, for a kind whose write side lives in the product itself.
   * `scope` is the receiving row (a room, a thread); `topic` names a Thread inside it when the kind has that concept.
   * Kinds without it are fed by their own poll or webhook.
   */
  post?(ctx: SourceContext, config: Record<string, unknown>, input: {
    scope: string; topic?: string; label?: string; actor: string; actorName?: string; text: string; human: boolean
    /** An idempotency key from the caller: a retry with the same id is the same event. */
    id?: string
    addressed?: 'mention' | 'direct'
  }): Promise<{ triggerId: string }>
  /**
   * Close one of its Threads, such as an accepted review. Optional: a kind whose Threads end on their own never needs it.
   * The kind records the close and reports it through `SourceContext.engine.threadClosed`.
   */
  close?(ctx: SourceContext, config: Record<string, unknown>, thread: string, outcome: 'merged' | 'closed'): void
  /**
   * Take in one event the kind's own system pushed at us, such as a GitHub webhook. Returns what the intake decided, so
   * the caller can answer the sender truthfully. A kind without it is fed by the panel or by its own poll.
   */
  ingest?(ctx: SourceContext, config: Record<string, unknown>, event: {
    payload: Record<string, unknown>
    headers: Record<string, string | undefined>
    /** The exact request body, for a kind that verifies a webhook signature. */
    rawBody?: string
  }): Promise<'stored' | 'duplicate' | 'filtered' | 'ignored'>
  /** When the kind closed a Thread, if it keeps that fact. */
  closed?(ctx: SourceContext, thread: string): { at: string; outcome: 'merged' | 'closed' } | undefined
}
