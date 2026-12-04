/** A host stop aborts running worker processes instead of waiting for a long command to finish. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { heuristicJudge } from '../src/app/assessor.ts'
import { Runtime } from '../src/app/runtime.ts'

const until = async (predicate: () => boolean, label: string, timeoutMs = 8_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

test('stopping the runtime aborts a running worker', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-shutdown-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  let stopped = false
  try {
    await runtime.start()
    const settings = runtime.settings.current()
    runtime.settings.save('executor', {
      ...settings.executor, maxWorkers: 1, workerCommand: 'sleep 5',
    }, runtime.settings.revision(), 'tool')

    await runtime.registry.post('forum', {
      scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@superagent 请修复标题的错别字', addressed: 'mention',
    })
    runtime.passes.wake()
    await until(() => runtime.executor.activeCount() === 1, 'the worker to start')
    await delay(100)

    const started = Date.now()
    await runtime.stop()
    await runtime.stop()
    stopped = true
    assert.ok(Date.now() - started < 2_000, 'stop does not wait for the five-second command')
  } finally {
    if (!stopped) await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
})
