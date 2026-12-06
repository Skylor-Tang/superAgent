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

test('the central router sends a GitHub event to the project that owns the repository', async () => {
  const base = mkdtempSync(join(tmpdir(), 'superagent-projects-router-'))
  const root = mktempRoot('superagent-project-router-root-')
  const host = new ProjectHost({ baseStateDir: base, judge: heuristicJudge })
  await host.start()
  const project = await host.create({ name: 'Portal', root })
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void host.handle()(request, response)
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const configure = async (projectId: string, repo: string): Promise<void> => {
      const view = await (await fetch(`${baseUrl}/api/settings?project=${projectId}`)).json() as { revision: number }
      const response = await fetch(`${baseUrl}/api/settings/source:github?project=${projectId}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          revision: view.revision,
          value: {
            enabled: true,
            config: {
              kind: 'github', repo, agent: 'superagent', token: '', webhookSecret: '',
              apiBase: 'https://api.github.com', rows: { issue: true, pr: true, comment: true, ci: true },
            },
          },
        }),
      })
      assert.equal(response.status, 200)
    }
    await configure(project.id, 'owner/portal')
    const response = await fetch(`${baseUrl}/api/router/github/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'issues', 'x-github-delivery': 'router-1' },
      body: JSON.stringify({
        action: 'opened',
        repository: { full_name: 'owner/portal' },
        issue: { number: 7, title: 'Fix the title', body: '@superagent please', user: { login: 'mei', type: 'User' } },
      }),
    })
    assert.equal(response.status, 200)
    const routed = await response.json() as { projectId: string; received: string }
    assert.equal(routed.projectId, project.id)
    assert.equal(routed.received, 'stored')
    const threads = await (await fetch(`${baseUrl}/api/threads?filter=all&project=${project.id}`)).json() as { total: number }
    assert.ok(threads.total >= 1, 'the target project received the Trigger')
    const other = await (await fetch(`${baseUrl}/api/threads?filter=all&project=default`)).json() as { total: number }
    assert.equal(other.total, 0, 'the default project did not receive it')
    const monitor = await (await fetch(`${baseUrl}/api/router`)).json() as {
      counters: { received: number; stored: number; errors: number }
      routes: { projectId: string; identifier: string; enabled: boolean }[]
      recent: { projectId?: string; result: string }[]
    }
    assert.equal(monitor.counters.received, 1)
    assert.equal(monitor.counters.stored, 1)
    assert.equal(monitor.counters.errors, 0)
    assert.equal(monitor.routes.find(route => route.projectId === project.id)?.identifier, 'owner/portal')
    assert.equal(monitor.routes.find(route => route.projectId === project.id)?.enabled, true)
    assert.equal(monitor.recent[0]?.projectId, project.id)

    const unknown = await fetch(`${baseUrl}/api/router/github/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'issues', 'x-github-delivery': 'router-2' },
      body: JSON.stringify({
        action: 'opened',
        repository: { full_name: 'owner/missing' },
        issue: { number: 8, title: 'Unknown', body: '@superagent', user: { login: 'mei', type: 'User' } },
      }),
    })
    assert.equal(unknown.status, 400)
    const failed = await (await fetch(`${baseUrl}/api/router`)).json() as {
      counters: { received: number; errors: number }; recent: { result: string; error?: string }[]
    }
    assert.equal(failed.counters.received, 2)
    assert.equal(failed.counters.errors, 1)
    assert.equal(failed.recent[0]?.result, 'error')
    assert.match(failed.recent[0]?.error ?? '', /No project accepts/)
  } finally {
    await new Promise<void>(done => { server.close(() => { done() }) })
    await host.stop()
    rmSync(base, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})

test('the conversation view aggregates rooms and messages without merging write sides', async () => {
  const base = mkdtempSync(join(tmpdir(), 'superagent-projects-conversations-'))
  const root = mktempRoot('superagent-project-conversations-root-')
  const host = new ProjectHost({ baseStateDir: base, judge: heuristicJudge })
  await host.start()
  const project = await host.create({ name: 'Portal', root })
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void host.handle()(request, response)
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseUrl = `http://127.0.0.1:${port}`
  const say = async (projectId: string, text: string): Promise<void> => {
    const response = await fetch(`${baseUrl}/api/sources/forum/posts?project=${projectId}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room: 'general', actor: 'mei', actorName: 'Mei', text, human: true }),
    })
    assert.equal(response.status, 200)
  }
  try {
    await say('default', 'message from the default project')
    await say(project.id, 'message from Portal')

    const all = await (await fetch(`${baseUrl}/api/conversations`)).json() as {
      projects: { id: string; name: string }[]
      rooms: { projectId: string; room: string }[]
      messages: { projectId: string; text: string }[]
    }
    assert.equal(all.projects.length, 2)
    assert.ok(all.rooms.some(room => room.projectId === project.id && room.room === 'general'))
    assert.ok(all.messages.some(message => message.projectId === 'default' && message.text.includes('default project')))
    assert.ok(all.messages.some(message => message.projectId === project.id && message.text.includes('Portal')))

    const scoped = await (await fetch(`${baseUrl}/api/conversations?project=${project.id}`)).json() as {
      messages: { projectId: string; text: string }[]
    }
    assert.ok(scoped.messages.length > 0)
    assert.ok(scoped.messages.every(message => message.projectId === project.id))

    const room = await (await fetch(`${baseUrl}/api/conversations?project=${project.id}&source=forum&room=general`)).json() as {
      room?: string
      messages: { text: string }[]
    }
    assert.equal(room.room, 'general')
    assert.ok(room.messages.some(message => message.text.includes('Portal')))
  } finally {
    await new Promise<void>(done => { server.close(() => { done() }) })
    await host.stop()
    rmSync(base, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
  }
})
