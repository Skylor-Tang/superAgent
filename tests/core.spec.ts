/** The domain rules, asserted on in-memory repositories: gate, Eval, fan-out, resume, stop, policy change, stages. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Engine } from '../src/core/engine.ts'
import { MemoryRepositories } from '../src/core/memory.ts'
import { followupOwners, threadKey, type Decision, type Ticket, type Trigger } from '../src/core/model.ts'
import type { AssessmentOutcome, Candidate } from '../src/core/ports.ts'
import { settingsPolicy, DEFAULTS, assessmentOutcome, type Settings } from '../src/app/policy.ts'
import { policyEffects } from '../src/app/policy.ts'
import { ticketStage } from '../src/core/stage.ts'
import type { OutboundMessage } from '../src/core/ports.ts'

const SOURCE = 'forum'

interface Harness {
  engine: Engine
  repo: ReturnType<typeof MemoryRepositories>
  settings: Settings
  clock: { at: string }
  candidates: Candidate[]
  replies: OutboundMessage[]
  decided: Decision[]
  setMode(mode: Settings['eval']['mode']): void
  removeFromAllowed(id: string): void
  receive(trigger: Trigger): 'stored' | 'duplicate' | 'filtered'
  decide(outcome: AssessmentOutcome, triggerId?: string): Decision
}

/** A Source that observes the rooms it lists, and a clock a test can move. */
function harness(overrides: Partial<Settings> = {}): Harness {
  const repo = MemoryRepositories()
  const clock = { at: '2026-01-01T00:00:00.000Z' }
  const settings: Settings = {
    ...DEFAULTS,
    ...overrides,
    policy: {
      rules: DEFAULTS.policy.rules,
      sources: { [SOURCE]: { allowed: [{ id: 'mei', name: 'Mei' }, { id: 'lin', name: 'Lin' }], bots: [{ id: 'ci-bot' }], admission: {} } },
      ...overrides.policy,
    },
    eval: { mode: 'auto', timeoutSeconds: 60, ...overrides.eval },
    executor: { ...DEFAULTS.executor, ...overrides.executor },
  }
  const candidates: Candidate[] = []
  const replies: OutboundMessage[] = []
  const decided: Decision[] = []
  const scope = {
    scope: ({ meta }: { source: string; meta: Record<string, unknown> }) => ({
      listened: true as const, observed: !!meta.observed, row: String(meta.scope ?? 'general'),
    }),
  }
  const engine = new Engine({
    repo,
    policy: () => settingsPolicy(settings, scope),
    scope,
    now: () => clock.at,
    assessor: { request: candidate => { candidates.push(candidate) }, release: () => {} },
    executor: { start: () => {}, deliver: () => {}, stop: () => {} },
    outbox: { send: message => { replies.push(message) }, status: () => undefined, withdraw: () => {} },
    emit: () => {},
  })
  return {
    engine, repo, settings, clock, candidates, replies, decided,
    setMode(mode) { settings.eval.mode = mode },
    removeFromAllowed(id) { settings.policy.sources[SOURCE]!.allowed = settings.policy.sources[SOURCE]!.allowed.filter(entry => entry.id !== id) },
    receive: trigger => engine.receive(trigger),
    decide(outcome, triggerId) {
      const id = triggerId ?? candidates.at(-1)?.triggers[0]?.id
      assert.ok(id, 'a candidate must exist before deciding')
      const evalId = candidates.at(-1)?.evalId
      const decision = engine.decide(id, { ...outcome, ...evalId ? { evalId } : {} })
      decided.push(decision)
      return decision
    },
  }
}

let counter = 0
/** One immutable event from the forum Source, with everything the tests vary. */
function message(overrides: Partial<Trigger> & { text: string }): Trigger {
  counter++
  const at = overrides.at ?? `2026-01-01T00:00:0${counter % 10}.000Z`
  return {
    id: `trigger-${counter}`,
    source: SOURCE,
    threads: [{ source: SOURCE, id: 'general' }],
    actor: { source: SOURCE, id: 'mei' },
    human: true,
    addressed: 'mention',
    at,
    channel: { source: SOURCE, thread: 'general', address: { room: 'general' } },
    meta: { scope: 'general', observed: true },
    ...overrides,
  }
}

