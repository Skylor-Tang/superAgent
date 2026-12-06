/** The project registry and host: every watched repository gets its own state, root and Runtime. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { heuristicJudge } from '../src/app/assessor.ts'
import { ProjectHost } from '../src/app/host.ts'

const mktempRoot = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix))

test('projects are isolated and keep their configured worker roots across a restart', async () => {
  const base = mkdtempSync(join(tmpdir(), 'superagent-projects-'))
  const firstRoot = mktempRoot('superagent-root-a-')
  const secondRoot = mktempRoot('superagent-root-b-')
  try {
    const host = new ProjectHost({ baseStateDir: base, judge: heuristicJudge })
    await host.start()
    const initial = host.list()
    assert.equal(initial.projects.length, 1)
    assert.equal(initial.defaultId, 'default')

    const created = await host.create({ name: 'Portal', root: firstRoot })
    assert.equal(created.name, 'Portal')
    assert.equal(created.root, firstRoot)
    assert.notEqual(host.store.get(created.id)!.stateDir, base)
    assert.equal(host.list().projects.length, 2)

    const changed = await host.update(created.id, { name: 'Portal 2', root: secondRoot })
    assert.equal(changed.name, 'Portal 2')
    assert.equal(changed.root, secondRoot)
    await host.stop()

    const reopened = new ProjectHost({ baseStateDir: base, judge: heuristicJudge })
    await reopened.start()
    const persisted = reopened.list().projects.find(project => project.id === created.id)
    assert.equal(persisted?.name, 'Portal 2')
    assert.equal(persisted?.root, secondRoot)
    await reopened.stop()
  } finally {
    rmSync(base, { recursive: true, force: true })
    rmSync(firstRoot, { recursive: true, force: true })
    rmSync(secondRoot, { recursive: true, force: true })
  }
})

test('a relative or missing project root is refused', async () => {
  const base = mkdtempSync(join(tmpdir(), 'superagent-projects-invalid-'))
  try {
    const host = new ProjectHost({ baseStateDir: base, judge: heuristicJudge })
    await assert.rejects(() => host.create({ name: 'Bad', root: 'relative/path' }), /absolute/)
    await assert.rejects(() => host.create({ name: 'Bad', root: join(base, 'missing') }), /does not exist/)
    await host.stop()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('the project API lists, creates and refuses a bad root without a 500', async () => {
  const base = mkdtempSync(join(tmpdir(), 'superagent-projects-http-'))
  const root = mktempRoot('superagent-project-http-root-')
  const host = new ProjectHost({ baseStateDir: base, judge: heuristicJudge })
  await host.start()
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void host.handle()(request, response)
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const list = await (await fetch(`${baseUrl}/api/projects`)).json() as { projects: unknown[] }
    assert.equal(list.projects.length, 1)
    const bad = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Bad', root: 'relative' }),
    })
    assert.equal(bad.status, 400)
    const created = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Project', root }),
    })
    assert.equal(created.status, 200)
    const project = await created.json() as { id: string }
    const isolated = await fetch(`${baseUrl}/api/state?project=${encodeURIComponent(project.id)}`)
    assert.equal(isolated.status, 200)
    const missing = await fetch(`${baseUrl}/api/state?project=missing`)
    assert.equal(missing.status, 404)
  } finally {
    await new Promise<void>(done => { server.close(() => { done() }) })
    await host.stop()
    rmSync(base, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})
