/**
 * The worker agent, driven by a scripted model: no network, a real directory, and the whole loop in between.
 *
 * The point of these tests is the contract the `workerCommand` slot relies on — a real file is changed, the summary is
 * the model's own words, and a tool that would leave the Ticket's directory is refused rather than followed.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { heuristicJudge } from '../src/app/assessor.ts'
import { workerBaseEnv } from '../src/app/executor.ts'
import { Runtime } from '../src/app/runtime.ts'
import { runWorker, type ModelReply, type ToolCall, type WorkerMessage, type WorkerModel } from '../src/worker/agent.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const until = async (predicate: () => boolean, label: string, timeoutMs = 20_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const withRoot = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(join(tmpdir(), 'superagent-worker-'))
  try { await run(root) } finally { rmSync(root, { recursive: true, force: true }) }
}

/** A model that answers from a script, one reply per call, and keeps every message it was shown. */
const scripted = (replies: ModelReply[]): { model: WorkerModel; seen: WorkerMessage[] } => {
  const seen: WorkerMessage[] = []
  let index = 0
  return {
    seen,
    model: async messages => {
      seen.push(...messages.slice(seen.length))
      const next = replies[index++]
      if (!next) throw new Error('the worker asked for more turns than the script had')
      return next
    },
  }
}

const call = (name: string, args: Record<string, unknown>, id = `call-${name}`): ToolCall =>
  ({ id, name, arguments: JSON.stringify(args) })

const done = (content: string): ModelReply => ({ content, toolCalls: [] })

test('the worker environment never carries the panel credentials', () => {
  const env = workerBaseEnv({
    SUPERAGENT_AUTH_USER: 'mei', SUPERAGENT_AUTH_PASSWORD: 'secret', SUPERAGENT_SECRET_KEY: 'key', KEEP_ME: 'yes',
  })
  assert.equal(env.SUPERAGENT_AUTH_USER, undefined)
  assert.equal(env.SUPERAGENT_AUTH_PASSWORD, undefined)
  assert.equal(env.SUPERAGENT_SECRET_KEY, undefined)
  assert.equal(env.KEEP_ME, 'yes', 'unrelated environment values still reach the worker')
})

test('a worker changes the file it was asked about and answers in its own words', async () => {
  await withRoot(async root => {
    writeFileSync(join(root, 'README.md'), '# Title\n\nteh cat sat.\n')
    const { model, seen } = scripted([
      { content: '', toolCalls: [call('read_file', { path: 'README.md' })] },
      { content: '', toolCalls: [call('write_file', { path: 'README.md', text: '# Title\n\nthe cat sat.\n' })] },
      done('已把 README 里的 teh 改成 the，其余未动。'),
    ])

    const result = await runWorker({ input: '把 README 里的错别字 teh 改成 the', root, model })

    assert.equal(result.summary, '已把 README 里的 teh 改成 the，其余未动。', 'the summary is the model’s, not a template')
    assert.equal(result.steps, 3)
    assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), '# Title\n\nthe cat sat.\n', 'the file really changed')
    const toolResults = seen.filter(message => message.role === 'tool').map(message => message.content ?? '')
    assert.ok(toolResults.some(text => text.includes('teh cat sat')), 'the read result was fed back to the model')
    assert.ok(toolResults.some(text => text === 'wrote README.md'), 'the write was confirmed to the model')
  })
})

test('a path outside the working directory is refused, not followed', async () => {
  await withRoot(async root => {
    const outside = join(root, '..', `secret-${process.pid}.txt`)
    writeFileSync(outside, 'a secret the worker must not read')
    try {
      const { model, seen } = scripted([
        { content: '', toolCalls: [call('read_file', { path: `../${outside.split('/').at(-1)}` })] },
        done('无法读取该路径，已放弃。'),
      ])
      await runWorker({ input: '读一下外面的文件', root, model })

      const answered = seen.filter(message => message.role === 'tool').map(message => message.content ?? '').join('\n')
      assert.match(answered, /refused/, 'the refusal went back to the model as a tool result')
      assert.ok(!answered.includes('a secret the worker must not read'), 'the file outside the root was never read')
    } finally {
      rmSync(outside, { force: true })
    }
  })
})

test('a hung shell command is killed at the worker deadline', async () => {
  await withRoot(async root => {
    const { model, seen } = scripted([
      { content: '', toolCalls: [call('shell', { command: 'sleep 5' })] },
      done('命令超时，已停止。'),
    ])
    const result = await runWorker({ input: '跑一个会卡住的命令', root, model, shellTimeoutMs: 50 })
    assert.equal(result.summary, '命令超时，已停止。')
    const answered = seen.filter(message => message.role === 'tool').map(message => message.content ?? '').join('\n')
    assert.match(answered, /timed out after 50ms/, 'the timeout came back to the model as a tool result')
  })
})

