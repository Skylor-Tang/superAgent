/**
 * The extra worker slot: `maxWorkers` slots hold the work a Trigger starts and one more is reserved for a person's own
 * message, so a full house still lets a person push their request forward while an automated event waits.
 *
 * The rule is asserted twice: as a table on `slotOpen`, and end to end on a real Runtime whose worker holds its slot until
 * the test lets it go, so concurrency never depends on a sleep being long enough.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../src/app/runtime.ts'
import { heuristicJudge } from '../src/app/assessor.ts'
import { slotOpen } from '../src/app/executor.ts'

/** A worker that holds its slot until the test writes `go` into the Ticket's directory. */
const HELD_WORKER = 'while [ ! -f "$DSH_SUPERAGENT_DIR/go" ]; do sleep 0.05; done'

const until = async (predicate: () => boolean, label: string, timeoutMs = 8_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-slots-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

test('the extra slot is open to a person and closed to an automated event', () => {
  // Two slots: a person may run the third turn, an automated event may not.
  assert.equal(slotOpen(2, 2, true), true, 'a person takes the reserved slot')
  assert.equal(slotOpen(2, 2, false), false, 'an automated event waits for a real slot')
  // The extra slot is one, not a second allowance.
  assert.equal(slotOpen(3, 2, true), false, 'a second person waits once the extra slot is taken')
  assert.equal(slotOpen(3, 2, false), false, 'an automated event waits even longer')
  // Below the cap nothing changes.
  assert.equal(slotOpen(0, 2, false), true)
  assert.equal(slotOpen(0, 2, true), true)
  assert.equal(slotOpen(1, 2, false), true)
})

test('a full house lets one more person in, and the next request waits', async () => {
  await withRuntime(async runtime => {
    runtime.settings.save('eval', { ...runtime.settings.current().eval, mode: 'auto' }, runtime.settings.revision(), 'tool')
    runtime.settings.save('executor', { ...runtime.settings.current().executor, maxWorkers: 2, workerCommand: HELD_WORKER },
      runtime.settings.revision(), 'tool')

    for (const room of ['general', 'support', 'design', 'review']) {
      await runtime.registry.post('forum', {
        scope: room, actor: 'mei', actorName: 'Mei', human: true, text: '@agent 请修复标题的错别字', addressed: 'mention',
      })
    }
    runtime.passes.wake()

    // Two slots plus the reserved one: three turns hold the house, and the fourth request waits.
    await until(() => runtime.executor.activeCount() === 3, 'the extra slot to be taken')
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(runtime.executor.activeCount(), 3, 'the extra slot is one, so a fourth turn never starts')

    const started = runtime.store.tickets.list().filter(ticket => ticket.assignments[0]?.state !== undefined
      && ticket.assignments[0].state !== 'pending')
    assert.equal(started.length, 3, 'three Tickets hold a turn each')

    // Let the held turns end; nothing is left holding a slot.
    for (const ticket of runtime.store.tickets.list()) {
      const directory = ticket.execution?.directory
      if (directory && existsSync(directory)) writeFileSync(join(directory, 'go'), '')
    }
    await until(() => runtime.executor.activeCount() === 0, 'the held turns to end')
  })
})
