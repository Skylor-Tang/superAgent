/**
 * The whole loop, on a real Runtime with a real SQLite file: a person writes in a room, the gate admits it, the assessor
 * judges it, a Ticket appears, a worker runs, and the answer is written back into the room it came from.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../src/app/runtime.ts'
import { heuristicJudge } from '../src/app/assessor.ts'
import { ticketStage } from '../src/core/stage.ts'

const until = async (predicate: () => boolean, label: string, timeoutMs = 8_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

const post = async (runtime: Runtime, text: string, room = 'general'): Promise<void> => {
  await runtime.registry.post('forum', { scope: room, actor: 'mei', actorName: 'Mei', human: true, text, addressed: 'mention' })
  runtime.passes.wake()
}

test('an explicit request closes the loop: Decision, Ticket, worker, and a result in the room', async () => {
  await withRuntime(async runtime => {
    // Start in auto mode so an inferred candidate may be accepted, then write as a listed person who addresses the agent.
    runtime.settings.save('eval', { mode: 'auto', timeoutSeconds: 120 }, runtime.settings.revision(), 'panel')
    await post(runtime, '@superagent 请修复标题的错别字')

    await until(() => runtime.store.decisions.list().length > 0, 'a Decision')
    const decision = runtime.store.decisions.list()[0]!
    assert.equal(decision.kind, 'accept')
    assert.equal(decision.strength, 'explicit')
    assert.equal(decision.mandate?.basis.via, 'addressed')

    await until(() => !!runtime.store.tickets.list()[0]?.execution, 'the Ticket directory')
    const ticket = runtime.store.tickets.list()[0]!
    // The result gets a Thread of its own (a review topic), so a `ready` report means "awaiting review", not "done".
    await until(() => (runtime.store.tickets.get(ticket.id)?.follows?.length ?? 0) > 0, 'the review thread')
    const followed = runtime.store.tickets.get(ticket.id)!
    assert.equal(ticketStage(followed).stage, 'person', 'a ready report with a followed Thread awaits a person')
    assert.equal(followed.assignments.at(-1)!.report?.state, 'ready')
    assert.equal(followed.mandate.basis.rules?.includes('copy'), true)
    const thread = followed.follows![0]!.thread
    assert.equal(followed.follows![0]!.own, true)
    assert.match(readFileSync(join(followed.execution!.directory, 'worker.log'), 'utf8'),
      /built-in demo/, 'a demo ticket still has a readable worker artifact')

    // Closing that Thread is the analogue of merging a pull request: the Ticket ends with the close's outcome.
    runtime.registry.close('forum', thread.slice('forum:'.length), 'merged')
    await until(() => runtime.store.tickets.get(ticket.id)!.ended !== undefined, 'the Ticket to end with the Thread')
    assert.equal(runtime.store.tickets.get(ticket.id)!.ended?.outcome, 'merged')

    // The Channel wrote both messages into the room: the acknowledgement from the accept, the result from the worker.
    await until(() => runtime.store.forumMessages('forum', 'general').some(message => message.kind === 'reply'), 'the reply')
    const room = runtime.store.forumMessages('forum', 'general')
    assert.ok(room.some(message => message.kind === 'message' && message.actor === 'mei'))
    assert.ok(room.some(message => message.kind === 'reply' && message.actor === 'superagent'))
    assert.ok(runtime.store.receipts(50).some(receipt => receipt.status === 'sent'))
  })
})

test('an unlisted sender who addresses the agent is admitted by the table, not treated as a member', async () => {
  await withRuntime(async runtime => {
    await runtime.registry.post('forum', { scope: 'general', actor: 'stranger', human: true, text: '@superagent 帮我修个错别字', addressed: 'mention' })
    runtime.passes.wake()
    await until(() => runtime.store.triggersSince('1970-01-01').length > 0, 'the Trigger')
    const trigger = runtime.store.triggersSince('1970-01-01')[0]!
    // Default unlisted-addressed cell is `ignore`: the gate refuses before any assessment is spent.
    assert.equal(trigger.disposition?.filtered, undefined)
    assert.deepEqual(trigger.disposition?.fanout, [])
    await until(() => runtime.store.decisions.list().length > 0, 'the Decision')
    const decision = runtime.store.decisions.list()[0]!
    assert.equal(decision.kind, 'ignore')
    assert.ok(decision.reason.some(reason => reason.code === 'senderNotMember'))
    assert.equal(runtime.store.tickets.list().length, 0)
  })
})

test('a message on a room a Ticket follows reaches its worker and resumes an ended Ticket', async () => {
  await withRuntime(async runtime => {
    runtime.settings.save('eval', { mode: 'auto', timeoutSeconds: 120 }, runtime.settings.revision(), 'panel')
    await post(runtime, '@superagent 请修复标题的错别字')
    await until(() => runtime.store.tickets.list().length === 1, 'the Ticket')
    const ticketId = runtime.store.tickets.list()[0]!.id
    await until(() => (runtime.store.tickets.get(ticketId)!.follows?.length ?? 0) > 0, 'the review thread')
    runtime.registry.close('forum', runtime.store.tickets.get(ticketId)!.follows![0]!.thread.slice('forum:'.length), 'merged')
    await until(() => runtime.store.tickets.get(ticketId)!.ended !== undefined, 'the Ticket to end')

    // A person writes again on a Thread the Ticket subscribes to: it resumes under the same Mandate, with no new Eval.
    const decisionsBefore = runtime.store.decisions.list().length
    await post(runtime, '顺便把页脚的标点也改一下')
    await until(() => runtime.store.tickets.get(ticketId)!.ended === undefined, 'the Ticket to resume')
    const ticket = runtime.store.tickets.get(ticketId)!
    assert.ok(ticket.inputs.some(input => input.kind === 'resumed'), 'it resumed under the same Mandate')
    assert.equal(runtime.store.tickets.list().length, 1, 'the follow-up created no second Ticket')
    assert.equal(runtime.store.decisions.list().length, decisionsBefore, 'and no second accept')
  })
})

test('a paused runtime records Triggers and expires nothing', async () => {
  await withRuntime(async runtime => {
    runtime.settings.pause(true)
    await post(runtime, '@superagent 请修复标题的错别字')
    await until(() => runtime.store.triggersSince('1970-01-01').length > 0, 'the Trigger')
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(runtime.store.decisions.list().length, 0, 'no Eval runs while paused')
    assert.equal(runtime.store.tickets.list().length, 0)
    runtime.settings.pause(false)
    runtime.passes.wake()
    await until(() => runtime.store.decisions.list().length > 0, 'the Decision after resuming')
  })
})
