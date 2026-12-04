/**
 * The GitHub Source: issues, pull requests, comments and the default branch's CI, in and out.
 *
 * In comes as a webhook the panel's API receives (`POST /api/sources/<id>/events`); out goes as a comment on the issue or
 * pull request the Ticket came from. That pair is the whole of it, which is the point of the Source contract: the gate,
 * Eval, Ticket, Executor and Outbox are unchanged, and only the four admission rows are this kind's own words.
 *
 * Two judgements belong to the Source rather than to the Policy, and are made here: a webhook event is only read when the
 * row it maps to is switched on, and a completed CI run is only read when it did not pass — a green build asks for
 * nothing, and turning every green build into a Trigger would make the Eval queue a log file.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { ScopeResult } from '../../core/ports.ts'
import type { SourceKind } from './kind.ts'
import { sourceFetch } from './network.ts'

/** The four rows of the admission table, in the order an incident usually arrives. */
export type GithubRow = 'issue' | 'pr' | 'comment' | 'ci'

export interface GithubConfig {
  kind: 'github'
  /** `owner/name`. The repository whose events are read and whose issues receive the replies. */
  repo: string
  /** The handle that addresses the agent, without `@`. A message is `addressed` when it names it. */
  agent: string
  /** A token for the write side: without one, replies wait instead of failing. */
  token: string
  /** The GitHub webhook secret; when set, every event must carry a valid X-Hub-Signature-256. */
  webhookSecret: string
  /** `https://api.github.com`; a test points this at its own server. */
  apiBase: string
  rows: Record<GithubRow, boolean>
}

/**
 * SAFETY: `validate` is the only writer of a stored GitHub configuration and it refuses anything that is not a
 * `GithubConfig`, so every call site below may treat the stored object as one.
 */
const asConfig = (config: Record<string, unknown>): GithubConfig => config as unknown as GithubConfig

const ROWS: { id: GithubRow; label: { zh: string; en: string }; hint: { zh: string; en: string } }[] = [
  { id: 'issue', label: { zh: '新 Issue', en: 'New issue' }, hint: { zh: '有人新开了一个 Issue', en: 'Someone opened an issue' } },
  { id: 'pr', label: { zh: '新 PR', en: 'New pull request' }, hint: { zh: '有人新开了一个 PR', en: 'Someone opened a pull request' } },
  { id: 'comment', label: { zh: '评论', en: 'Comments' }, hint: { zh: 'Issue 或 PR 下的新评论', en: 'A new comment on an issue or pull request' } },
  { id: 'ci', label: { zh: '默认分支 CI', en: 'Default-branch CI' }, hint: { zh: '默认分支的 CI 没通过', en: 'CI on the default branch did not pass' } },
]

const validate = (raw: unknown): Record<string, unknown> => {
  const value = (raw ?? {}) as Partial<GithubConfig>
  if (typeof value.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(value.repo)) {
    throw new Error('github.repo must be "owner/name"')
  }
  const agent = typeof value.agent === 'string' ? value.agent.replace(/^@/, '') : ''
  if (!/^[\w.-]{1,60}$/.test(agent)) throw new Error('github.agent must be a handle without @')
  const apiBase = typeof value.apiBase === 'string' && value.apiBase ? value.apiBase.replace(/\/+$/, '') : 'https://api.github.com'
  const rows = (value.rows ?? {}) as Partial<Record<GithubRow, unknown>>
  return {
    kind: 'github',
    repo: value.repo,
    agent,
    token: typeof value.token === 'string' ? value.token : '',
    webhookSecret: typeof value.webhookSecret === 'string' ? value.webhookSecret : '',
    apiBase,
    rows: { issue: !!rows.issue, pr: !!rows.pr, comment: !!rows.comment, ci: !!rows.ci },
  }
}

