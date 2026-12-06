/**
 * The outbox queue: messages of one Ticket to one conversation go out in the order they were queued, and a queue whose
 * head cannot go out does not stay silent for ever.
 *
 * The second test is the bug this file exists for. Waiting "behind another pending message" used to mean *any* other, so
 * two queued replies each saw the other and deferred for ever — and because a deferral is not a failure, nothing looked
 * wrong: `attempts` stayed at 0 and the conversation simply went quiet.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/app/store.ts'
import { Effects } from '../src/app/effects.ts'
import { HealthBoard } from '../src/app/health.ts'
import { Outbox } from '../src/app/outbox.ts'
import type { SourceRegistry } from '../src/app/registry.ts'
import type { OutboundMessage } from '../src/core/ports.ts'

const TICKET = 'ticket-1'
const CHANNEL = { source: 'forum', thread: 'general', address: { room: 'general' } }
const key = `${CHANNEL.source}:${CHANNEL.thread}:${JSON.stringify(CHANNEL.address)}`

const message = (id: string): OutboundMessage => ({ id, kind: 'reply', ticketId: TICKET, text: id, channel: CHANNEL })

interface Box { outbox: Outbox; store: Store; effects: Effects }

/** A Store, an Effects queue and an Outbox over a stub Source that answers per message id. */
const harness = async (
  answerOf: (id: string) => 'sent' | 'gone' | 'waiting' | Error,
  run: (box: Box) => Promise<void>,
): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-outbox-'))
  const store = new Store(join(dir, 'state.sqlite'))
  const health = new HealthBoard()
  const effects = new Effects(store, health)
  const registry = {
    send: async (sent: OutboundMessage) => {
      const answer = answerOf(sent.id)
      if (answer instanceof Error) throw answer
      return answer
    },
  } as unknown as SourceRegistry
  const outbox = new Outbox(store, registry, health, effects)
  try {
    await run({ outbox, store, effects })
  } finally {
    await effects.stop()
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Keep asking the queue for work until `done`, because a drain starts handlers without awaiting them. */
const drainUntil = async (effects: Effects, done: () => boolean, label: string, timeoutMs = 4_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    await effects.drain()
    if (done()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

test('old settled receipts are pruned, while pending and recent receipts stay', async () => {
  await harness(() => 'sent', async ({ store }) => {
    const add = (id: string, status: 'pending' | 'sent' | 'dropped', at: string): void => {
      store.receiptAdd({
        id, status, attempts: 0, failures: 0, due: null, channel: CHANNEL, text: id, kind: 'reply', ticketId: TICKET, at,
      })
    }
    add('old-sent', 'sent', '2020-01-01T00:00:00.000Z')
    add('old-dropped', 'dropped', '2020-01-01T00:00:00.000Z')
    add('fresh-sent', 'sent', '2030-01-01T00:00:00.000Z')
    add('old-pending', 'pending', '2020-01-01T00:00:00.000Z')

    assert.equal(store.pruneReceipts('2025-01-01T00:00:00.000Z'), 2)
    assert.equal(store.receipt('old-sent'), undefined)
    assert.equal(store.receipt('old-dropped'), undefined)
    assert.ok(store.receipt('fresh-sent'), 'a recent settled receipt is kept')
    assert.ok(store.receipt('old-pending'), 'a pending message is a promise and is never pruned')
  })
})

test('only an earlier message holds a later one back', async () => {
  await harness(() => 'sent', async ({ store }) => {
    const add = (id: string): void => {
      store.receiptAdd({
        id, status: 'pending', attempts: 0, failures: 0, due: null, channel: CHANNEL, text: id, kind: 'reply', ticketId: TICKET,
        at: new Date().toISOString(),
      })
    }
    for (const id of ['a', 'b', 'c']) add(id)

    assert.equal(store.receiptBehind(TICKET, key, 'a'), false, 'the first queued message waits for nobody')
    assert.equal(store.receiptBehind(TICKET, key, 'b'), true, 'b waits for a')
    assert.equal(store.receiptBehind(TICKET, key, 'c'), true, 'c waits for a')

    store.receiptSettle('a', 'sent')
    assert.equal(store.receiptBehind(TICKET, key, 'b'), false, 'once a is out, b is the head')
    assert.equal(store.receiptBehind(TICKET, key, 'c'), true, 'and c still waits for b')
    assert.equal(store.receiptBehind(undefined, key, 'c'), false, 'a message with no Ticket never waits')
  })
})

test('two replies queued for one conversation both go out', async () => {
  await harness(() => 'sent', async ({ outbox, store, effects }) => {
    outbox.send(message('first'))
    outbox.send(message('second'))

    await drainUntil(effects, () => store.receipt('first')?.status === 'sent', 'the head to send')
    await drainUntil(effects, () => store.receipt('second')?.status === 'sent', 'the reply behind it to send')
    assert.equal(store.receipt('first')?.status, 'sent')
    assert.equal(store.receipt('second')?.status, 'sent')
  })
})

test('a failed reply is visible, and later messages stop waiting after three attempts', async () => {
  await harness(id => id === 'head' ? new Error('network down') : 'sent', async ({ outbox, store, effects }) => {
    outbox.send(message('head'))
    outbox.send(message('tail'))

    await drainUntil(effects, () => (store.receipt('head')?.failures ?? 0) === 1, 'the first failed attempt')
    assert.match(store.receipt('head')?.lastError ?? '', /network down/)
    assert.ok(store.failingReceipts().some(receipt => receipt.id === 'head'), 'the failed reply is listed')

    const retryDue = new Date(0).toISOString()
    for (let failures = 2; failures <= 3; failures++) {
      store.db.prepare("UPDATE effect SET due = ? WHERE kind = 'reply' AND key = 'head'").run(retryDue)
      await drainUntil(effects, () => (store.receipt('head')?.failures ?? 0) === failures, `failure ${failures}`)
    }
    assert.equal(store.receiptBehind(TICKET, key, 'tail'), false, 'three failures release the later message')

    store.db.prepare("UPDATE effect SET due = ? WHERE kind = 'reply' AND key = 'tail'").run(retryDue)
    await drainUntil(effects, () => store.receipt('tail')?.status === 'sent', 'the tail to go out')
  })
})

test('a pending receipt can be given a fresh attempt immediately', async () => {
  await harness(() => 'sent', async ({ outbox, store, effects }) => {
    outbox.send(message('retry-me'))
    assert.equal(outbox.retry('retry-me'), true, 'a pending message can be retried now')
    assert.equal(outbox.retry('missing'), false, 'nothing else is retried')
    await drainUntil(effects, () => store.receipt('retry-me')?.status === 'sent', 'the manual retry')
  })
})

test('a message that has waited too long takes its own turn instead of hanging behind a stuck one', async () => {
  await harness(id => id === 'head' ? 'waiting' : 'sent', async ({ outbox, store, effects }) => {
    // The head can never go out: the Source answers `waiting`, which defers it without counting a failure.
    outbox.send(message('head'))
    // The tail was queued eleven minutes ago, so its patience is spent.
    store.receiptAdd({
      id: 'tail', status: 'pending', attempts: 0, failures: 0, due: null, channel: CHANNEL, text: 'tail', kind: 'reply',
      ticketId: TICKET, at: new Date(Date.now() - 11 * 60_000).toISOString(),
    })
    effects.enqueue('reply', 'tail', message('tail'))

    await drainUntil(effects, () => store.receipt('tail')?.status === 'sent', 'the tail to give up waiting')
    assert.equal(store.receipt('head')?.status, 'pending', 'the head is still waiting for its Source, as it should be')
  })
})