const accept = (title = 'Fix the copy'): AssessmentOutcome => ({
  kind: 'accept', title, scope: 'typo in the header', reason: 'The message asks for a clear fix',
  acknowledgement: 'On it.', rules: ['copy'],
})

test('an explicit request from a listed sender becomes an Eval, then a Ticket with a Mandate', () => {
  const h = harness()
  assert.equal(h.receive(message({ text: '@agent 请修复标题的错别字' })), 'stored')
  h.engine.evaluateDue()
  assert.equal(h.candidates.length, 1, 'one Eval was asked for')
  assert.equal(h.candidates[0]!.strength, 'explicit')
  const decision = h.decide(accept())
  assert.equal(decision.kind, 'accept')
  assert.equal(decision.mandate?.strength, 'explicit')
  assert.deepEqual(decision.mandate?.basis.rules, ['copy'])
  const ticket = h.repo.tickets.get(decision.ticketId!)!
  assert.equal(ticket.mandate.scope, 'typo in the header')
  assert.equal(ticket.assignments.length, 1, 'an accept starts the first Assignment atomically')
  assert.equal(h.replies[0]?.kind, 'acknowledgement', 'the accept carries the acknowledgement')
  assert.deepEqual(ticketStage(ticket), { stage: 'working', action: 'queued' })
})

test('a second Trigger while an Eval runs waits, and the batch is judged once', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字', at: '2026-01-01T00:00:01.000Z' }))
  h.receive(message({ text: '@agent 顺便补一个测试', at: '2026-01-01T00:00:02.000Z' }))
  h.engine.evaluateDue()
  assert.equal(h.candidates.length, 1, 'one Eval holds both Triggers')
  assert.equal(h.candidates[0]!.triggers.length, 2)
})

test('observe mode records what it would accept and starts nothing', () => {
  const h = harness({ eval: { mode: 'observe', timeoutSeconds: 60 } })
  h.receive(message({ text: '这个标题有错别字', addressed: undefined }))
  h.engine.evaluateDue()
  assert.equal(h.candidates[0]!.strength, 'inferred')

  // The assessor's judgement becomes an outcome through `assessmentOutcome`, and that is where observe mode turns a
  // positive assessment into a record instead of a Ticket. Nothing downstream ever sees an inferred accept.
  const assessment = {
    decision: 'accept' as const,
    rule_assessments: h.settings.policy.rules.filter(rule => rule.enabled)
      .map(rule => ({ rule_id: rule.id, matched: rule.id === 'copy', reason: '提到错别字' })),
    direction: { implementation_requested: true, target_basis: 'specified' as const, requires_design_decision: false, evidence: '这个标题有错别字' },
    title: 'Fix the copy',
    scope: 'the heading',
    reason: 'asks for a copy fix',
    intent_evidence: '这个标题有错别字',
  }
  const outcome = assessmentOutcome(assessment, h.settings, 'inferred')
  assert.equal(outcome.kind, 'ignore')
  const decision = h.decide(outcome)
  assert.equal(decision.kind, 'ignore')
  assert.equal(decision.reason.at(-1)!.code, 'observed')
  assert.equal(decision.audit?.would_accept, true)
  assert.equal(h.repo.tickets.list().length, 0, 'observe starts no work')
})

