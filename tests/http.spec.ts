/** The management API's failure codes: bad input is a 400, an unknown Source is a 404, never an unexplained 500. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, request as requestHttp, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { heuristicJudge } from '../src/app/assessor.ts'
import { createApi, hostAllowed } from '../src/app/http.ts'
import { Runtime } from '../src/app/runtime.ts'

const withApi = async (run: (base: string, runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-http-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  await runtime.start()
  const api = createApi(runtime)
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void api(request, response).then(handled => {
      if (!handled) { response.writeHead(404); response.end() }
    }).catch(error => {
      response.writeHead(500); response.end(String(error))
    })
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  try {
    await run(`http://127.0.0.1:${port}`, runtime)
  } finally {
    await new Promise<void>(done => { server.close(() => { done() }) })
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

const post = (base: string, path: string, body: unknown): Promise<Response> =>
  fetch(`${base}${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })

test('loopback and configured proxy hosts pass the Host guard; anything else is refused', () => {
  const allowed = new Set(['panel.example.com'])
  assert.equal(hostAllowed('127.0.0.1:8787', allowed), true)
  assert.equal(hostAllowed('localhost:8787', allowed), true)
  assert.equal(hostAllowed('[::1]:8787', allowed), true)
  assert.equal(hostAllowed('panel.example.com', allowed), true)
  assert.equal(hostAllowed('panel.example.com:8443', allowed), true)
  assert.equal(hostAllowed('evil.example.com', allowed), false)
  assert.equal(hostAllowed(undefined, allowed), false, 'a missing Host is not local')
})

test('API responses carry the local-control security headers', async () => {
  await withApi(async base => {
    const response = await fetch(`${base}/api/healthz`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-frame-options'), 'DENY')
    assert.match(response.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
  })
})

test('the backup endpoint returns a consistent SQLite file', async () => {
  await withApi(async base => {
    const response = await fetch(`${base}/api/backup`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/vnd.sqlite3')
    assert.match(response.headers.get('content-disposition') ?? '', /attachment; filename="superagent-.*\.sqlite"/)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.equal(bytes.subarray(0, 16).toString('utf8'), 'SQLite format 3\u0000', 'a real SQLite header')
  })
})

test('the full backup endpoint returns a gzip archive', async () => {
  await withApi(async base => {
    const response = await fetch(`${base}/api/backup?full=1`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/gzip')
    assert.match(response.headers.get('content-disposition') ?? '', /attachment; filename="superagent-state-.*\.tar\.gz"/)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.deepEqual([...bytes.subarray(0, 2)], [0x1f, 0x8b], 'a gzip header')
  })
})

test('receipt pruning validates its window and reports what it did', async () => {
  await withApi(async base => {
    const bad = await post(base, '/api/maintenance/prune-receipts', { days: 0 })
    assert.equal(bad.status, 400)
    const ok = await post(base, '/api/maintenance/prune-receipts', { days: 30 })
    assert.equal(ok.status, 200)
    const body = await ok.json() as { deleted: number; before: string }
    assert.equal(body.deleted, 0)
    assert.match(body.before, /^\d{4}-\d{2}-\d{2}T/)
  })
})

test('the header search includes decisions by their recorded reason', async () => {
  await withApi(async base => {
    const posted = await post(base, '/api/sources/forum/posts', {
      room: 'general', actor: 'mei', actorName: 'Mei', human: true, text: '@superagent 请修复标题的错别字', addressed: 'mention',
    })
    assert.equal(posted.status, 200)

    const started = Date.now()
    let found = 0
    while (Date.now() - started < 5_000) {
      const response = await fetch(`${base}/api/search?q=${encodeURIComponent('启发式')}`)
      assert.equal(response.status, 200)
      const body = await response.json() as { decisions: unknown[] }
      found = body.decisions.length
      if (found) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.ok(found > 0, 'the decision is searchable by its recorded reason')
  })
})

test('invalid settings and Source input are refused with a 400', async () => {
  await withApi(async (base, runtime) => {
    const revision = runtime.settings.revision()
    const evalResponse = await post(base, '/api/settings/eval', { revision, value: { mode: 'bogus', timeoutSeconds: 0 } })
    assert.equal(evalResponse.status, 400)
    assert.match((await evalResponse.json() as { error: string }).error, /eval\.mode/)

    const githubResponse = await post(base, '/api/settings/source:github', {
      revision, value: { enabled: true, config: { repo: 'not-a-repo', agent: 'superagent' } },
    })
    assert.equal(githubResponse.status, 400)
    assert.match((await githubResponse.json() as { error: string }).error, /owner\/name/)

    const stale = await post(base, '/api/settings/eval', { revision: revision - 1, value: runtime.settings.current().eval })
    assert.equal(stale.status, 409, 'a stale revision is still a conflict, not a validation error')
  })
})

test('the API passes the raw webhook body through, so a signature can be enforced', async () => {
  await withApi(async (base, runtime) => {
    const config = runtime.settings.current().sources.github!.config
    runtime.settings.save('source:github', {
      enabled: true,
      config: { ...config, repo: 'acme/web', webhookSecret: 'secret' },
    }, runtime.settings.revision(), 'tool')
    const payload = {
      action: 'opened',
      issue: { number: 7, title: 'Typo', body: '@superagent fix', user: { login: 'octocat', type: 'User' } },
      repository: { full_name: 'acme/web', default_branch: 'main' },
    }
    const raw = JSON.stringify(payload)
    const signature = `sha256=${createHmac('sha256', 'secret').update(raw).digest('hex')}`
    const signed = await fetch(`${base}/api/sources/github/events`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-github-event': 'issues', 'x-github-delivery': 'http-signed',
        'x-hub-signature-256': signature,
      },
      body: raw,
    })
    assert.equal(signed.status, 200)
    assert.equal((await signed.json() as { received: string }).received, 'stored')

    const forged = await fetch(`${base}/api/sources/github/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'issues', 'x-hub-signature-256': 'sha256=bad' },
      body: raw,
    })
    assert.equal(forged.status, 400)
  })
})

test('a disabled Source refuses a panel post', async () => {
  await withApi(async (base, runtime) => {
    const source = runtime.settings.current().sources.forum!
    runtime.settings.save('source:forum', { enabled: false, config: source.config }, runtime.settings.revision(), 'tool')
    const response = await post(base, '/api/sources/forum/posts', { room: 'general', actor: 'mei', text: 'hello' })
    assert.equal(response.status, 400)
  })
})

test('a malformed Host is a 400 and leaves the process serving', async () => {
  await withApi(async base => {
    const port = Number(new URL(base).port)
    const status = await new Promise<number>((resolve, reject) => {
      const request = requestHttp({ hostname: '127.0.0.1', port, path: '/api/state', headers: { Host: '[bad' } }, response => {
        response.resume()
        resolve(response.statusCode ?? 0)
      })
      request.on('error', reject)
      request.end()
    })
    assert.equal(status, 400)
    const health = await fetch(`${base}/api/healthz`)
    assert.equal(health.status, 200)
  })
})

test('a decision deep link has its own lookup and a 404 for an unknown id', async () => {
  await withApi(async base => {
    const response = await fetch(`${base}/api/decisions/does-not-exist`)
    assert.equal(response.status, 404)
  })
})

test('ticket artifact endpoints refuse a missing ticket without leaking a path', async () => {
  await withApi(async base => {
    for (const kind of ['result', 'log']) {
      const response = await fetch(`${base}/api/tickets/does-not-exist/${kind}`)
      assert.equal(response.status, 404)
      const body = await response.json() as { error?: string }
      assert.ok(!(body.error ?? '').includes('/'), 'the error does not expose a filesystem path')
    }
  })
})

test('a malformed percent escape is a 400, not an internal error', async () => {
  await withApi(async base => {
    const response = await fetch(`${base}/api/tickets/%E0%A4%A`)
    assert.equal(response.status, 400)
    const body = await response.json() as { error?: string }
    assert.match(body.error ?? '', /Malformed URL encoding/)
  })
})

test('an unknown Source is a 404, not an internal error', async () => {
  await withApi(async base => {
    const event = await post(base, '/api/sources/missing/events', {})
    assert.equal(event.status, 404)
    const postMessage = await post(base, '/api/sources/missing/posts', { room: 'general', actor: 'mei', text: 'hi' })
    assert.equal(postMessage.status, 404)
  })
})
