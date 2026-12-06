/**
 * What the assessor does with an unusable answer, and what it does with an unreachable provider — two failures that used to
 * be handled the same way and should not be.
 *
 * A refused answer is a model mistake: it is worth exactly one more question, with the mistake named, and then a person.
 * A provider failure is transient: the Eval's own clock requeues it, so deciding anything here would take that chance away.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { createServer } from 'node:http'
import { Runtime } from '../src/app/runtime.ts'
import { llmJudge, type Judge } from '../src/app/assessor.ts'
import type { Assessment, Settings } from '../src/app/policy.ts'

const until = async (predicate: () => boolean, label: string, timeoutMs = 8_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

/** A judgement that covers exactly `ruleIds`, and otherwise says the message asks for nothing. */
const assessmentOf = (ruleIds: string[]): Assessment => ({
  decision: 'ignore',
  rule_assessments: ruleIds.map(id => ({ rule_id: id, matched: false, reason: '与这条规则无关' })),
  direction: { implementation_requested: false, target_basis: 'undetermined', requires_design_decision: false, evidence: '' },
  title: '', scope: '', reason: '这是一句提问，不是实现请求', intent_evidence: '',
})

interface Script { calls: { note?: string }[]; judge: Judge }

/** A judge that answers from `answer`, and records the note each call carried. */
const scripted = (answer: (call: number, ruleIds: string[]) => Assessment | Error): Script => {
  const calls: { note?: string }[] = []
  return {
    calls,
    judge: {
      name: 'llm', model: 'stub',
      async judge(_candidate, settings: Settings, note) {
        calls.push({ note })
        const ruleIds = settings.policy.rules.filter(rule => rule.enabled).map(rule => rule.id)
        const next = answer(calls.length, ruleIds)
        if (next instanceof Error) throw next
        return next
      },
    },
  }
}

const withRuntime = async (judge: Judge, run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-assessor-'))
  const runtime = new Runtime({ stateDir, judge })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

/** One admissible request, which gives the assessor something to judge. */
const ask = async (runtime: Runtime): Promise<void> => {
  await runtime.registry.post('forum', {
    scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@agent 请修复标题的错别字', addressed: 'mention',
  })
  runtime.passes.wake()
}

test('a model-supplied ticket name cannot leave the work root, and keeps its ticket id', async () => {
  const named = (ruleIds: string[]): Assessment => ({
    decision: 'accept',
    rule_assessments: ruleIds.map((id, index) => ({ rule_id: id, matched: index === 0, reason: '盘点过' })),
    direction: { implementation_requested: true, target_basis: 'specified', requires_design_decision: false, evidence: 'README.md' },
    title: 'Fix the copy', scope: 'README.md', reason: '明确请求', intent_evidence: 'README.md',
    ticket_name: '../../escape',
  })
  const { judge } = scripted((_call, ruleIds) => named(ruleIds))
  await withRuntime(judge, async runtime => {
    await ask(runtime)
    await until(() => !!runtime.store.tickets.list()[0]?.execution, 'the Ticket directory')
    const ticket = runtime.store.tickets.list()[0]!
    const root = resolve(runtime.stateDir, 'work')
    const directory = resolve(ticket.execution!.directory)
    const step = relative(root, directory)
    assert.ok(step && !step.startsWith('..') && !isAbsolute(step), `Ticket directory escaped the work root: ${directory}`)
    assert.ok(ticket.execution!.name.endsWith(ticket.id.slice(0, 6)), 'the directory name still names the Ticket')
  })
})

test('an answer that skips a rule earns one repair question, and the correction is what gets decided', async () => {
  // First answer: the message judged against no rule at all. Second: every rule, as required.
  const { calls, judge } = scripted((call, ruleIds) => call === 1 ? assessmentOf([]) : assessmentOf(ruleIds))
  await withRuntime(judge, async runtime => {
    await ask(runtime)
    await until(() => runtime.store.decisions.list().length > 0, 'a Decision')

    assert.equal(calls.length, 2, 'one answer, one repair')
    const note = calls[1]?.note ?? ''
    assert.ok(note.length > 0, 'the repair says what was wrong')
    const enabledIds = runtime.settings.current().policy.rules.filter(rule => rule.enabled).map(rule => rule.id)
    for (const id of enabledIds) assert.ok(note.includes(id), `the repair names the rule it did not judge: ${id}`)

    const decision = runtime.store.decisions.list()[0]!
    assert.equal(decision.kind, 'ignore', 'the corrected answer was used, not the refusal')
  })
})

test('a judge that keeps skipping rules is recorded for a person once, and is not retried', async () => {
  const { calls, judge } = scripted(() => assessmentOf([]))
  await withRuntime(judge, async runtime => {
    await ask(runtime)
    await until(() => runtime.store.decisions.list().length > 0, 'a Decision')
    const decision = runtime.store.decisions.list()[0]!
    assert.equal(decision.kind, 'unavailable')
    assert.match(JSON.stringify(decision.reason), /Exactly one assessment for every enabled rule/)

    // Give the queue a chance to retry, which it must not do: the Eval is decided, so a retry can only fail.
    await new Promise(resolve => setTimeout(resolve, 700))
    assert.equal(calls.length, 2, 'asked twice, never again')
    assert.equal(runtime.effects.pending(), 0, 'the assessment left the queue instead of cycling through it')
  })
})

test('a provider failure decides nothing, leaving the Eval to its own clock', async () => {
  const { calls, judge } = scripted(() => new Error('502 from the provider'))
  await withRuntime(judge, async runtime => {
    await ask(runtime)
    await until(() => calls.length > 0, 'the judge to be asked')
    // A transient failure must not become a Decision: the Eval's deadline requeues it, twice, then records unavailable.
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(runtime.store.decisions.list().length, 0, 'a provider failure decided nothing')
    assert.ok(runtime.effects.pending() > 0, 'the assessment is still queued, so the failure can be retried')
  })
})

/** A provider that records the request bodies and answers a judgement covering every rule it was told about. */
const recordingProvider = async (): Promise<{ base: string; bodies: Record<string, unknown>[]; close(): Promise<void> }> => {
  const bodies: Record<string, unknown>[] = []
  const server = createServer((request, response) => {
    let raw = ''
    request.on('data', chunk => { raw += String(chunk) })
    request.on('end', () => {
      const body = JSON.parse(raw || '{}') as { messages?: { role: string; content: string }[] }
      bodies.push(body)
      const payload = JSON.parse(body.messages?.find(message => message.role === 'user')?.content ?? '{}') as
        { enabled_rules?: { rule_id: string }[] }
      const assessment = assessmentOf((payload.enabled_rules ?? []).map(rule => rule.rule_id))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(assessment) } }] }))
    })
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    base: `http://127.0.0.1:${port}/v1`,
    bodies,
    close: () => new Promise<void>(done => { server.close(() => { done() }) }),
  }
}