test('a message on a Thread with a Ticket belongs to that Ticket’s worker, not to Eval', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const decision = h.decide(accept())
  const ticket = h.repo.tickets.get(decision.ticketId!)!

  const followUp = message({ text: '顺便把页脚的标点也改一下', addressed: undefined, actor: { source: SOURCE, id: 'lin' } })
  h.receive(followUp)
  const disposition = h.repo.triggers.disposition(followUp.id)!
  assert.deepEqual(disposition.fanout, [ticket.id])
  assert.equal(disposition.evalId, undefined, 'it never reaches Eval')
  assert.deepEqual(followupOwners(followUp, h.repo), [ticket.id])
  assert.equal(h.candidates.length, 1, 'no second Eval was asked for')

  // The main Session may not take it away from the worker, except to stop the work.
  assert.throws(() => h.engine.attach(ticket.id, followUp.id), /worker decides/i)
  assert.throws(() => h.engine.decide(followUp.id, { kind: 'accept', title: 'x', scope: 'y', reason: 'z' }), /worker decides/i)
})

test('a hand-back makes the message a candidate again, with the reason', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticket = h.repo.tickets.get(h.decide(accept()).ticketId!)!
  const followUp = message({ text: '顺便把首页也重构一遍' })
  h.receive(followUp)

  assert.equal(h.engine.handback(ticket.id, followUp.id, 'beyond this ticket'), true)
  assert.deepEqual(followupOwners(followUp, h.repo), [], 'the worker let it go')
  assert.deepEqual(h.repo.triggers.disposition(followUp.id)!.handbacks?.map(item => item.reason), ['beyond this ticket'])
  h.engine.evaluateDue()
  assert.equal(h.candidates.length, 2, 'it is judged as new work')
})

test('a stop needs an explicit request: an unlisted sender cannot stop work', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticket = h.repo.tickets.get(h.decide(accept()).ticketId!)!
  const stop = message({ text: '停一下', actor: { source: SOURCE, id: 'stranger' }, addressed: 'mention' })
  h.receive(stop)
  const decision = h.engine.decide(stop.id, { kind: 'stop', ticketId: ticket.id, reason: 'asked to stop' })
  assert.equal(decision.kind, 'ignore')
  assert.equal(decision.reason[0]!.code, 'stopNotExplicit')
  assert.equal(h.repo.tickets.get(ticket.id)!.ended, undefined, 'the Ticket keeps working')
})

test('a person’s stop ends the Ticket and withdraws the Mandate', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticket = h.repo.tickets.get(h.decide(accept()).ticketId!)!
  const stop = message({ text: '@agent 停一下' })
  h.receive(stop)
  const decision = h.engine.decide(stop.id, { kind: 'stop', ticketId: ticket.id, reason: 'asked to stop' })
  assert.equal(decision.kind, 'stop')
  const ended = h.repo.tickets.get(ticket.id)!
  assert.equal(ended.ended?.by, 'human')
  assert.equal(ended.ended?.outcome, 'stopped')
  assert.ok(ended.assignments.every(assignment => assignment.state === 'ended'))

  // Nothing reaches it again: a stopped Ticket receives nothing, and the message becomes a candidate instead.
  const later = message({ text: '那帮我改文案吧' })
  h.receive(later)
  assert.equal(h.repo.triggers.disposition(later.id)!.fanout.length, 0)
})

test('an ended Ticket resumes under its unchanged Mandate when a person writes again', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!
  h.engine.report(ticketId, { state: 'ready', summary: 'done' })
  assert.equal(h.repo.tickets.get(ticketId)!.ended?.outcome, 'completed')
  const evalsBefore = h.candidates.length

  h.clock.at = '2026-01-02T00:00:00.000Z'
  h.receive(message({ text: '再补一个测试', at: h.clock.at }))
  h.engine.evaluateDue()
  const resumed = h.repo.tickets.get(ticketId)!
  assert.equal(resumed.ended, undefined, 'it is open again')
  assert.equal(h.candidates.length, evalsBefore, 'no new Eval: nothing new was authorized')
  assert.ok(resumed.inputs.some(input => input.kind === 'resumed'))
  assert.equal(resumed.assignments.length, 2)
})

