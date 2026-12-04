/** The management API's failure codes: bad input is a 400, an unknown Source is a 404, never an unexplained 500. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { heuristicJudge } from '../src/app/assessor.ts'
import { createApi } from '../src/app/http.ts'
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

test('an unknown Source is a 404, not an internal error', async () => {
  await withApi(async base => {
    const event = await post(base, '/api/sources/missing/events', {})
    assert.equal(event.status, 404)
    const postMessage = await post(base, '/api/sources/missing/posts', { room: 'general', actor: 'mei', text: 'hi' })
    assert.equal(postMessage.status, 404)
  })
})
