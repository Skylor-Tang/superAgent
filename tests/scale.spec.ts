/** The hot reads use the trigger_thread index and read dispositions in one query; overview counts come from SQL. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Decision } from '../src/core/model.ts'
import { Store } from '../src/app/store.ts'
import { message } from './support.ts'

test('thread reads and disposition joins use the indexed path, and decision counts come from SQL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-scale-'))
  const store = new Store(join(dir, 'state.sqlite'))
  try {
    const first = message({ text: 'first', at: '2026-01-01T00:00:01.000Z' })
    const second = message({ text: 'second', at: '2026-01-01T00:00:02.000Z' })
    store.triggers.save(first)
    store.triggers.save(second)
    const disposition = { fanout: ['ticket-1'], at: '2026-01-01T00:00:03.000Z' }
    store.triggers.saveDisposition(second.id, disposition)

    assert.deepEqual(store.triggerThread('forum:general', 1).map(trigger => trigger.id), [second.id])
    const next = store.triggerThread('forum:general', 1, `${second.at}|${second.id}`)
    assert.deepEqual(next.map(trigger => trigger.id), [first.id])

    const since = store.triggersSince('1970-01-01T00:00:00.000Z')
    assert.equal(since.length, 2)
    assert.deepEqual(since.find(item => item.trigger.id === second.id)?.disposition, disposition)
    assert.equal(since.find(item => item.trigger.id === first.id)?.disposition, undefined)
    assert.deepEqual(store.searchTriggers('second').map(trigger => trigger.id), [second.id])

    const decision: Decision = {
      id: 'decision-1', evalId: 'eval-1', threadKey: 'forum:general', triggerIds: [first.id],
      policyVersion: 'v1', at: '2026-01-01T00:00:04.000Z', kind: 'accept', reason: [], strength: 'explicit',
    }
    store.decisions.save(decision)
    assert.deepEqual(store.decisionFlow('1970-01-01T00:00:00.000Z'), {
      judged: 1, accepted: 1, ignored: 0, stopped: 0, unavailable: 0,
    })
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a conversation page continues before its oldest message', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-conversation-'))
  const store = new Store(join(dir, 'state.sqlite'))
  try {
    const rows: { id: string; at: string }[] = [
      { id: 'm1', at: '2026-01-01T00:00:01.000Z' },
      { id: 'm2', at: '2026-01-01T00:00:02.000Z' },
      { id: 'm3', at: '2026-01-01T00:00:03.000Z' },
    ]
    for (const { id, at } of rows) {
      store.forumAppend({ id, source: 'forum', room: 'general', at, actor: 'mei', human: true, text: id, kind: 'message' })
    }
    const latest = store.forumMessages('forum', 'general', undefined, 2)
    assert.deepEqual(latest.map(row => row.id), ['m2', 'm3'], 'the page is oldest-first and keeps the newest end')
    const older = store.forumMessages('forum', 'general', undefined, 2, `${latest[0]!.at}|${latest[0]!.id}`)
    assert.deepEqual(older.map(row => row.id), ['m1'])
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('recent domain events survive reopening the store', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-events-'))
  const file = join(dir, 'state.sqlite')
  try {
    const first = new Store(file)
    first.events.append({ type: 'ticket.created', at: '2026-01-01T00:00:01.000Z', data: { ticketId: 'ticket-1' } })
    first.events.append({ type: 'ticket.ended', at: '2026-01-01T00:00:02.000Z', data: { ticketId: 'ticket-1' } })
    first.close()

    const second = new Store(file)
    try {
      const events = second.events.recent(10)
      assert.deepEqual(events.map(event => event.type), ['ticket.ended', 'ticket.created'], 'newest first, across a reopen')
      assert.deepEqual(events[1]?.data, { ticketId: 'ticket-1' })
    } finally { second.close() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
