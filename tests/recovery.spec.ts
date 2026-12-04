/**
 * Crash recovery for the two pieces of orchestration state that used to live only in memory: routing a stop and the
 * assessor's candidate for an Eval that was already running.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { heuristicJudge, type Judge } from '../src/app/assessor.ts'
import { Runtime } from '../src/app/runtime.ts'
import { accept, message } from './support.ts'

const until = async (predicate: () => boolean, label: string, timeoutMs = 8_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await delay(25)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

test('a stop waiting for routing survives a restart', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-recovery-route-'))
  const first = new Runtime({ stateDir, judge: heuristicJudge })
  let ticketId = ''
  try {
    const request = message({ text: '@agent 请修复标题的错别字' })
    first.engine.receive(request)
    const decision = first.engine.decide(request.id, accept())
    ticketId = decision.ticketId!
    const stop = message({ text: '停一下' })
    first.engine.receive(stop)
    assert.equal(first.store.tickets.get(ticketId)?.ended, undefined, 'the stop is still waiting for a pass')
  } finally {
    await first.stop()
  }

  const second = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await second.start()
    await until(() => second.store.tickets.get(ticketId)?.ended?.outcome === 'stopped', 'the stop to be routed after restart')
    assert.equal(second.store.tickets.get(ticketId)?.ended?.by, 'human')
  } finally {
    await second.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test('an Eval waiting for assessment restores its candidate after a restart', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-recovery-assess-'))
  const first = new Runtime({ stateDir, judge: heuristicJudge })
  let evalId = ''
  try {
    const trigger = message({ text: '@agent 请修复标题的错别字' })
    first.engine.receive(trigger)
    first.engine.evaluateDue()
    const evaluation = first.store.threads.list().find(thread => thread.evaluating)?.evaluating
    assert.ok(evaluation, 'the Eval was started before the crash')
    evalId = evaluation.id
    // Simulate an assessment row written by an older build: it has no trigger id in its payload, so only a startup
    // restore can put the candidate back.
    first.store.db.prepare("UPDATE effect SET payload = ? WHERE kind = 'assessment' AND key = ?")
      .run(JSON.stringify({ evalId }), evalId)
  } finally {
    await first.stop()
  }

  let calls = 0
  const recording: Judge = {
    name: 'heuristic',
    async judge(candidate, settings) {
      calls++
      return heuristicJudge.judge(candidate, settings)
    },
  }
  const second = new Runtime({ stateDir, judge: recording })
  try {
    await second.start()
    await until(() => calls > 0, 'the restored candidate to be judged')
    assert.ok(second.store.decisions.list().some(decision => decision.evalId === evalId), 'the Eval reached a Decision')
  } finally {
    await second.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
})