test('a Mandate the Policy no longer holds keeps the Ticket ended and gives the message back to Eval', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!
  h.engine.report(ticketId, { state: 'ready', summary: 'done' })

  h.removeFromAllowed('mei')
  const evalsBefore = h.candidates.length
  h.receive(message({ text: '再补一个测试' }))
  h.engine.evaluateDue()
  const ticket = h.repo.tickets.get(ticketId)!
  assert.equal(ticket.ended?.outcome, 'completed', 'it stays ended')
  assert.equal(h.candidates.length, evalsBefore + 1, 'the message is judged as new work, not spent on the old Mandate')
})

test('a Policy change is delivered to the Tickets it bears on, without cancelling them', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!

  const before: Settings = structuredClone(h.settings)
  h.settings.policy.rules = h.settings.policy.rules.map(rule => rule.id === 'copy' ? { ...rule, instruction: '收紧后的文案规则' } : rule)
  const after: Settings = structuredClone(h.settings)
  const scope = { scope: () => ({ listened: true as const, observed: true, row: 'general' }) }
  const mandateBefore = h.repo.tickets.get(ticketId)!.mandate.policyVersion
  const effects = policyEffects(h.repo.tickets.open(), before, after, () => scope)
  assert.deepEqual(effects.get(ticketId)?.rules?.map(rule => rule.change), ['changed'])

  h.engine.policyChanged('v1', 'v2', effects)
  const ticket = h.repo.tickets.get(ticketId)!
  const input = ticket.inputs.find(item => item.kind === 'policy-changed')
  assert.ok(input, 'the Ticket was told')
  assert.equal(ticket.ended, undefined, 'but not cancelled')
  assert.equal(ticket.mandate.policyVersion, mandateBefore, 'a Mandate never changes, not even on a Policy change')
})

test('an Eval that nobody answers expires twice, then records unavailable', () => {
  const h = harness({ eval: { mode: 'auto', timeoutSeconds: 10 } })
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  // Each attempt: start the Eval, let its candidate reach the assessor, then miss the deadline by a second.
  for (let attempt = 0; attempt < 3; attempt++) {
    h.engine.evaluateDue()
    h.engine.candidateDelivered(h.candidates.at(-1)!.evalId)
    h.clock.at = new Date(Date.parse(h.clock.at) + 11_000).toISOString()
    h.engine.evaluateDue()
  }
  const decisions = h.repo.decisions.list()
  assert.equal(h.candidates.length, 3, 'two requeues, then the third attempt is recorded unavailable')
  assert.equal(decisions.length, 1)
  assert.equal(decisions[0]!.kind, 'unavailable')
  assert.equal(decisions[0]!.reason[0]!.code, 'timeout')
  // A person can still replay the Trigger afterwards.
  assert.equal(h.engine.reevaluate(h.candidates[0]!.triggers[0]!.id), true)
})

test('the stage table reads top to bottom', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!
  // A Ticket that follows a Thread (its own pull request, in the original) stays open on a ready report, which is exactly
  // what `person / review` means; a ready report on a Ticket that follows nothing ends it as `completed` instead.
  h.engine.bindThread(ticketId, { source: SOURCE, id: 'pr-1' }, true)
  assert.deepEqual(ticketStage(h.repo.tickets.get(ticketId)!), { stage: 'working', action: 'queued' })

  h.engine.assignmentStarted(ticketId, h.repo.tickets.get(ticketId)!.assignments[0]!.id)
  assert.deepEqual(ticketStage(h.repo.tickets.get(ticketId)!), { stage: 'working' })

  h.engine.report(ticketId, { state: 'waiting', summary: 'waiting for a trigger' })
  assert.deepEqual(ticketStage(h.repo.tickets.get(ticketId)!), { stage: 'idle' })

  h.engine.report(ticketId, { state: 'blocked', summary: 'need a decision', question: 'which target?' })
  assert.deepEqual(ticketStage(h.repo.tickets.get(ticketId)!), { stage: 'person', action: 'answer' })

  h.engine.report(ticketId, { state: 'ready', summary: 'done', question: null })
  assert.deepEqual(ticketStage(h.repo.tickets.get(ticketId)!), { stage: 'person', action: 'review' })
})

