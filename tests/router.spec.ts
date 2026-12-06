/** The central router's monitoring record survives a restart and stays bounded. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RouterLog } from '../src/app/router-monitor.ts'

test('router counters and recent records survive reopening', () => {
  const base = mkdtempSync(join(tmpdir(), 'superagent-router-log-'))
  try {
    const first = new RouterLog(base)
    first.append({ at: '2026-01-01T00:00:00.000Z', source: 'github', sourceId: 'github', projectId: 'p-1', projectName: 'One', identifier: 'owner/one', result: 'stored' })
    first.append({ at: '2026-01-01T00:00:01.000Z', source: 'github', result: 'error', error: 'No project accepts this github event' })
    const view = first.view()
    assert.equal(view.counters.received, 2)
    assert.equal(view.counters.stored, 1)
    assert.equal(view.counters.errors, 1)
    assert.equal(view.recent[0]?.result, 'error')

    const second = new RouterLog(base)
    const reopened = second.view()
    assert.equal(reopened.counters.received, 2)
    assert.equal(reopened.counters.stored, 1)
    assert.equal(reopened.counters.errors, 1)
    assert.equal(reopened.recent[1]?.projectId, 'p-1')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
