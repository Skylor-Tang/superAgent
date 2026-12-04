/**
 * The GitHub Source: the four entry points in, a comment out, and one whole loop through the real Runtime.
 *
 * The write side is checked against a stub GitHub API, so the test asserts the request a reviewer would want (path, auth,
 * body) instead of trusting a boolean. The last test is the acceptance that matters: an Issue that names the agent ends
 * with a comment on that Issue, with the gate, Eval, Ticket, worker and Outbox all unchanged.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { heuristicJudge } from '../src/app/assessor.ts'
import { githubSource } from '../src/app/sources/github.ts'
import { Runtime } from '../src/app/runtime.ts'

const REPO = 'acme/web'

interface Captured { method: string; path: string; authorization: string; body: string }

/** A stand-in for the GitHub API: it records every call, lists comments, and accepts a posted comment. */
const stubApi = async (status = 201, initial: { id: number; body: string }[] = []): Promise<{ base: string; calls: Captured[]; close(): Promise<void> }> => {
  const calls: Captured[] = []
  const comments: { id: number; body: string }[] = [...initial]
  const server = createServer((request: IncomingMessage, response) => {
    let body = ''
    request.on('data', chunk => { body += String(chunk) })
    request.on('end', () => {
      calls.push({
        method: request.method ?? '', path: request.url ?? '',
        authorization: String(request.headers.authorization ?? ''), body,
      })
      response.writeHead(request.method === 'GET' ? 200 : status, { 'content-type': 'application/json' })
      if (request.method === 'GET') {
        const url = new URL(request.url ?? '/', 'http://stub')
        const page = Math.max(1, Number(url.searchParams.get('page') ?? '1'))
        const perPage = Math.max(1, Number(url.searchParams.get('per_page') ?? '100'))
        response.end(JSON.stringify(comments.slice((page - 1) * perPage, page * perPage)))
        return
      }
      const posted = JSON.parse(body || '{}') as { body?: unknown }
      comments.push({ id: comments.length + 1, body: typeof posted.body === 'string' ? posted.body : '' })
      response.end('{}')
    })
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    base: `http://127.0.0.1:${port}`,
    calls,
    close: () => new Promise<void>(done => { server.close(() => { done() }) }),
  }
}

const withRuntime = async (apiBase: string, run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-github-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    const policy = runtime.settings.current().policy
    runtime.settings.save('policy', {
      ...policy,
      sources: { ...policy.sources, github: { allowed: [{ id: 'octocat', name: 'Octo Cat' }], bots: [], admission: {} } },
    }, runtime.settings.revision(), 'tool')
    runtime.settings.save('source:github', {
      enabled: true,
      config: {
        kind: 'github', repo: REPO, agent: 'superagent', token: 'test-token', apiBase,
        rows: { issue: true, pr: true, comment: true, ci: true },
      },
    }, runtime.settings.revision(), 'tool')
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

const until = async (predicate: () => boolean, label: string, timeoutMs = 10_000): Promise<void> => {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const issue = (text: string, number = 7): Record<string, unknown> => ({
  action: 'opened',
  issue: { number, title: 'README typo', body: text, user: { login: 'octocat', type: 'User' } },
  repository: { full_name: REPO, default_branch: 'main' },
})

const delivered = (event: string, payload: Record<string, unknown>, delivery: string) =>
  ({ payload, headers: { 'x-github-event': event, 'x-github-delivery': delivery } })

test('a stored github configuration is canonical, and a bad repository is refused', () => {
  assert.throws(() => githubSource.validate({ repo: 'nope' }), /owner\/name/)
  assert.throws(() => githubSource.validate({ repo: REPO, agent: 'has space' }), /handle without @/)

  const config = githubSource.validate({ repo: REPO, agent: '@superagent', rows: { issue: true } })
  assert.equal(config.repo, REPO)
  assert.equal(config.agent, 'superagent', 'a leading @ is dropped rather than stored')
  assert.equal(config.apiBase, 'https://api.github.com', 'the API base has a default')
  assert.deepEqual(config.rows, { issue: true, pr: false, comment: false, ci: false },
    'only the rows a person switched on are read')

  const rows = githubSource.scopes(githubSource.validate({ repo: REPO, agent: 'sa', rows: { comment: true } }))
  assert.deepEqual(rows.map(row => row.id), ['issue', 'pr', 'comment', 'ci'], 'the table lists all four entry points')
  assert.deepEqual(rows.filter(row => row.observed).map(row => row.id), ['comment'], 'only the switched-on row is read')
})

test('each entry point maps to its row, and an event nobody asked for is ignored', async () => {
  await withRuntime('https://api.github.com', async runtime => {
    const stored = async (event: string, payload: Record<string, unknown>, delivery: string): Promise<string> =>
      runtime.registry.ingest('github', delivered(event, payload, delivery))

    assert.equal(await stored('issues', issue('@superagent README.md 里的错别字请修复'), 'd-issue'), 'stored')
    const trigger = runtime.store.triggers.get('github-d-issue')
    assert.ok(trigger, 'the Issue became a Trigger under its delivery id')
    assert.equal(trigger.meta?.scope, 'issue')
    assert.deepEqual(trigger.threads, [{ source: 'github', id: 'issue#7' }])
    assert.equal(trigger.addressed, 'mention', 'naming the agent is what makes it addressed')
    assert.equal(trigger.human, true)

    assert.equal(await stored('pull_request', {
      action: 'opened',
      pull_request: { number: 9, title: 'Fix the header', body: '', user: { login: 'octocat', type: 'User' } },
      repository: { full_name: REPO, default_branch: 'main' },
    }, 'd-pr'), 'stored')
    assert.equal(runtime.store.triggers.get('github-d-pr')?.meta?.scope, 'pr')

    assert.equal(await stored('issue_comment', {
      action: 'created', comment: { body: '麻烦看一下', user: { login: 'octocat', type: 'User' } },
      issue: { number: 7 }, repository: { full_name: REPO, default_branch: 'main' },
    }, 'd-comment'), 'stored')
    assert.equal(runtime.store.triggers.get('github-d-comment')?.meta?.scope, 'comment')

    assert.equal(await stored('workflow_run', {
      action: 'completed',
      workflow_run: { name: 'ci', conclusion: 'failure', head_branch: 'main', actor: { login: 'github-actions', type: 'Bot' } },
      repository: { full_name: REPO, default_branch: 'main' },
    }, 'd-ci'), 'stored')
    const ci = runtime.store.triggers.get('github-d-ci')
    assert.equal(ci?.meta?.scope, 'ci')
    assert.equal(ci?.human, false, 'a bot wrote it')

    // A green build asks for nothing, an edit is not news, and the same delivery twice is one Trigger.
    assert.equal(await stored('workflow_run', {
      action: 'completed',
      workflow_run: { name: 'ci', conclusion: 'success', head_branch: 'main', actor: { login: 'github-actions', type: 'Bot' } },
      repository: { full_name: REPO, default_branch: 'main' },
    }, 'd-green'), 'ignored')
    assert.equal(await stored('issues', { action: 'edited', issue: { number: 7 } }, 'd-edit'), 'ignored')
    assert.equal(await stored('issues', issue('@superagent 再发一次'), 'd-issue'), 'duplicate')
  })
})

test('repository casing is normalized, and a delivery id is required for deduplication', async () => {
  await withRuntime('https://api.github.com', async runtime => {
    const payload = { ...issue('@superagent 修复 README'), repository: { full_name: 'Acme/Web', default_branch: 'main' } }
    assert.equal(await runtime.registry.ingest('github', {
      payload, headers: { 'x-github-event': 'issues' },
    }), 'ignored', 'without a delivery id a redelivery cannot be recognized')
    assert.equal(await runtime.registry.ingest('github', {
      payload, headers: { 'x-github-event': 'issues', 'x-github-delivery': 'case-1' },
    }), 'stored', 'GitHub repository names are matched case-insensitively')
  })
})

test('a reply becomes a comment on the issue it came from, and a CI thread takes none', async () => {
  const api = await stubApi()
  try {
    await withRuntime(api.base, async runtime => {
      const message = (thread: string) => ({
        id: `reply-${thread}`, kind: 'reply' as const, ticketId: 'ticket-1', text: '已修好，请复核。',
        channel: { source: 'github', thread, address: { repo: REPO } },
      })
      assert.equal(await runtime.registry.send(message('issue#7')), 'sent')
      const posted = api.calls.filter(call => call.method === 'POST')
      assert.equal(posted.length, 1)
      assert.equal(posted[0]?.path, `/repos/${REPO}/issues/7/comments`)
      assert.equal(posted[0]?.authorization, 'Bearer test-token')
      const body = JSON.parse(posted[0]?.body ?? '{}') as { body?: string }
      assert.ok(body.body?.startsWith('已修好，请复核。'))
      assert.match(body.body ?? '', /<!-- dsh-superagent:reply-issue#7 -->/)

      assert.equal(await runtime.registry.send(message('ci#main')), 'gone', 'a CI thread has no comment box')
      assert.equal(api.calls.filter(call => call.method === 'POST').length, 1, 'nothing was posted for it')
    })
  } finally {
    await api.close()
  }
})

test('a retried comment is not posted twice', async () => {
  const api = await stubApi()
  try {
    await withRuntime(api.base, async runtime => {
      const message = {
        id: 'reply-issue#7', kind: 'reply' as const, ticketId: 'ticket-1', text: '已修好，请复核。',
        channel: { source: 'github', thread: 'issue#7', address: { repo: REPO } },
      }
      assert.equal(await runtime.registry.send(message), 'sent')
      assert.equal(await runtime.registry.send(message), 'sent', 'the second attempt finds its marker')
      assert.equal(api.calls.filter(call => call.method === 'POST').length, 1, 'only one comment was created')
    })
  } finally {
    await api.close()
  }
})

test('a retry finds its marker on a later comment page', async () => {
  const api = await stubApi(201, [
    ...Array.from({ length: 100 }, (_unused, index) => ({ id: index + 1, body: `earlier comment ${index}` })),
    { id: 101, body: '<!-- dsh-superagent:reply-issue#7 -->' },
  ])
  try {
    await withRuntime(api.base, async runtime => {
      const message = {
        id: 'reply-issue#7', kind: 'reply' as const, ticketId: 'ticket-1', text: '已修好，请复核。',
        channel: { source: 'github', thread: 'issue#7', address: { repo: REPO } },
      }
      assert.equal(await runtime.registry.send(message), 'sent')
      assert.equal(api.calls.filter(call => call.method === 'POST').length, 0, 'the marker on page two prevented a second post')
      const pages = api.calls.filter(call => call.method === 'GET').map(call => new URL(call.path, 'http://stub').searchParams.get('page'))
      assert.deepEqual(pages, ['1', '2'])
    })
  } finally {
    await api.close()
  }
})

test('a configured webhook secret is enforced, and another repository is ignored', async () => {
  const api = await stubApi()
  try {
    await withRuntime(api.base, async runtime => {
      const config = runtime.settings.current().sources.github!.config
      runtime.settings.save('source:github', {
        enabled: true,
        config: { ...config, webhookSecret: 'hook-secret' },
      }, runtime.settings.revision(), 'tool')

      const payload = issue('@superagent README.md 里的错别字请修复')
      const rawBody = JSON.stringify(payload)
      const signature = `sha256=${createHmac('sha256', 'hook-secret').update(rawBody).digest('hex')}`
      assert.equal(await runtime.registry.ingest('github', {
        payload, rawBody, headers: { 'x-github-event': 'issues', 'x-github-delivery': 'signed-1', 'x-hub-signature-256': signature },
      }), 'stored')

      await assert.rejects(() => runtime.registry.ingest('github', {
        payload, rawBody, headers: { 'x-github-event': 'issues', 'x-github-delivery': 'forged', 'x-hub-signature-256': 'sha256=bad' },
      }), /signature is invalid/)
      assert.equal(runtime.store.triggers.get('github-forged'), undefined, 'a forged event creates no Trigger')

      const other = { ...issue('@superagent 别的仓库', 8), repository: { full_name: 'other/repo', default_branch: 'main' } }
      const otherRaw = JSON.stringify(other)
      const otherSignature = `sha256=${createHmac('sha256', 'hook-secret').update(otherRaw).digest('hex')}`
      assert.equal(await runtime.registry.ingest('github', {
        payload: other, rawBody: otherRaw,
        headers: { 'x-github-event': 'issues', 'x-github-delivery': 'other-repo', 'x-hub-signature-256': otherSignature },
      }), 'ignored')
      assert.equal(runtime.store.triggers.get('github-other-repo'), undefined)
    })
  } finally {
    await api.close()
  }
})

test('an Issue that names the agent ends with a comment on that Issue', async () => {
  const api = await stubApi()
  try {
    await withRuntime(api.base, async runtime => {
      runtime.settings.save('eval', { ...runtime.settings.current().eval, mode: 'auto' }, runtime.settings.revision(), 'tool')

      await runtime.registry.ingest('github', delivered('issues',
        issue('@superagent README.md 里的错别字请修复'), 'd-loop'))
      runtime.passes.wake()

      await until(() => api.calls.some(call => call.method === 'POST'), 'the reply comment to be posted')
      const posted = api.calls.find(call => call.method === 'POST')!
      const comment = JSON.parse(posted.body || '{}') as { body?: string }
      assert.equal(posted.path, `/repos/${REPO}/issues/7/comments`, 'it went back to the Issue it came from')
      assert.ok(comment.body && comment.body.length > 0, 'the comment carries the result')

      const ticket = runtime.store.tickets.list()[0]
      assert.ok(ticket, 'the Issue became a Ticket')
      assert.equal(ticket.channels[0]?.source, 'github', 'the Ticket writes back to GitHub, not to the forum')
    })
  } finally {
    await api.close()
  }
})
