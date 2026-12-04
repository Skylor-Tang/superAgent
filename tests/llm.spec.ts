/**
 * The AI endpoints as a setting: what the panel may see, what wins over the environment, and that the two consumers — the
 * judge and the worker — really use the endpoint the panel saved.
 *
 * The redaction tests are the point of the file. A key that reaches the browser or the settings history is a leak, and the
 * only way to know it does not is to serialise the real payload and look.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../src/app/runtime.ts'
import { createViews } from '../src/app/views.ts'
import { validateBlock } from '../src/app/policy.ts'
import { resolveEndpoint, workerEnv, type LlmEndpoint } from '../src/app/llm.ts'
import { probeEndpoint } from '../src/app/probe.ts'

const KEY = 'sk-panel-secret-abcdefgh'

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-llm-'))
  const runtime = new Runtime({ stateDir })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

const until = async (predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

/**
 * A provider that answers one assessment, so a request arriving is the proof the panel's endpoint was used. It judges every
 * rule it was sent as unmatched, because the domain refuses an answer that skips one.
 */
const stubProvider = async (): Promise<{ base: string; calls: number; close(): Promise<void> }> => {
  const state = { calls: 0 }
  const server = createServer((request: IncomingMessage, response) => {
    let raw = ''
    request.on('data', chunk => { raw += String(chunk) })
    request.on('end', () => {
      state.calls++
      const sent = JSON.parse(raw || '{}') as { messages?: { role: string; content: string }[] }
      let payload: { enabled_rules?: { rule_id: string }[] } = {}
      try { payload = JSON.parse(sent.messages?.find(message => message.role === 'user')?.content ?? '{}') } catch { /* probe */ }
      const assessment = {
        decision: 'ignore',
        rule_assessments: (payload.enabled_rules ?? []).map(rule => ({ rule_id: rule.rule_id, matched: false, reason: '看板接口作答' })),
        direction: { implementation_requested: false, target_basis: 'undetermined', requires_design_decision: false, evidence: '' },
        title: '', scope: '', reason: '看板接口答：这不是实现请求', intent_evidence: '',
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(assessment) } }] }))
    })
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    base: `http://127.0.0.1:${port}/v1`,
    get calls() { return state.calls },
    close: () => new Promise<void>(done => { server.close(() => { done() }) }),
  }
}

const endpoint = (overrides: Partial<LlmEndpoint> = {}): LlmEndpoint => ({ baseUrl: '', model: '', apiKey: '', ...overrides })

test('an llm block is validated: an http(s) base, a model, and a key that may be cleared', () => {
  assert.equal(validateBlock('llm', { judge: endpoint({ baseUrl: '', model: '', apiKey: '' }), worker: endpoint() }).ok, true)
  assert.equal(validateBlock('llm', { judge: endpoint({ baseUrl: 'ftp://x', model: 'm', apiKey: 'k' }), worker: endpoint() }).ok, false)
  assert.equal(validateBlock('llm', { judge: { baseUrl: '', model: 42, apiKey: '' }, worker: endpoint() }).ok, false)
  assert.equal(validateBlock('llm', { judge: endpoint({ model: 'm' }), worker: endpoint() }).ok, true,
    'a model without a key is an unfinished form, not an error: the environment answers instead')
  assert.equal(validateBlock('llm', { judge: { baseUrl: '', model: 'm', apiKey: null }, worker: endpoint() }).ok, true,
    'null is how the panel removes a key')
})

test('a setting that names a key and a model wins over the environment, and the source is reported', () => {
  const env = { baseUrl: 'https://env.example/v1', apiKey: 'env-key', model: 'env-model' }
  const panel = resolveEndpoint(endpoint({ baseUrl: 'https://panel.example/v1', model: 'panel-model', apiKey: 'panel-key' }), env)
  assert.deepEqual(panel, {
    from: 'panel',
    config: { baseUrl: 'https://panel.example/v1', model: 'panel-model', apiKey: 'panel-key' },
  })

  // A key without a model is an unfinished form, not an instruction: the environment keeps answering.
  assert.deepEqual(resolveEndpoint(endpoint({ apiKey: 'panel-key' }), env), { from: 'env', config: env })
  // Nothing anywhere: the caller falls back to what it has (the built-in heuristic).
  assert.equal(resolveEndpoint(endpoint(), undefined), undefined)
  // A panel base URL is optional: the provider default stands in for it.
  assert.equal(resolveEndpoint(endpoint({ model: 'm', apiKey: 'k' }), undefined)?.config.baseUrl, 'https://api.openai.com/v1')
})

test('only the fields a worker needs are turned into its environment', () => {
  assert.deepEqual(workerEnv(endpoint()), {}, 'an empty endpoint changes nothing')
  assert.deepEqual(workerEnv(endpoint({ model: 'm', apiKey: 'k', baseUrl: 'https://x/v1/' })), {
    SUPERAGENT_LLM_API_KEY: 'k', SUPERAGENT_LLM_MODEL: 'm', SUPERAGENT_LLM_BASE_URL: 'https://x/v1',
  })
})

