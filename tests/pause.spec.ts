/**
 * Pause semantics: while processing is paused, no durable effect starts, a live Ticket's follow-up waits, and an ended
 * Ticket's waiting message is resumed by the first pass after the pause.
 *
 * The last two tests are end-to-end on a real Runtime; the first one pins the queue gate itself, so a future effect kind
 * cannot quietly bypass the pause.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/app/health.ts'
import { heuristicJudge } from '../src/app/assessor.ts'
import { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'
import { accept, harness, message } from './support.ts'

const until = async (predicate: () => boolean, label: string, timeoutMs = 8_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-pause-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

const lines = (file: string): string[] => existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []

test('a paused effect queue starts nothing until it resumes', async () => {
  const store = new Store(':memory:')
  const health = new HealthBoard()
  let paused = true
  let runs = 0
  const effects = new Effects(store, health, () => paused)
  try {
    effects.register('probe', { concurrency: 1, backoffMs: 1, maxMs: 1, handler: async () => { runs++ } })
    effects.enqueue('probe', 'one', {})
    await effects.drain()
    assert.equal(runs, 0, 'a paused queue starts no handler')

    paused = false
    await effects.drain()
    await until(() => runs === 1, 'the handler to run after the pause')
    assert.equal(effects.pending(), 0)
  } finally {
    await effects.stop()
    store.close()
  }
})

test('a paused runtime holds a live ticket follow-up until it resumes', async () => {
  await withRuntime(async runtime => {
    const settings = runtime.settings.current()
    runtime.settings.save('executor', {
      ...settings.executor, maxWorkers: 1, workerCommand: 'echo turn >> runs.log; sleep 0.2; echo done',
    }, runtime.settings.revision(), 'tool')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@superagent 请修复标题的错别字', addressed: 'mention',
    })
    runtime.passes.wake()

    await until(() => !!runtime.store.tickets.list()[0]?.execution, 'the Ticket directory')
    const ticket = runtime.store.tickets.list()[0]!
    const log = join(ticket.execution!.directory, 'runs.log')
    await until(() => lines(log).length === 1, 'the first worker turn')

    runtime.settings.pause(true)
    await runtime.registry.post('forum', {
      scope: 'general', actor: 'lin', actorName: 'Lin', human: true, text: '顺便把页脚的年份也改一下',
    })
    runtime.passes.wake()
    await delay(600)
    assert.equal(lines(log).length, 1, 'the paused runtime starts no follow-up turn')

    runtime.settings.pause(false)
    runtime.passes.wake()
    await until(() => lines(log).length === 2, 'the follow-up turn after resuming')
  })
})

test('a paused runtime resumes an ended ticket after the pause', async () => {
  await withRuntime(async runtime => {
    const settings = runtime.settings.current()
    runtime.settings.save('executor', {
      ...settings.executor, maxWorkers: 1, workerCommand: 'echo turn >> runs.log',
    }, runtime.settings.revision(), 'tool')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@superagent 请修复标题的错别字', addressed: 'mention',
    })
    runtime.passes.wake()
    await until(() => !!runtime.store.tickets.list()[0]?.execution, 'the Ticket directory')
    const ticketId = runtime.store.tickets.list()[0]!.id
    const directory = runtime.store.tickets.get(ticketId)!.execution!.directory
    const log = join(directory, 'runs.log')
    await until(() => (runtime.store.tickets.get(ticketId)?.follows?.length ?? 0) > 0, 'the review thread')

    runtime.registry.close('forum', runtime.store.tickets.get(ticketId)!.follows![0]!.thread.slice('forum:'.length), 'merged')
    await until(() => runtime.store.tickets.get(ticketId)?.ended !== undefined, 'the Ticket to end')

    runtime.settings.pause(true)
    await runtime.registry.post('forum', {
      scope: 'general', actor: 'lin', actorName: 'Lin', human: true, text: '再补一个测试',
    })
    runtime.passes.wake()
    await delay(400)
    assert.equal(runtime.store.tickets.get(ticketId)?.ended?.outcome, 'merged', 'the paused pass resumes nothing')

    runtime.settings.pause(false)
    runtime.passes.wake()
    await until(() => lines(log).length === 2, 'the resumed Ticket to run')
    assert.equal(runtime.store.tickets.get(ticketId)!.assignments.length, 2)
  })
})

test('an ended ticket whose person message waited resumes after a pause', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!
  h.engine.report(ticketId, { state: 'ready', summary: 'done' })
  assert.equal(h.repo.tickets.get(ticketId)!.ended?.outcome, 'completed')

  h.settings.paused = true
  h.clock.at = '2026-01-02T00:00:00.000Z'
  h.receive(message({ text: '再补一个测试', at: h.clock.at }))
  h.engine.evaluateDue()
  assert.equal(h.repo.tickets.get(ticketId)!.ended?.outcome, 'completed', 'a paused pass resumes nothing')
  assert.equal(h.repo.tickets.get(ticketId)!.undelivered.length, 1, 'the message waits on the ended Ticket')

  h.settings.paused = false
  h.engine.evaluateDue()
  const resumed = h.repo.tickets.get(ticketId)!
  assert.equal(resumed.ended, undefined, 'the first pass after the pause resumes it')
  assert.ok(resumed.inputs.some(input => input.kind === 'resumed'))
  assert.equal(resumed.assignments.length, 2)
})
