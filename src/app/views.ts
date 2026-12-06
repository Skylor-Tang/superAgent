/**
 * Views: what the panel reads, derived from the Store.
 *
 * Every view answers one of the panel's three questions — does anything need me now, is the system doing the right thing,
 * what happened to this one piece of work — and each count is the length of the list it links to. No view writes.
 */
import { followupOwners, latestAssignment, latestReport, liveTicket, ticketOutcome, threadKey, type Decision, type Thread, type Ticket, type Trigger }
  from '../core/model.ts'
import { ticketStage, canRetry, type TicketStage } from '../core/stage.ts'
import { reasonText } from '../core/reasons.ts'
import { LIMITS } from './limits.ts'
import { redactLlm } from './llm.ts'
import { redactFields } from './secrets.ts'
import type { Runtime } from './runtime.ts'
import type { Health } from './health.ts'
import type { Receipt } from './store.ts'

const DAY = 24 * 60 * 60 * 1000

export interface TicketRow {
  id: string
  title: string
  stage: TicketStage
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
  /** Threads the Ticket still follows unclosed, such as review topics a bulk accept can close. */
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
  kind: string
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

/**
 * One page of a resource's text: a Trigger's text is read at most `LIMITS.textPage` characters at a time, and the row
 * carries its full length so the panel can say how much of it is shown.
 */
const page = (text: string): string => text.length > LIMITS.textPage ? text.slice(0, LIMITS.textPage) : text

const threadLabel = (thread: Thread | undefined, key: string): string => {  const meta = thread?.meta ?? {}
  const label = meta.label ?? meta.room ?? meta.thread
  return typeof label === 'string' && label ? label : key
}

/** Derive every view once, from one Runtime. Each method reads the Store and returns plain JSON. */
export function createViews(runtime: Runtime) {
  const store = runtime.store
  const now = () => Date.now()
  const since = () => new Date(now() - DAY).toISOString()

  const tickets = () => store.tickets.list()
  const openTickets = () => store.tickets.open()
  const endedTickets = () => store.tickets.ended()
  const threads = () => store.threads.list()

  const labelOf = (key: string) => threadLabel(store.threads.get(key), key)

  const ticketRow = (ticket: Ticket): TicketRow => {
    const origin = store.triggers.get(ticket.origin.triggerId)
    const openFollows = (ticket.follows ?? []).filter(follow => !follow.closed).map(follow => follow.thread)
    return {
      id: ticket.id,
      title: ticket.title,
      stage: ticketStage(ticket),
      strength: ticket.mandate.strength,
      rules: ticket.mandate.basis.rules ?? [],
      via: ticket.mandate.basis.via,
      ...origin?.threads[0] ? { thread: threadKey(origin.threads[0]) } : {},
      ...origin ? { source: origin.source } : {},
      createdAt: ticket.createdAt,
      updatedAt: ticket.updatedAt,
      ...latestReport(ticket) ? { report: latestReport(ticket)! } : {},
      ...ticket.attention ? { question: ticket.attention.question } : {},
      retryable: canRetry(ticket),
      ...openFollows.length ? { openFollows } : {},
      ...ticket.ended ? { ended: ticket.ended } : {},
      ...ticket.delivery ? { deliveryError: ticket.delivery.error } : {},
    }
  }

  /** The part of a decision's audit a person can read: what each rule said, and why the direction was settled. */
  const auditOf = (audit: Record<string, unknown> | undefined): DecisionAudit | undefined => {
    if (!audit) return undefined
    const direction = audit.direction
    return {
      ...Array.isArray(audit.rule_assessments)
        ? { ruleAssessments: audit.rule_assessments as NonNullable<DecisionAudit['ruleAssessments']> } : {},
      ...direction && typeof direction === 'object'
        ? { direction: direction as NonNullable<DecisionAudit['direction']> } : {},
      ...typeof audit.intent_evidence === 'string' ? { intentEvidence: audit.intent_evidence } : {},
    }
  }

  const decisionRow = (decision: Decision): DecisionRow => {
    const audit = auditOf(decision.audit)
    return {
      id: decision.id,
      threadKey: decision.threadKey,
      threadLabel: labelOf(decision.threadKey),
      at: decision.at,
      kind: decision.kind,
      strength: decision.strength,
      // The trigger id is useful in logs, but the row already lists the triggers; keep the sentence for people.
      reason: decision.reason.map(item => reasonText({ ...item, triggerId: undefined })).join('; '),
      reasonCodes: decision.reason.map(reason => reason.code),
      triggerIds: decision.triggerIds,
      ...decision.ticketId ? { ticketId: decision.ticketId } : {},
      rules: decision.mandate?.basis.rules ?? [],
      ...decision.audit?.would_accept ? { wouldAccept: decision.audit.proposal as { title?: string; scope?: string } } : {},
      ...audit ? { audit } : {},
      dismissed: !!decision.dismissed,
    }
  }

  const triggerRow = (trigger: Trigger): TriggerRow => {
    const disposition = store.triggers.disposition(trigger.id)
    return {
      id: trigger.id,
      threadKey: threadKey(trigger.threads[0]!),
      source: trigger.source,
      actor: trigger.actor.id,
      human: trigger.human,
      ...trigger.addressed ? { addressed: trigger.addressed } : {},
      text: page(trigger.text),
      chars: trigger.text.length,
      at: trigger.at,
      ...disposition?.filtered ? { filtered: reasonText(disposition.filtered) } : {},
      ...disposition?.evalId ? { evalId: disposition.evalId } : {},
      ...disposition?.decisionId ? { decisionId: disposition.decisionId } : {},
      fanout: disposition?.fanout ?? [],
      ...disposition?.context ? { context: disposition.context } : {},
      ...disposition?.handbacks ? { handbacks: disposition.handbacks.map(item => ({ ticketId: item.ticketId, reason: item.reason })) } : {},
      owned: followupOwners(trigger, store).length > 0,
    }
  }

  return {
    /** The header's facts: one line a supervisor can trust before reading any list. */
    state() {
      const settings = store.kvGetJson<boolean>('settings-block:pause') ?? false
      const problems = runtime.health.problems()
      return {
        policyVersion: runtime.settings.version(),
        revision: runtime.settings.revision(),
        mode: runtime.settings.current().eval.mode,
        paused: settings,
        judge: runtime.judgeLabel(),
        problems: problems.length,
        pendingEffects: runtime.effects.pending(),
        workers: { active: runtime.executor.activeCount(), max: runtime.settings.current().executor.maxWorkers },
        events: store.events.recent(40),
      }
    },

    health(): Health[] {
      return runtime.health.all()
    },

    /** Question 1: does anything need me now? Then the last day's flow, then load. */
    overview() {
      const open = openTickets()
      const rows = open.map(ticketRow)
      const needsPerson = rows.filter(row => row.stage.stage === 'person')
      const byAction = {
        answer: needsPerson.filter(row => row.stage.stage === 'person' && row.stage.action === 'answer').length,
        review: needsPerson.filter(row => row.stage.stage === 'person' && row.stage.action === 'review').length,
        delivery: needsPerson.filter(row => row.stage.stage === 'person' && row.stage.action === 'delivery').length,
        blocked: needsPerson.filter(row => row.stage.stage === 'person' && row.stage.action === 'blocked').length,
        failed: needsPerson.filter(row => row.stage.stage === 'person' && row.stage.action === 'failed').length,
      }
      const sinceValue = since()
      const recent = store.triggersSince(sinceValue)
      const judged = store.decisionFlow(sinceValue)
      const flow = {
        received: recent.length,
        filtered: recent.filter(item => item.disposition?.filtered).length,
        fannedOut: recent.filter(item => (item.disposition?.fanout.length ?? 0) > 0).length,
        decisions: judged.judged,
        accepted: judged.accepted,
        ignored: judged.ignored,
        stopped: judged.stopped,
        unavailable: judged.unavailable,
      }
      const settings = runtime.settings.current()
      return {
        needsPerson,
        byAction,
        problems: runtime.health.problems(),
        failing: store.failingReceipts(5).map(receiptRow),
        flow,
        load: {
          active: runtime.executor.activeCount(),
          max: settings.executor.maxWorkers,
          working: rows.filter(row => row.stage.stage === 'working' && row.stage.action !== 'queued').length,
          queued: rows.filter(row => row.stage.stage === 'working' && row.stage.action === 'queued').length,
          idle: rows.filter(row => row.stage.stage === 'idle').length,
          open: store.tickets.count('open'),
        },
        recentTickets: rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 6),
      }
    },

    /** Question 2, part one: the Sources, their last day, and what they filtered. */
    sources() {
      const instances = runtime.registry.instances().map(instance => {
        const health = runtime.health.get(`source:${instance.kind.id}`)
        const recent = store.triggersSince(since()).filter(item => item.trigger.source === instance.id)
        return {
          id: instance.id,
          kind: instance.kind.id,
          title: instance.kind.title,
          description: instance.kind.description,
          enabled: instance.enabled,
          ...instance.problem ? { problem: instance.problem } : {},
          config: redactFields(instance.kind.fields, instance.config).config,
          fields: instance.kind.fields,
          scopes: instance.scopes,
          counts: {
            received: recent.length,
            filtered: recent.filter(item => item.disposition?.filtered).length,
            fannedOut: recent.filter(item => (item.disposition?.fanout.length ?? 0) > 0).length,
          },
          health,
        }
      })
      const dropped = store.receipts(200).filter(receipt => receipt.status === 'dropped').map(receiptRow)
      const outbox = store.receipts(100).filter(receipt => receipt.status === 'pending').map(receiptRow)
      return { instances, dropped, outbox }
    },

    /** A Source's own words: the conversation a person writes into, and the agent answers in. */
    conversation(sourceId: string, room: string, topic?: string, before?: string) {
      const page = store.forumMessages(sourceId, room, topic, 201, before)
      const hasMore = page.length > 200
      return {
        rooms: store.forumRooms(sourceId),
        topics: store.forumTopics(sourceId, room),
        messages: hasMore ? page.slice(1) : page,
        hasMore,
        rows: runtime.registry.scopes(sourceId),
      }
    },

    /** Question 2, part two: Threads, by what a supervisor is looking for. */
    threads(filter: 'subscribed' | 'evaluating' | 'new' | 'all' = 'all', limit = 100, offset = 0) {
      const recent = store.triggersSince(since())
      const counts = new Map<string, number>()
      for (const item of recent) for (const ref of item.trigger.threads) {
        const key = threadKey(ref)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const rows: ThreadRow[] = threads().map(thread => {
        const last = store.decisions.byThread(thread.key).at(-1)
        return {
          key: thread.key,
          label: threadLabel(thread, thread.key),
          source: thread.ref.source,
          subscriptions: thread.subscriptions.length,
          pending: thread.pending.length,
          evaluating: !!thread.evaluating,
          triggers24h: counts.get(thread.key) ?? 0,
          ...thread.lastAt ? { lastAt: thread.lastAt } : {},
          ...last ? { lastDecision: { kind: last.kind, at: last.at, reason: reasonText(last.reason) } } : {},
        }
      })
      const filtered = rows.filter(row => filter === 'all' ? true
        : filter === 'subscribed' ? row.subscriptions > 0
          : filter === 'evaluating' ? row.evaluating
            : row.triggers24h > 0)
      const sorted = filtered.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''))
      return { items: sorted.slice(offset, offset + limit), total: sorted.length }
    },

