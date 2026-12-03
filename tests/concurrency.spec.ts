/**
 * Executor concurrency: one Ticket runs one worker turn at a time, and an effect row replaced while its handler runs is
 * left for the next pass instead of being deleted by the old handler.
 *
 * The Runtime test holds the first turn on a file gate, sends a follow-up, and asserts no second `start` appears before
 * the first `end`. The Store test pins the generation rule the delivery queue relies on.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/app/health.ts'
import { heuristicJudge } from '../src/app/assessor.ts'
import { Runtime } from '../src/app/runtime.ts'
import { Store } from '../src/app/store.ts'

const until = async (predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-concurrency-'))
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

test('an effect row replaced while a handler runs is not deleted by the old handler', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-effects-'))
  const store = new Store(join(dir, 'state.sqlite'))
  try {
    const due = new Date().toISOString()
    store.effectPut('delivery', 'ticket-1', { n: 1 }, due)
    const first = store.effectDue()[0]!
    store.effectPut('delivery', 'ticket-1', { n: 2 }, due)

    store.effectDone('delivery', 'ticket-1', first.generation)
    const remaining = store.effectDue()
    assert.equal(remaining.length, 1, 'the replacement survives the old handler')
    assert.equal(remaining[0]!.generation, first.generation + 1)

    store.effectDone('delivery', 'ticket-1', remaining[0]!.generation)
    assert.equal(store.effectDue().length, 0, 'the replacement is removed by its own generation')
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a row already running is not started again by the next pass', async () => {
  const store = new Store(':memory:')
  const health = new HealthBoard()
  const effects = new Effects(store, health)
  const gate = new EventEmitter()
  let runs = 0
  try {
    effects.register('probe', {
      concurrency: 4, backoffMs: 1, maxMs: 1,
      handler: async () => { runs++; await once(gate, 'go') },
    })
    effects.enqueue('probe', 'one', {})
    await effects.drain()
    await effects.drain()
    assert.equal(runs, 1, 'the same row does not start twice while its handler runs')

    gate.emit('go')
    await until(() => effects.pending() === 0, 'the row to finish')
    assert.equal(effects.pending(), 0)
  } finally {
    await effects.stop()
    store.close()
  }
})

test('a follow-up while a turn runs waits for that turn instead of starting a second worker', async () => {
  await withRuntime(async runtime => {
    const settings = runtime.settings.current()
    runtime.settings.save('executor', {
      ...settings.executor,
      maxWorkers: 1,
      workerCommand: 'echo start >> runs.log; while [ ! -f go ]; do sleep 0.05; done; echo end >> runs.log; echo done',
    }, runtime.settings.revision(), 'tool')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@superagent 请修复标题的错别字', addressed: 'mention',
    })
    runtime.passes.wake()

    await until(() => !!runtime.store.tickets.list()[0]?.execution, 'the Ticket directory')
    const ticket = runtime.store.tickets.list()[0]!
    const directory = ticket.execution!.directory
    const log = join(directory, 'runs.log')
    await until(() => lines(log).length === 1, 'the first worker to start')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'lin', actorName: 'Lin', human: true, text: '顺便把页脚的年份也改一下',
    })
    runtime.passes.wake()
    await delay(600)
    assert.equal(lines(log).length, 1, 'the follow-up did not start a second worker while the first turn ran')

    writeFileSync(join(directory, 'go'), '')
    await until(() => lines(log).length === 4, 'both turns to finish')
    assert.deepEqual(lines(log), ['start', 'end', 'start', 'end'], 'the second turn starts only after the first ends')
  })
})
