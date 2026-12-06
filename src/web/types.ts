/** The shapes the panel reads from the management API, mirroring `src/app/views.ts` and `src/app/http.ts`. */
import type { LlmEndpointView } from '../app/llm.ts'

export type { LlmEndpointView }

export type Localized = { zh: string; en: string } | string

export interface ProjectSummary {
  id: string
  name: string
  root: string
  createdAt: string
  healthy: boolean
  problems: number
  needsPerson: number
  running: number
  open: number
  mode: string
  paused: boolean
  error?: string
}

export interface ProjectsView {
  projects: ProjectSummary[]
  defaultId: string
}

export type RouterResult = 'stored' | 'duplicate' | 'filtered' | 'ignored' | 'error'
export interface RouterCounters {
  received: number
  stored: number
  duplicate: number
  filtered: number
  ignored: number
  errors: number
  lastAt?: string
}
export interface RouterRoute {
  projectId: string
  projectName: string
  sourceId: string
  kind: string
  identifier: string
  enabled: boolean
  lastAt?: string
  lastResult?: RouterResult
  lastError?: string
}
export interface RouterRecord {
  at: string
  source: string
  sourceId?: string
  projectId?: string
  projectName?: string
  identifier?: string
  result: RouterResult
  error?: string
}
export interface RouterView {
  counters: RouterCounters
  routes: RouterRoute[]
  recent: RouterRecord[]
}

export interface Stage {
  stage: 'person' | 'working' | 'idle' | 'ended'
  action?: 'delivery' | 'answer' | 'review' | 'blocked' | 'failed' | 'queued'
}

export interface TicketRow {
  id: string
  title: string
  stage: Stage
  strength: 'explicit' | 'inferred'
  rules: string[]
  via: string
  thread?: string
  source?: string
  createdAt: string
  updatedAt: string
  report?: { state: string; summary: string; at: string }
  question?: string
  retryable: boolean
  openFollows?: string[]
  ended?: { at: string; by: string; outcome: string; reason?: string }
  deliveryError?: string
}

export interface ThreadRow {
  key: string
  label: string
  source: string
  subscriptions: number
  pending: number
  evaluating: boolean
  triggers24h: number
  lastAt?: string
  lastDecision?: { kind: string; at: string; reason: string }
}

export interface DecisionAudit {
  ruleAssessments?: { rule_id: string; matched: boolean; reason: string }[]
  direction?: { implementation_requested: boolean; target_basis: string; requires_design_decision: boolean; evidence: string }
  intentEvidence?: string
}

export interface DecisionRow {
  id: string
  threadKey: string
  threadLabel: string
  at: string
  kind: 'accept' | 'ignore' | 'stop' | 'unavailable'
  strength: string
  reason: string
  reasonCodes: string[]
  triggerIds: string[]
  ticketId?: string
  rules: string[]
  wouldAccept?: { title?: string; scope?: string }
  audit?: DecisionAudit
  dismissed: boolean
}

export interface TriggerRow {
  id: string
  threadKey: string
  source: string
  actor: string
  human: boolean
  addressed?: string
  text: string
  /** The Trigger's full text length, so a paged row can say how much it is holding back. */
  chars: number
  at: string
  filtered?: string
  evalId?: string
  decisionId?: string
  fanout: string[]
  context?: string[]
  handbacks?: { ticketId: string; reason: string }[]
  owned: boolean
}

export interface HealthRow {
  id: string
  owner: string
  state: 'ok' | 'error'
  failures: number
  message?: string
  at?: string
}

export interface ReceiptRow {
  id: string
  kind: string
  status: 'pending' | 'sent' | 'dropped'
  text: string
  ticketId?: string
  source: string
  thread: string
  failures: number
  lastError?: string
  droppedReason?: string
  at: string
}

export interface State {
  policyVersion: string
  revision: number
  mode: 'off' | 'observe' | 'auto'
  paused: boolean
  judge: { name: string; detail: string }
  problems: number
  pendingEffects: number
  workers: { active: number; max: number }
  events: { type: string; at: string; data: unknown }[]
}

export interface Overview {
  needsPerson: TicketRow[]
  byAction: Record<'answer' | 'review' | 'delivery' | 'blocked' | 'failed', number>
  problems: HealthRow[]
  failing: ReceiptRow[]
  flow: { received: number; filtered: number; fannedOut: number; decisions: number; accepted: number; ignored: number; stopped: number; unavailable: number }
  load: { active: number; max: number; working: number; queued: number; idle: number; open: number }
  recentTickets: TicketRow[]
}

export interface SecretView { has: boolean; hint: string }

export interface FieldSpec {
  key: string
  label: Localized
  hint?: Localized
  type: 'text' | 'switch' | 'number' | 'rows'
  /** A write-only text field: the panel reads `has`/`hint` from the source's `secrets`. */
  secret?: true
  advanced?: true
  placeholder?: string
  rows?: { key: string; label: Localized; type: 'text' | 'switch'; placeholder?: string }[]
}