test('the request names the enabled rules in its schema, and the repair question carries the complaint', async () => {
  const provider = await recordingProvider()
  const rules = [
    { id: 'copy', name: 'Copy', enabled: true, instruction: '文案修正' },
    { id: 'visual', name: 'Visual', enabled: true, instruction: '样式修正' },
    { id: 'retired', name: 'Retired', enabled: false, instruction: '不再启用' },
  ]
  const settings = { policy: { rules, sources: {} }, eval: { mode: 'auto', timeoutSeconds: 120 } } as unknown as Settings
  const candidate = {
    evalId: 'e1', strength: 'explicit', thread: { ref: { source: 'forum', id: 'general' }, meta: {} }, tickets: [],
    triggers: [{
      id: 't1', source: 'forum', threads: [{ source: 'forum', id: 'general' }], actor: { source: 'forum', id: 'mei' },
      human: true, at: '2026-01-01T00:00:00.000Z', text: '请修复 README.md 的错别字',
    }],
  }
  const judge = llmJudge({ baseUrl: provider.base, apiKey: 'stub', model: 'stub' })
  try {
    await judge.judge(candidate as never, settings)
    await judge.judge(candidate as never, settings, 'Not judged: visual.')

    const schemaOf = (body: Record<string, unknown>) =>
      ((body.response_format as { json_schema: { schema: { properties: { rule_assessments: Record<string, unknown> } } } })
        .json_schema.schema.properties.rule_assessments)
    const first = schemaOf(provider.bodies[0] ?? {})
    assert.equal(first.minItems, 2, 'exactly one entry per enabled rule')
    assert.equal(first.maxItems, 2)
    assert.deepEqual((first.items as { properties: { rule_id: { enum: string[] } } }).properties.rule_id.enum, ['copy', 'visual'],
      'the schema only accepts the enabled rule ids, never the disabled one')

    const userOf = (body: Record<string, unknown>) =>
      JSON.parse(((body.messages as { role: string; content: string }[]).find(message => message.role === 'user'))?.content ?? '{}') as
        Record<string, unknown>
    assert.equal(userOf(provider.bodies[0] ?? {}).repair, undefined, 'the first question carries no complaint')
    assert.equal(userOf(provider.bodies[1] ?? {}).repair, 'Not judged: visual.', 'the repair question does')
  } finally {
    await provider.close()
  }
})

test('a judgement for an Eval that no longer decides anything is dropped, not retried', async () => {
  let open: () => void = () => {}
  const thinking = new Promise<void>(resolve => { open = resolve })
  let asked = 0
  const judge: Judge = {
    name: 'llm', model: 'stub',
    async judge(_candidate, settings) {
      asked++
      const ruleIds = settings.policy.rules.filter(rule => rule.enabled).map(rule => rule.id)
      await thinking
      return assessmentOf(ruleIds)
    },
  }
  await withRuntime(judge, async runtime => {
    const { triggerId } = await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@agent 请修复标题的错别字', addressed: 'mention',
    })
    runtime.passes.wake()
    await until(() => asked === 1, 'the judge to be asked')

    // While the model is thinking, the Trigger is decided by hand: this Eval is no longer the one that decides it.
    runtime.engine.decide(triggerId, { kind: 'ignore', reason: 'decided by hand' })
    open()
    await new Promise(resolve => setTimeout(resolve, 800))

    assert.equal(asked, 1, 'an answer nobody is waiting for is not asked for twice')
    assert.equal(runtime.store.decisions.list().length, 1, 'the hand-made Decision stands alone')
    assert.equal(runtime.effects.pending(), 0, 'nothing was left to retry')
    assert.deepEqual(runtime.health.all().filter(health => health.id === 'evals' && health.state !== 'ok'), [],
      'a superseded judgement is not reported as a failure')
  })
})