test('the key never leaves the server: not to the panel, not into the settings history', async () => {
  await withRuntime(async runtime => {
    runtime.settings.save('llm', {
      judge: endpoint({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: KEY }),
      worker: endpoint({ baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-reasoner', apiKey: KEY }),
    }, runtime.settings.revision(), 'panel')

    const views = createViews(runtime)
    const settingsPayload = JSON.stringify(views.settings())
    const historyPayload = JSON.stringify(views.history())
    assert.equal(settingsPayload.includes(KEY), false, 'the panel payload must not carry the key')
    assert.equal(historyPayload.includes(KEY), false, 'the history must not carry the key')

    // What it may carry: the fact that a key exists, and the model that will be called.
    assert.equal(views.settings().settings.llm.judge.hasKey, true)
    assert.equal(views.settings().settings.llm.judge.model, 'deepseek-chat')
    assert.equal(views.settings().settings.llm.judge.keyHint, KEY.slice(-4).padStart(5, '…'))
    assert.equal(runtime.settings.current().llm.judge.apiKey, KEY, 'the server still knows the key')
    assert.equal(runtime.judgeLabel().name, 'llm')
  })
})

test('a save that omits the key keeps it, and null removes it', async () => {
  await withRuntime(async runtime => {
    const save = (value: unknown) => runtime.settings.save('llm', value, runtime.settings.revision(), 'panel')
    save({ judge: endpoint({ model: 'm1', apiKey: KEY }), worker: endpoint() })
    assert.equal(runtime.settings.current().llm.judge.apiKey, KEY)

    // The panel cannot send the key back, so an empty one means "unchanged".
    save({ judge: endpoint({ model: 'm2', apiKey: '' }), worker: endpoint() })
    assert.equal(runtime.settings.current().llm.judge.apiKey, KEY, 'the key survived the edit')
    assert.equal(runtime.settings.current().llm.judge.model, 'm2', 'the rest of the edit landed')

    save({ judge: { baseUrl: '', model: 'm2', apiKey: null }, worker: endpoint() })
    assert.equal(runtime.settings.current().llm.judge.apiKey, '', 'null cleared it')
    assert.equal(runtime.judgeLabel().name, 'heuristic', 'with no key the judge falls back')
  })
})

test('the judge the panel configured is the judge that runs', async () => {
  const provider = await stubProvider()
  try {
    await withRuntime(async runtime => {
      runtime.settings.save('eval', { ...runtime.settings.current().eval, mode: 'auto' }, runtime.settings.revision(), 'panel')
      runtime.settings.save('llm', {
        judge: endpoint({ baseUrl: provider.base, model: 'panel-model', apiKey: 'k' }), worker: endpoint(),
      }, runtime.settings.revision(), 'panel')
      assert.equal(runtime.judgeLabel().name, 'llm')
      assert.match(runtime.judgeLabel().detail, /panel-model/)

      await runtime.registry.post('forum', {
        scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@agent 请修复标题的错别字', addressed: 'mention',
      })
      runtime.passes.wake()

      await until(() => provider.calls > 0, 'the judgement to reach the panel endpoint')
      // The decision is committed just after the answer is parsed, so wait for the record rather than the request.
      await until(() => runtime.store.decisions.list().length > 0, 'the decision to be recorded')
      assert.ok(runtime.store.decisions.list().some(decision => decision.kind === 'ignore'),
        'the answer came back through the panel endpoint')
    })
  } finally {
    await provider.close()
  }
})

test('a saved endpoint can be probed without touching the judge', async () => {
  const provider = await stubProvider()
  try {
    const result = await probeEndpoint({ baseUrl: provider.base, apiKey: KEY, model: 'stub-model' })
    assert.equal(typeof result.latencyMs, 'number')
    assert.equal(provider.calls, 1)
  } finally {
    await provider.close()
  }
})

test('the worker endpoint reaches the spawned worker as environment', async () => {
  await withRuntime(async runtime => {
    runtime.settings.save('eval', { ...runtime.settings.current().eval, mode: 'auto' }, runtime.settings.revision(), 'panel')
    runtime.settings.save('executor', {
      ...runtime.settings.current().executor, maxWorkers: 1,
      workerCommand: 'echo "model=$SUPERAGENT_LLM_MODEL url=$SUPERAGENT_LLM_BASE_URL key=$SUPERAGENT_LLM_API_KEY"',
    }, runtime.settings.revision(), 'panel')
    runtime.settings.save('llm', {
      judge: endpoint(),
      worker: endpoint({ baseUrl: 'https://worker.example/v1', model: 'worker-model', apiKey: 'worker-key' }),
    }, runtime.settings.revision(), 'panel')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@agent 请修复标题的错别字', addressed: 'mention',
    })
    runtime.passes.wake()

    await until(() => runtime.store.tickets.list().some(ticket => ticket.assignments.at(-1)?.report?.state === 'ready'),
      'the worker to report')
    const summary = runtime.store.tickets.list().flatMap(ticket => ticket.assignments)
      .map(assignment => assignment.report?.summary ?? '').join('\n')
    assert.match(summary, /model=worker-model/, 'the model named in the panel reached the child process')
    assert.match(summary, /url=https:\/\/worker\.example\/v1/)
    assert.match(summary, /key=worker-key/)
  })
})