    /** One Decision by id, so a search result outside the current page still opens its audit. */
    decision(id: string) {
      const decision = store.decisions.get(id)
      return decision ? decisionRow(decision) : undefined
    },

    /** Question 3: one Thread, from Trigger through Decision to the Tickets it reached. */
    thread(key: string, before?: string) {
      const thread = store.threads.get(key)
      const page = store.triggerThread(key, 61, before)
      const hasMore = page.length > 60
      const rows = page.slice(0, 60).map(triggerRow)
      const threadDecisions = store.decisions.byThread(key).slice(-200)
      return {
        key,
        label: threadLabel(thread, key),
        ref: thread?.ref,
        subscriptions: thread?.subscriptions ?? [],
        context: thread?.context ?? [],
        correlated: thread?.correlated ?? [],
        pending: thread?.pending ?? [],
        evaluating: thread?.evaluating ?? null,
        meta: thread?.meta ?? {},
        triggers: rows,
        hasMore,
        decisions: threadDecisions.map(decisionRow),
        tickets: thread?.subscriptions.flatMap(id => store.tickets.get(id) ?? []).map(ticketRow) ?? [],
      }
    },

    /** Question 2, part three: the Decisions, by what was decided. */
    decisions(filter: 'all' | 'accept' | 'ignore' | 'stop' | 'unavailable' = 'all', limit = 100, offset = 0) {
      const kind = filter === 'all' ? undefined : filter
      return { items: store.decisions.byKind(kind, limit, offset).map(decisionRow), total: store.decisions.count(kind) }
    },