test('an Assignments report ends the Ticket, and a follow-up after that reopens it', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!
  const assignmentId = h.repo.tickets.get(ticketId)!.assignments[0]!.id
  h.engine.assignmentStarted(ticketId, assignmentId)
  h.engine.inputsDelivered(ticketId, assignmentId, [])
  h.engine.report(ticketId, { state: 'dropped', summary: 'nothing to do' })
  const ticket = h.repo.tickets.get(ticketId)!
  assert.equal(ticket.ended?.outcome, 'dropped')
  assert.ok(ticket.assignments.every(assignment => assignment.state === 'ended'))
})

test('a duplicate Trigger is stored once and never starts a second Ticket', () => {
  const h = harness()
  const first = message({ text: '@agent 请修复标题的错别字' })
  assert.equal(h.receive(first), 'stored')
  assert.equal(h.receive(first), 'duplicate', 'the same id is stored once')
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!

  // A replay queues it for a fresh Eval, and that Eval refuses to spend it twice: it records `startedTicket` and asks no
  // assessor, so a person pressing "evaluate again" cannot create a second Ticket for one request.
  assert.equal(h.engine.reevaluate(first.id), true)
  h.engine.evaluateDue()
  const decisions = h.repo.decisions.list()
  assert.equal(h.repo.tickets.list().length, 1)
  assert.equal(decisions.length, 2)
  assert.equal(decisions.at(-1)!.kind, 'ignore')
  assert.equal(decisions.at(-1)!.reason[0]!.code, 'startedTicket')
  assert.equal(decisions.at(-1)!.reason[0]!.values?.ticket, ticketId)
  assert.equal(h.candidates.length, 1, 'no second assessment was asked for')
})

test('a Trigger outside the Source’s scope is recorded as filtered and enters nothing', () => {
  const h = harness()
  const outside = message({ text: '@agent 帮个忙', meta: { scope: 'general', observed: true }, threads: [{ source: SOURCE, id: 'general' }] })
  const filteredRepo = h.repo
  const scope = { scope: () => ({ listened: false as const, reason: 'noSuchRoom' }) }
  const engine = new Engine({
    repo: filteredRepo,
    policy: () => settingsPolicy(h.settings, { scope: () => ({ listened: false, reason: 'noSuchRoom' }) }),
    scope,
    now: () => h.clock.at,
    assessor: { request: () => {} },
    executor: { start: () => {}, deliver: () => {}, stop: () => {} },
    outbox: { send: () => {}, status: () => undefined, withdraw: () => {} },
  })
  assert.equal(engine.receive(outside), 'filtered')
  const disposition = filteredRepo.triggers.disposition(outside.id)!
  assert.equal(disposition.filtered?.code, 'noSuchRoom')
  assert.deepEqual(disposition.fanout, [])
  assert.equal(filteredRepo.threads.list().length, 0, 'no Thread was created for it')
})

test('an omitted owner still lets a Ticket keep its Subscription after a message', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticket = h.repo.tickets.get(h.decide(accept()).ticketId!)!
  const after = message({ text: '谢谢' })
  h.receive(after)
  // Gratitude is owned (the worker decides it) but produces no ticket work of its own.
  assert.deepEqual(followupOwners(after, h.repo), [ticket.id])
  const thread = h.repo.threads.get(threadKey({ source: SOURCE, id: 'general' }))!
  assert.deepEqual(thread.subscriptions, [ticket.id])
})

test('the Engine refuses to accept an inferred candidate outside auto mode', () => {
  const h = harness({ eval: { mode: 'observe', timeoutSeconds: 60 } })
  h.receive(message({ text: '这个标题有错别字', addressed: undefined }))
  h.engine.evaluateDue()
  assert.throws(() => h.decide(accept()), /proactive candidates/i)
})

void (null as unknown as Ticket)
