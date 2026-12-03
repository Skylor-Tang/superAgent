/** A Source request has a deadline: an unresponsive sink becomes a retryable `waiting`, not a held reply effect. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { hookSource } from '../src/app/sources/hook.ts'

test('a Source request times out instead of holding the reply queue', async () => {
  const server = createServer((_request, _response) => { /* deliberately never answers */ })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const previous = process.env.SUPERAGENT_SOURCE_TIMEOUT_MS
  process.env.SUPERAGENT_SOURCE_TIMEOUT_MS = '50'
  try {
    const result = await hookSource.send!({} as never, {
      kind: 'hook', sink: `http://127.0.0.1:${port}/reply`, observeAll: true, threads: [],
    }, {
      id: 'm1', kind: 'reply', text: 'hello', channel: { source: 'hook', thread: 'inbox', address: { thread: 'inbox' } },
    })
    assert.equal(result, 'waiting', 'the timeout is a passing failure the Outbox will retry')
  } finally {
    if (previous === undefined) delete process.env.SUPERAGENT_SOURCE_TIMEOUT_MS
    else process.env.SUPERAGENT_SOURCE_TIMEOUT_MS = previous
    server.closeAllConnections()
    await new Promise<void>(done => { server.close(() => { done() }) })
  }
})