test('the task input and the step budget are bounded', async () => {
  await withRoot(async root => {
    let prompt = ''
    const model: WorkerModel = async messages => {
      prompt = messages.find(message => message.role === 'user')?.content ?? ''
      return done('ok')
    }
    await runWorker({ input: 'x'.repeat(100), root, model, maxInputChars: 10 })
    assert.equal(prompt.slice(0, 10), 'x'.repeat(10))
    assert.match(prompt, /100 characters, cut/, 'the model is told the task text was cut')

    await assert.rejects(() => runWorker({ input: 'x', root, model, maxSteps: 0 }), /positive integer/)
  })
})

test('a worker that never stops calling tools fails instead of running forever', async () => {
  await withRoot(async root => {
    writeFileSync(join(root, 'README.md'), 'x\n')
    const spin: ModelReply = { content: '', toolCalls: [call('list_dir', { path: '.' })] }
    const { model } = scripted([spin, spin, spin, spin])

    await assert.rejects(
      () => runWorker({ input: '看看目录', root, model, maxSteps: 3 }),
      /still calling tools after 3 steps/,
    )
  })
})

/** A provider that answers the worker's three calls, so the real agent runs with no network and no key. */
const stubProvider = async (): Promise<{ baseUrl: string; close(): Promise<void> }> => {
  const wire = (message: unknown): string => {
    const response = { choices: [{ message }] }
    return JSON.stringify(response)
  }
  const toolCall = (id: string, name: string, args: Record<string, unknown>): unknown =>
    ({ content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })
  let call = 0
  const server = createServer((request, response) => {
    request.on('data', () => undefined)
    request.on('end', () => {
      call++
      const message = call === 1 ? toolCall('c1', 'read_file', { path: 'README.md' })
        : call === 2 ? toolCall('c2', 'write_file', { path: 'README.md', text: '# Title\n\nthe cat sat.\n' })
          : { content: '已把 README 里的 teh 改成 the，其余未动。' }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(wire(message))
    })
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>(done => { server.close(() => { done() }) }),
  }
}

test('the executor drives the worker agent end to end: the file changes and the report is the model’s', async () => {
  const provider = await stubProvider()
  const root = mkdtempSync(join(tmpdir(), 'superagent-e2e-work-'))
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-e2e-state-'))
  const keep = { ...process.env }
  process.env.SUPERAGENT_LLM_API_KEY = 'stub-key'
  process.env.SUPERAGENT_LLM_BASE_URL = provider.baseUrl
  process.env.SUPERAGENT_LLM_MODEL = 'stub-model'
  process.env.DSH_SUPERAGENT_ROOT = root
  writeFileSync(join(root, 'README.md'), '# Title\n\nteh cat sat.\n')
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    runtime.settings.save('eval', { ...runtime.settings.current().eval, mode: 'auto' }, runtime.settings.revision(), 'tool')
    // `node` with a quoted path works under both `/bin/sh` and Git Bash on Windows; the extensionless wrapper does not.
    runtime.settings.save('executor', {
      maxWorkers: 1, directory: join(root, 'work'), prepare: '', workerCommand: `node "${join(repo, 'bin', 'worker-agent.ts')}"`,
    }, runtime.settings.revision(), 'tool')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true,
      text: '@agent 把 README.md 里的错别字 teh 改成 the', addressed: 'mention',
    })
    runtime.passes.wake()
    await until(() => runtime.store.tickets.list().some(ticket => ticket.assignments.at(-1)?.report?.state === 'ready'),
      'the Ticket to report ready')

    assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), '# Title\n\nthe cat sat.\n', 'the real file was changed')
    const summary = runtime.store.tickets.list().flatMap(ticket => ticket.assignments)
      .map(assignment => assignment.report?.summary ?? '').filter(Boolean).at(-1) ?? ''
    assert.match(summary, /已把 README 里的 teh 改成 the/, 'the report carries the model’s summary')
    assert.ok(!summary.includes('内建 worker'), 'the built-in demo text was not used')
    const ticket = runtime.store.tickets.list().find(item => item.assignments.at(-1)?.report?.state === 'ready')!
    const log = readFileSync(join(ticket.execution!.directory, 'worker.log'), 'utf8')
    assert.match(log, /\[stdout\]/, 'the operator can read what the worker printed')
    assert.match(log, /^exit: 0$/m, 'the exit code is recorded beside the output')
  } finally {
    await runtime.stop()
    process.env = keep
    rmSync(root, { recursive: true, force: true })
    rmSync(stateDir, { recursive: true, force: true })
    await provider.close()
  }
})