    /** Question 1, part two: the Tickets, by stage. */
    tickets(filter: 'open' | 'pending' | 'working' | 'waiting' | 'ended' | 'person' = 'open', limit = 100, offset = 0) {
      const closed = filter === 'ended'
      const all = (closed ? endedTickets() : openTickets()).map(ticketRow)
      const items = all.filter(row => {
        if (closed) return !!row.ended
        if (row.ended) return false
        if (filter === 'open') return true
        if (filter === 'person') return row.stage.stage === 'person'
        if (filter === 'waiting') return row.stage.stage === 'idle'
        if (filter === 'pending') return row.stage.stage === 'working' && row.stage.action === 'queued'
        return row.stage.stage === 'working'
      })
      const rank = (row: TicketRow): number => row.ended ? 3 : row.stage.stage === 'person' ? 0 : row.stage.stage === 'working' ? 1 : 2
      items.sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt))
      return { items: items.slice(offset, offset + limit), total: items.length }
    },

    /** One Ticket: why it exists, what it waits for, what it has been told, and what its worker did. */
    ticket(id: string) {
      const ticket = store.tickets.get(id)
      if (!ticket) return undefined
      const origin = store.triggers.get(ticket.origin.triggerId)
      const decision = store.decisions.get(ticket.decisionId)
      const threadsOf = ticket.inputs.flatMap(input => input.kind === 'trigger'
        ? store.triggers.get(input.triggerId)?.threads.map(ref => threadKey(ref)) ?? [] : [])
      const inputs = ticket.inputs.map(input => ({
        id: input.id,
        kind: input.kind,
        at: input.at,
        ...input.kind === 'trigger' ? {
          triggerId: input.triggerId, human: !!input.human, context: !!input.context,
          text: store.triggers.get(input.triggerId)?.text ?? '', readAt: input.readAt ?? null,
          undelivered: ticket.undelivered.includes(input.id), ...input.note ? { note: input.note } : {},
        } : {},
        ...input.kind === 'policy-changed' ? { from: input.from, to: input.to, effect: input.effect } : {},
        ...input.kind === 'text' || input.kind === 'note' || input.kind === 'answer' ? { text: input.text } : {},
        ...input.kind === 'resumed' ? { triggerId: input.triggerId } : {},
      }))
      return {
        ...ticketRow(ticket),
        mandate: ticket.mandate,
        channels: ticket.channels,
        origin: {
          triggerId: ticket.origin.triggerId,
          text: origin?.text ?? '',
          actor: origin?.actor.id ?? '',
          source: origin?.source ?? '',
          at: origin?.at ?? ticket.createdAt,
          thread: origin?.threads[0] ? threadKey(origin.threads[0]) : undefined,
        },
        decision: decision ? decisionRow(decision) : undefined,
        execution: ticket.execution,
        assignments: ticket.assignments
          .slice()
          .reverse()
          .map(assignment => ({ ...assignment, live: assignment.state === 'running' })),
        inputs: inputs.slice().reverse(),
        undelivered: ticket.undelivered,
        follows: ticket.follows ?? [],
        threads: [...new Set(threadsOf)],
        canRetry: canRetry(ticket),
        answerTo: ticket.attention?.triggerId,
        mayRequestStatus: liveTicket(ticket) && latestAssignment(ticket)?.report?.state === 'waiting',
      }
    },

    /** Question 2, part four: settings and their history, plus the two facts a save needs. */
    settings() {
      const settings = runtime.settings.current()
      // The panel reads this, so keys and Source credentials are replaced by facts about them before they leave the server.
      const redactedSettings = {
        ...settings,
        llm: redactLlm(settings.llm),
        sources: Object.fromEntries(Object.entries(settings.sources).map(([id, instance]) => {
          const kind = runtime.registry.instance(id)?.kind
          return [id, { ...instance, config: kind ? redactFields(kind.fields, instance.config).config : instance.config }]
        })),
      }
      return {
        revision: runtime.settings.revision(),
        policyVersion: runtime.settings.version(),
        settings: redactedSettings,
        sources: runtime.registry.instances().map(instance => {
          const redacted = redactFields(instance.kind.fields, instance.config)
          return {
            id: instance.id, kind: instance.kind.id, title: instance.kind.title, fields: instance.kind.fields,
            enabled: settings.sources[instance.id]?.enabled ?? false,
            config: redacted.config, secrets: redacted.secrets, scopes: instance.scopes,
            policy: settings.policy.sources[instance.id] ?? { allowed: [], admission: {} },
            ...instance.problem ? { problem: instance.problem } : {},
          }
        }),
        judge: runtime.judgeLabel(),
        stateDir: runtime.stateDir,
        storage: runtime.storage(),
      }
    },

    history() { return runtime.settings.history(30) },

    /** The header search: Triggers by text or id, Threads by label or key, Tickets by title, Decisions by reason/audit. */
    search(query: string) {
      const needle = query.trim().toLowerCase()
      if (!needle) return { triggers: [], threads: [], tickets: [], decisions: [] }
      return {
        triggers: store.searchTriggers(needle, 8).map(triggerRow),
        threads: threads().filter(thread => thread.key.toLowerCase().includes(needle) || threadLabel(thread, thread.key).toLowerCase().includes(needle))
          .slice(0, 6).map(thread => ({ key: thread.key, label: threadLabel(thread, thread.key), source: thread.ref.source })),
        tickets: tickets().filter(ticket => ticket.title.toLowerCase().includes(needle) || ticket.id.includes(needle))
          .slice(0, 6).map(ticketRow),
        decisions: store.searchDecisions(needle, 6).map(decisionRow),
      }
    },
  }
}

export type Views = ReturnType<typeof createViews>

const receiptRow = (receipt: Receipt) => ({
  id: receipt.id,
  kind: receipt.kind,
  status: receipt.status,
  text: receipt.text,
  ticketId: receipt.ticketId,
  source: receipt.channel.source,
  thread: receipt.channel.thread,
  failures: receipt.failures,
  lastError: receipt.lastError,
  droppedReason: receipt.droppedReason,
  at: receipt.at,
})

export type { Receipt as ReceiptRow }
export const ticketOutcomeOf = ticketOutcome