export interface SourceInstance {
  id: string
  kind: string
  title: Localized
  description: Localized
  enabled: boolean
  problem?: string
  config: Record<string, unknown>
  fields: FieldSpec[]
  scopes: { id: string; label: Localized; observed: boolean }[]
  counts: { received: number; filtered: number; fannedOut: number }
  health?: HealthRow
}

export interface Sources {
  instances: SourceInstance[]
  dropped: ReceiptRow[]
  outbox: ReceiptRow[]
}

export interface ForumMessage {
  id: string
  actor: string
  actorName?: string
  human: boolean
  text: string
  addressed?: string
  at: string
  kind: string
  topic?: string
}

export interface Conversation {
  rooms: { room: string; messages: number; lastAt?: string }[]
  topics: { topic: string; messages: number; lastAt?: string }[]
  messages: ForumMessage[]
  hasMore: boolean
  rows: { id: string; label: Localized; observed: boolean }[]
}


export interface ConversationProject {
  id: string
  name: string
  root: string
}
export interface ConversationRoom {
  projectId: string
  projectName: string
  sourceId: string
  sourceTitle: Localized
  room: string
  roomLabel: Localized
  messages: number
  lastAt?: string
}
export interface ConversationMessage {
  projectId: string
  projectName: string
  sourceId: string
  sourceTitle: Localized
  room: string
  roomLabel: Localized
  id: string
  actor: string
  actorName?: string
  human: boolean
  text: string
  at: string
  topic?: string
  addressed?: string
}
export interface ConversationsView {
  projects: ConversationProject[]
  rooms: ConversationRoom[]
  messages: ConversationMessage[]
  hasMore: boolean
  room?: string
  projectId?: string
}

export interface ThreadDetail {
  key: string
  label: string
  ref?: { source: string; id: string }
  subscriptions: string[]
  context: string[]
  correlated: string[]
  pending: string[]
  evaluating: { id: string; triggerIds: string[]; strength: string; policyVersion: string; startedAt: string; deadline: string; delivered?: string } | null
  meta: Record<string, unknown>
  triggers: TriggerRow[]
  hasMore: boolean
  decisions: DecisionRow[]
  tickets: TicketRow[]
}

export interface TicketDetail extends TicketRow {
  mandate: {
    strength: string
    policyVersion: string
    scope: string
    actor: { source: string; id: string }
    basis: { via: string; rules?: string[]; cell?: string; addressed?: string; sender?: string; row?: string; scope?: Record<string, unknown> }
  }
  channels: { source: string; thread: string; address: Record<string, string> }[]
  origin: { triggerId: string; text: string; actor: string; source: string; at: string; thread?: string }
  decision?: DecisionRow
  execution?: { name: string; directory: string; assignment: string }
  assignments: {
    id: string; state: string; createdAt: string; startedAt?: string; endedAt?: string; endedReason?: string
    report?: { state: string; summary: string; at: string }; live: boolean; idleAt?: string; deliveredAt?: string
  }[]
  inputs: {
    id: string; kind: string; at: string; text?: string; triggerId?: string; human?: boolean; context?: boolean
    readAt?: string | null; undelivered?: boolean; note?: string; from?: string; to?: string
    effect?: { rules?: { id: string; name: string; change: string; instruction?: string }[]; proactive?: false; requesterAllowed?: false }
  }[]
  undelivered: string[]
  follows: { thread: string; own: boolean; closed?: { at: string; outcome: string } }[]
  threads: string[]
  canRetry: boolean
  mayRequestStatus: boolean
  answerTo?: string
}

export interface StorageView {
  file: string
  bytes: number
  walBytes: number
  shmBytes: number
  counts: { triggers: number; threads: number; tickets: number; decisions: number; events: number; receipts: number }
}

export interface SettingsView {
  revision: number
  policyVersion: string
  settings: {
    paused: boolean
    policy: { rules: { id: string; name: string; enabled: boolean; instruction: string }[]; sources: Record<string, { allowed: { id: string; name?: string }[]; bots?: { id: string; name?: string }[]; admission: Record<string, Record<string, string>> }> }
    eval: { mode: 'off' | 'observe' | 'auto'; timeoutSeconds: number }
    executor: { maxWorkers: number; directory: string; prepare: string; workerCommand: string }
    /** The keys never reach the browser: only whether one is set, and its last characters. */
    llm: { judge: LlmEndpointView; worker: LlmEndpointView }
    sources: Record<string, { enabled: boolean; config: Record<string, unknown> }>
  }
  sources: { id: string; kind: string; title: Localized; fields: FieldSpec[]; enabled: boolean; config: Record<string, unknown>
    secrets: Record<string, SecretView>; scopes: { id: string; label: Localized; observed: boolean }[]
    policy: { allowed: { id: string; name?: string }[]; bots?: { id: string; name?: string }[]; admission: Record<string, Record<string, string>> }
    problem?: string }[]
  judge: { name: string; detail: string }
  stateDir: string
  storage: StorageView
}

export interface HistoryRow { revision: number; at: string; origin: string; json: string; summary: string }

export interface SearchResult {
  triggers: TriggerRow[]
  threads: { key: string; label: string; source: string }[]
  tickets: TicketRow[]
  decisions: DecisionRow[]
}