/** What one webhook event asks the Source to read: which row, which Thread, and whose words. */
interface Incoming {
  row: GithubRow
  thread: string
  label: string
  number?: number
  text: string
  actor: string
  actorName: string
  human: boolean
  at: string
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? value as Record<string, unknown> : {}

const str = (value: unknown): string => typeof value === 'string' ? value : ''

const who = (user: unknown): { login: string; name: string; human: boolean } => {
  const at = record(user)
  const login = str(at.login)
  return { login, name: str(at.name) || login, human: str(at.type) !== 'Bot' }
}

const heading = (title: string, body: string): string => [title.trim(), body.trim()].filter(Boolean).join('\n\n')

/**
 * Read one webhook payload as what it asks the Source to take in, or `undefined` when the event is one nobody asked to
 * hear about (an edit, a label change, a green build).
 */
const read = (event: string, payload: Record<string, unknown>): Incoming | undefined => {
  const action = str(payload.action)
  const at = new Date().toISOString()

  if (event === 'issues' && action === 'opened') {
    const issue = record(payload.issue)
    const author = who(issue.user)
    const number = Number(issue.number) || 0
    return {
      row: 'issue', thread: `issue#${number}`, label: `Issue #${number}`, number,
      text: heading(str(issue.title), str(issue.body)),
      actor: author.login, actorName: author.name, human: author.human, at,
    }
  }

  if (event === 'pull_request' && (action === 'opened' || action === 'reopened')) {
    const pull = record(payload.pull_request)
    const author = who(pull.user)
    const number = Number(pull.number) || 0
    return {
      row: 'pr', thread: `pr#${number}`, label: `PR #${number}`, number,
      text: heading(str(pull.title), str(pull.body)),
      actor: author.login, actorName: author.name, human: author.human, at,
    }
  }

  if ((event === 'issue_comment' || event === 'pull_request_review_comment') && action === 'created') {
    const comment = record(event === 'issue_comment' ? payload.comment : payload.comment)
    const issue = record(payload.issue)
    const pull = record(payload.pull_request)
    const author = who(comment.user)
    const number = Number(issue.number) || Number(pull.number) || 0
    const onPull = event === 'pull_request_review_comment' || !!issue.pull_request
    return {
      row: 'comment', thread: `${onPull ? 'pr' : 'issue'}#${number}`, label: `${onPull ? 'PR' : 'Issue'} #${number}`, number,
      text: str(comment.body),
      actor: author.login, actorName: author.name, human: author.human, at,
    }
  }

  if (event === 'workflow_run' && action === 'completed') {
    const run = record(payload.workflow_run)
    const repository = record(payload.repository)
    const branch = str(run.head_branch)
    const conclusion = str(run.conclusion)
    // Only the default branch, and only a run that did not pass: the Source's own judgement about what is worth reading.
    if (branch !== str(repository.default_branch) || conclusion === 'success' || conclusion === 'cancelled' || !conclusion) return undefined
    const author = who(run.actor)
    return {
      row: 'ci', thread: `ci#${branch}`, label: `CI · ${branch}`,
      text: `CI ${conclusion} on ${branch}: ${str(run.name) || 'workflow'}${run.html_url ? `\n${str(run.html_url)}` : ''}`,
      actor: author.login, actorName: author.name, human: false, at,
    }
  }

  return undefined
}

export const githubSource: SourceKind = {
  id: 'github',
  title: { zh: 'GitHub', en: 'GitHub' },
  description: {
    zh: '把 Issue、PR、评论与默认分支 CI 作为入口，结果以评论回复到原处。需要一份仓库 token 才能写回。',
    en: 'Issues, pull requests, comments and default-branch CI as inputs; results go back as a comment. Needs a repo token to write.',
  },
  fields: [
    { key: 'repo', label: { zh: '仓库', en: 'Repository' }, type: 'text', placeholder: 'owner/name' },
    { key: 'agent', label: { zh: '智能体句柄', en: 'Agent handle' }, type: 'text', placeholder: 'superagent',
      hint: { zh: '消息里 @ 到它才算点名', en: 'A message is addressed when it mentions this handle' } },
    { key: 'token', label: { zh: 'Token', en: 'Token' }, type: 'text', secret: true, advanced: true,
      hint: { zh: '只用于发评论；留空则回复进入等待', en: 'Only used to post comments; empty means replies wait' } },
    { key: 'webhookSecret', label: { zh: 'Webhook 密钥', en: 'Webhook secret' }, type: 'text', secret: true, advanced: true,
      hint: { zh: '设置后，每个事件都必须带合法的 X-Hub-Signature-256', en: 'When set, every event must carry a valid X-Hub-Signature-256' } },
    { key: 'apiBase', label: { zh: 'API 地址', en: 'API base' }, type: 'text', advanced: true, placeholder: 'https://api.github.com' },
    { key: 'rows', label: { zh: '入口', en: 'Entry points' }, type: 'rows', rows: [
      { key: 'issue', label: { zh: '新 Issue', en: 'New issue' }, type: 'switch' },
      { key: 'pr', label: { zh: '新 PR', en: 'New pull request' }, type: 'switch' },
      { key: 'comment', label: { zh: '评论', en: 'Comments' }, type: 'switch' },
      { key: 'ci', label: { zh: '默认分支 CI', en: 'Default-branch CI' }, type: 'switch' },
    ] },
  ],
  // Starts switched off with a placeholder repository: the four entry points are already the rows a policy must admit,
  // so enabling it is one field and one switch, not code.
  defaults: () => ({
    enabled: false,
    config: {
      kind: 'github', repo: 'owner/name', agent: 'superagent', token: '', webhookSecret: '', apiBase: 'https://api.github.com',
      rows: { issue: true, pr: true, comment: true, ci: true },
    },
  }),
  validate,
  scopes: config => {
    const rows = asConfig(config).rows
    return ROWS.map(row => ({ id: row.id, label: row.label, observed: !!rows[row.id] }))
  },
  scope(config, trigger): ScopeResult {
    const row = trigger.meta?.scope
    const found = ROWS.find(candidate => candidate.id === row)
    if (!found) return { listened: false, reason: 'noSuchRow' }
    return { listened: true, observed: !!asConfig(config).rows[found.id], row: found.id }
  },

  /**
   * Take one webhook event in. The GitHub delivery id makes the Trigger id deterministic, so a redelivered webhook is a
   * duplicate rather than a second Ticket — the same rule the intake applies to every Source.
   */
  async ingest(ctx, config, event) {
    const settings = asConfig(config)
    // A configured secret is enforced before parsing anything: an unsigned or forged event is refused, not half-read.
    if (settings.webhookSecret) {
      if (!event.rawBody) throw new Error('github webhook signature requires the raw request body')
      const signature = str(event.headers['x-hub-signature-256'])
      const expected = `sha256=${createHmac('sha256', settings.webhookSecret).update(event.rawBody).digest('hex')}`
      const actual = Buffer.from(signature)
      const wanted = Buffer.from(expected)
      if (actual.length !== wanted.length || !timingSafeEqual(actual, wanted)) throw new Error('github webhook signature is invalid')
    }
    // A webhook from another repository is not this instance's event, even if it reached the endpoint.
    const repository = str(record(event.payload.repository).full_name)
    if (repository && repository.toLowerCase() !== settings.repo.toLowerCase()) return 'ignored'
    const incoming = read(str(event.headers['x-github-event']), event.payload)
    if (!incoming) return 'ignored'
    if (!settings.rows[incoming.row]) return 'ignored'
    const delivery = str(event.headers['x-github-delivery'])
    // Without GitHub's delivery id a redelivery cannot be recognised; inventing a time-based key would create a ticket on
    // every retry. Fail closed instead of pretending the event is unique.
    if (!delivery) return 'ignored'
    const mentioned = new RegExp(`@${settings.agent}(?![\\w.-])`).test(incoming.text)
    return ctx.receive({
      id: `${ctx.id}-${delivery}`,
      source: ctx.id,
      threads: [{ source: ctx.id, id: incoming.thread }],
      actor: { source: ctx.id, id: incoming.actor },
      human: incoming.human,
      ...mentioned ? { addressed: 'mention' as const } : {},
      at: incoming.at,
      text: incoming.text,
      channel: {
        source: ctx.id, thread: incoming.thread,
        address: { repo: settings.repo, number: String(incoming.number ?? ''), row: incoming.row },
      },
      meta: {
        scope: incoming.row, observed: true, thread: incoming.thread, label: incoming.label,
        actorName: incoming.actorName,
      },
    })
  },

  /** Post the reply as a comment on the issue or pull request the Ticket came from. A CI Thread takes no comment. */
  async send(ctx, config, message) {
    const settings = asConfig(config)
    const match = /^(issue|pr)#(\d+)$/.exec(message.channel.thread)
    if (!match) return 'gone'
    if (!settings.token) return 'waiting'
    const path = `${settings.apiBase}/repos/${settings.repo}/issues/${match[2]}`
    const headers = {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${settings.token}`,
      'x-github-api-version': '2022-11-28',
    }
    // A retry after a timeout may follow a POST GitHub already accepted: the marker makes that visible before posting again.
    const marker = `<!-- dsh-superagent:${message.id} -->`
    try {
      // Read every page: a busy issue can have more than the first hundred comments, and the marker may be on any page.
      // The bound keeps a provider that ignores `page` from looping forever; a marker beyond it is safer to wait on.
      for (let page = 1; page <= 1000; page++) {
        const listed = await sourceFetch(`${path}/comments?per_page=100&page=${page}`, { headers, signal: ctx.signal })
        if (listed.status === 404 || listed.status === 410) return 'gone'
        if (!listed.ok) return 'waiting'
        const existing = await listed.json() as unknown
        if (!Array.isArray(existing)) return 'waiting'
        if (existing.some(item => {
          const body = item && typeof item === 'object' && 'body' in item ? item.body : undefined
          return typeof body === 'string' && body.includes(marker)
        })) return 'sent'
        if (existing.length < 100) break
        if (page === 1000) return 'waiting'
      }

      const response = await sourceFetch(`${path}/comments`, {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        signal: ctx.signal,
        body: JSON.stringify({ body: `${message.text}\n\n${marker}` }),
      })
      if (response.status === 404 || response.status === 410) return 'gone'
      return response.ok ? 'sent' : 'waiting'
    } catch {
      // An unreachable API is a passing failure: the Outbox retries with backoff and the receipt keeps the reason.
      return 'waiting'
    }
  },
}
