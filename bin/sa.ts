#!/usr/bin/env node
import { writeFileSync } from 'node:fs'
import { basicAuthFromEnv, basicAuthHeader } from '../src/app/auth.ts'
/**
 * `sa` — the panel's commands as a terminal, so a supervisor never has to write curl.
 *
 * A thin wrapper over the HTTP API in `src/app/http.ts`: no state, no caching, no second source of truth. Every command
 * prints what the panel would show for the same click, and `--json` prints the API's own payload for piping.
 *
 * The point of it is the loop the panel is for: `sa say` → `sa decisions` → `sa ticket <id>` → `sa answer` → done. If a
 * command makes a person open a browser to finish the thought, it belongs here instead.
 */
const argv = process.argv.slice(2)
const base = (process.env.SUPERAGENT_URL ?? 'http://127.0.0.1:8787').replace(/\/+$/, '')

interface Parsed {
  command: string
  rest: string[]
  flag: (name: string) => string | undefined
  has: (name: string) => boolean
}

/** Flags that are switches: they never take the next word as a value, so `sa say --mention "…"` keeps its message. */
const SWITCHES = new Set(['mention', 'direct', 'bot', 'json', 'help', 'all'])

/** `sa say --room general --mention "…"`: `--name` takes the next word as its value, a bare `--name` is a switch. */
const parse = (args: string[]): Parsed => {
  const positional: string[] = []
  const flags = new Map<string, string | true>()
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (!arg.startsWith('--')) { positional.push(arg); continue }
    const name = arg.slice(2)
    const next = args[index + 1]
    if (!SWITCHES.has(name) && next && !next.startsWith('--')) { flags.set(name, next); index++ } else flags.set(name, true)
  }
  const [command = 'status', ...rest] = positional
  return {
    command, rest,
    flag: name => { const value = flags.get(name); return typeof value === 'string' ? value : undefined },
    has: name => flags.has(name),
  }
}

const json = argv.includes('--json')
const parsed = parse(argv.filter(arg => arg !== '--json'))
const project = parsed.flag('project') ?? process.env.SUPERAGENT_PROJECT
const scoped = (path: string): string => {
  if (!project || path.startsWith('/api/projects') || path === '/api/healthz') return path
  const [basePath, query = ''] = path.split('?')
  const search = new URLSearchParams(query)
  search.set('project', project)
  return `${basePath}?${search.toString()}`
}
const auth = basicAuthFromEnv()
const authHeader: Record<string, string> = auth ? { authorization: basicAuthHeader(auth) } : {}

interface Failure { error?: string; message?: string }

const call = async (method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> => {
  const response = await fetch(`${base}${scoped(path)}`, {
    method,
    headers: { ...authHeader, ...body === undefined ? {} : { 'content-type': 'application/json' } },
    ...body === undefined ? {} : { body: JSON.stringify(body) },
  })
  const text = await response.text()
  let payload: unknown = undefined
  try { payload = text ? JSON.parse(text) : undefined } catch { payload = text }
  if (!response.ok) {
    const failure = (payload ?? {}) as Failure
    throw new Error(`${response.status} ${failure.error ?? failure.message ?? text.slice(0, 300)}`)
  }
  return payload
}

const out = (payload: unknown, render: (value: never) => string): void => {
  if (json) { console.log(JSON.stringify(payload, null, 2)); return }
  console.log(render(payload as never))
}

const words = (rest: string[]): string => rest.join(' ').trim()
const need = (value: string | undefined, what: string): string => {
  if (!value) throw new Error(`missing ${what}`)
  return value
}

/** Trim a value to `width` cells, so one long summary does not reflow the list. */
const fit = (value: string | undefined, width: number): string => {
  const text = value ?? ''
  return text.length <= width ? text.padEnd(width) : `${text.slice(0, width - 1)}…`
}

interface State {
  policyVersion: string; mode: string; paused: boolean; judge: { name: string; detail: string }
  problems: number; pendingEffects: number
  workers: { active: number; max: number }
}

interface Row {
  id: string; title: string; strength: string; retryable: boolean
  stage: { stage: string; action: string }
  report?: { state: string; summary: string }
  question?: string
  ended?: { at: string; outcome: string }
  thread?: string
}

interface Detail extends Row {
  createdAt: string; updatedAt: string
  mandate: { strength: string; scope: string; basis: { rules?: string[]; via?: string } }
  inputs?: { kind: string; at: string; text?: string; undelivered?: boolean }[]
  assignments?: { state: string; startedAt?: string; endedAt?: string; report?: { state: string; summary: string } }[]
  ended?: { at: string; by: string; outcome: string; reason?: string }
}

const renderTicket = (row: Row): string => {
  const stage = `${row.stage.stage}/${row.stage.action}`
  const tail = row.ended ? `ended:${row.ended.outcome}` : row.report?.state ?? ''
  return `${fit(row.id, 26)} ${fit(row.stage.stage, 8)} ${fit(stage, 20)} ${fit(tail, 10)} ${row.title}`
}

const commands: Record<string, () => Promise<void>> = {
  async projects() {
    const payload = await call('GET', '/api/projects') as {
      defaultId: string
      projects: { id: string; name: string; root: string; needsPerson: number; problems: number; open: number }[]
    }
    out(payload, (value: typeof payload) => [
      `default ${value.defaultId}`,
      ...value.projects.map(project => `${fit(project.id, 16)} ${fit(project.name, 24)} needs ${project.needsPerson} open ${project.open} problems ${project.problems}  ${project.root}`),
    ].join('\n'))
  },

  async status() {
    const state = await call('GET', '/api/state') as State
    out(state, (value: State) => [
      `policy   ${value.policyVersion}  mode ${value.mode}  paused ${value.paused ? 'yes' : 'no'}  judge ${value.judge.name}`,
      `workers  ${value.workers.active}/${value.workers.max}   problems ${value.problems}   pending effects ${value.pendingEffects}`,
    ].join('\n'))
  },

  async health() {
    const rows = await call('GET', '/api/health') as
      { id: string; owner: string; state: string; failures: number; message?: string; at?: string }[]
    type Row = typeof rows[number]
    const line = (row: Row): string => `${row.state === 'ok' ? 'ok  ' : 'FAIL'} ${fit(row.id, 16)} ${fit(row.owner, 22)} ` +
      `${row.failures ? `x${row.failures} ` : ''}${row.message ?? ''}`
    out(rows, (value: Row[]) => value.length ? value.map(line).join('\n') : 'nothing reported')
  },

  async tickets() {
    const filter = parsed.flag('filter') ?? 'open'
    const payload = await call('GET', `/api/tickets?filter=${encodeURIComponent(filter)}`) as { items: Row[]; total: number }
    out(payload, (value: { items: Row[]; total: number }) =>
      [`${value.total} ticket(s), filter ${filter}`, ...value.items.map(renderTicket)].join('\n'))
  },

  async ticket() {
    const id = need(parsed.rest[0], 'a ticket id')
    const detail = await call('GET', `/api/tickets/${encodeURIComponent(id)}`) as Detail
    out(detail, (value: Detail) => {
      const lines = [
        `${value.id}  ${value.title}`,
        `stage     ${value.stage.stage}/${value.stage.action}${value.ended ? `  ended ${value.ended.outcome} (${value.ended.at})` : ''}`,
        `mandate   ${value.mandate.strength}  scope: ${value.mandate.scope}`,
        `rules     ${value.mandate.basis.rules?.join(', ') || '(none)'}   via ${value.mandate.basis.via ?? '?'}`,
        `report    ${value.report ? `${value.report.state} — ${value.report.summary}` : '(none)'}`,
      ]
      if (value.question) lines.push(`question  ${value.question}`)
      if (value.assignments?.length) {
        lines.push('assignments')
        for (const item of value.assignments) {
          lines.push(`  ${fit(item.state, 9)} ${fit(item.startedAt ?? '', 24)} ${fit(item.endedAt ?? 'running', 24)} ${item.report?.summary ?? ''}`)
        }
      }
      if (value.inputs?.length) {
        lines.push('inputs')
        for (const item of value.inputs) {
          lines.push(`  ${fit(item.kind, 14)} ${fit(item.at, 24)} ${item.undelivered ? 'undelivered ' : ''}${(item.text ?? '').slice(0, 90)}`)
        }
      }
      return lines.join('\n')
    })
  },

  async decisions() {
    const filter = parsed.flag('filter') ?? 'all'
    const payload = await call('GET', `/api/decisions?filter=${encodeURIComponent(filter)}`) as
      { items: { id: string; at: string; kind: string; threadLabel: string; reason: string; ticketId?: string }[]; total: number }
    out(payload, (value: typeof payload) => [
      `${value.total} decision(s), filter ${filter}`,
      ...value.items.map(row => `${fit(row.at, 24)} ${fit(row.kind, 10)} ${fit(row.threadLabel, 18)} ${row.reason.slice(0, 70)}${row.ticketId ? `  → ${row.ticketId}` : ''}`),
    ].join('\n'))
  },

  async threads() {
    const filter = parsed.flag('filter') ?? 'all'
    const payload = await call('GET', `/api/threads?filter=${encodeURIComponent(filter)}`) as
      { items: { key: string; label: string; subscriptions: number; pending: number; evaluating: boolean; triggers24h: number }[]; total: number }
    out(payload, (value: typeof payload) => [
      `${value.total} thread(s), filter ${filter}`,
      ...value.items.map(row => `${fit(row.key, 32)} ${fit(row.label, 16)} subs ${row.subscriptions}  pending ${row.pending}  ` +
        `${row.evaluating ? 'evaluating ' : ''}24h ${row.triggers24h}`),
    ].join('\n'))
  },

  async say() {
    const text = need(words(parsed.rest) || parsed.flag('text'), 'a message, e.g. sa say --mention "@agent fix the typo"')
    const source = parsed.flag('source') ?? 'forum'
    const result = await call('POST', `/api/sources/${encodeURIComponent(source)}/posts`, {
      room: parsed.flag('room') ?? 'general',
      actor: parsed.flag('sender') ?? 'mei',
      actorName: parsed.flag('name') ?? parsed.flag('sender') ?? 'Mei',
      text,
      human: !parsed.has('bot'),
      ...parsed.has('mention') ? { addressed: 'mention' } : {},
      ...parsed.has('direct') ? { addressed: 'direct' } : {},
    })
    out(result, (value: { id?: string; stored?: string; filtered?: unknown }) =>
      `posted ${value.stored ?? value.id ?? 'ok'}${value.filtered ? ` (filtered: ${JSON.stringify(value.filtered)})` : ''}`)
  },

  async stop() {
    const id = need(parsed.rest[0], 'a ticket id')
    const result = await call('POST', `/api/tickets/${encodeURIComponent(id)}/stop`, { reason: parsed.flag('reason') ?? 'stopped from the CLI' })
    out(result, (value: { id: string; ended?: unknown }) => `stopped ${value.id}${value.ended ? ' (ended)' : ''}`)
  },

  async retry() {
    const id = need(parsed.rest[0], 'a ticket id')
    const result = await call('POST', `/api/tickets/${encodeURIComponent(id)}/retry`)
    out(result, (value: { id: string }) => `retrying ${value.id}`)
  },

  async answer() {
    const id = need(parsed.rest[0], 'a ticket id')
    const text = need(words(parsed.rest.slice(1)), 'an answer')
    const result = await call('POST', `/api/tickets/${encodeURIComponent(id)}/reply`, { purpose: 'answer', text })
    out(result, (value: { id: string }) => `answered ${id} as ${value.id}`)
  },

  async note() {
    const id = need(parsed.rest[0], 'a ticket id')
    const text = need(words(parsed.rest.slice(1)), 'a note')
    const result = await call('POST', `/api/tickets/${encodeURIComponent(id)}/note`, { text })
    out(result, (value: Row) => `noted ${value.id}`)
  },

  async mode() {
    const want = parsed.rest[0]
    if (want !== 'auto' && want !== 'observe') throw new Error(`mode takes auto or observe, not ${want ?? '(nothing)'}`)
    const current = await call('GET', '/api/settings') as { revision: number; settings: { eval: Record<string, unknown> } }
    const result = await call('POST', '/api/settings/eval', {
      revision: current.revision,
      value: { ...current.settings.eval, mode: want },
    })
    out(result, (value: { policyVersion: string; revision: number }) =>
      `mode ${want}  policy ${value.policyVersion}  revision ${value.revision}`)
  },

  async pause() {
    const paused = parsed.rest[0] !== 'off'
    const result = await call('POST', '/api/pause', { paused })
    out(result, (value: { paused: boolean }) => `paused ${value.paused ? 'on' : 'off'}`)
  },

  async search() {
    const query = need(parsed.flag('q') ?? words(parsed.rest), 'a query')
    const payload = await call('GET', `/api/search?q=${encodeURIComponent(query)}`)
    out(payload, (value: unknown) => JSON.stringify(value, null, 2))
  },

  async result() {
    const id = need(parsed.rest[0], 'a ticket id')
    const payload = await call('GET', `/api/tickets/${encodeURIComponent(id)}/result`) as { text: string }
    if (json) { console.log(JSON.stringify(payload, null, 2)); return }
    process.stdout.write(payload.text)
  },

  async log() {
    const id = need(parsed.rest[0], 'a ticket id')
    const payload = await call('GET', `/api/tickets/${encodeURIComponent(id)}/log`) as { text: string }
    if (json) { console.log(JSON.stringify(payload, null, 2)); return }
    process.stdout.write(payload.text)
  },

  async backup() {
    const file = parsed.rest[0] ?? `superagent-backup-${new Date().toISOString().slice(0, 10)}.sqlite`
    const response = await fetch(`${base}${scoped('/api/backup')}`, { headers: authHeader })
    if (!response.ok) throw new Error(`${response.status} ${(await response.text()).slice(0, 300)}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    writeFileSync(file, bytes)
    console.log(`wrote ${file} (${bytes.length} bytes)`)
  },

  async prune() {
    const days = Number(parsed.flag('days') ?? 30)
    const result = await call('POST', '/api/maintenance/prune-receipts', { days }) as { deleted: number; before: string }
    out(result, (value: { deleted: number; before: string }) => `pruned ${value.deleted} receipt(s) before ${value.before}`)
  },

  async 'test-llm'() {
    const role = parsed.rest[0] ?? 'judge'
    if (role !== 'judge' && role !== 'worker') throw new Error('test-llm takes judge or worker')
    const result = await call('POST', '/api/llm/test', { role }) as { ok: boolean; model: string; from: string; latencyMs?: number; error?: string }
    if (json) console.log(JSON.stringify(result, null, 2))
    else console.log(result.ok
      ? `ok  ${result.model}  ${result.from}  ${result.latencyMs ?? 0} ms`
      : `FAIL ${result.model}  ${result.from}\n${result.error ?? 'unknown provider error'}`)
    if (!result.ok) process.exitCode = 1
  },
}

const help = `sa — superagent from the terminal. API at ${base} (SUPERAGENT_URL to change it).

  sa projects                   projects watched by this desk
  sa status                     policy, mode, workers, problems
  sa health                     every health claim, ok or failing
  sa tickets [--filter open|person|ended]
  sa ticket <id>                one Ticket: stage, mandate, assignments, inputs
  sa decisions [--filter accept|ignore|stop|unavailable]
  sa threads [--filter new|evaluating|subscribed]
  sa say [--sender mei] [--room general] [--mention] <text>
  sa stop <id> [--reason "…"]
  sa retry <id>
  sa answer <id> <text>
  sa note <id> <text>
  sa pause [on|off]
  sa mode auto|observe
  sa search <query>
  sa result <id>                print the ticket's RESULT.md
  sa log <id>                   print the last worker.log
  sa backup [file]              write a consistent SQLite snapshot
  sa prune [--days 30]          delete settled receipts older than the window
  sa test-llm [judge|worker]    one round trip to the saved endpoint

  --project <id>                read or change one project (default: SUPERAGENT_PROJECT or the first)
  --json                        print the API's payload instead of the panel's lines
  SUPERAGENT_AUTH_USER/PASSWORD are sent as Basic auth when set`

try {
  const run = commands[parsed.command]
  if (!run) {
    console.log(help)
    process.exit(parsed.command === 'help' || parsed.command === '--help' ? 0 : 1)
  }
  await run()
} catch (error) {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('fetch failed') || message.includes('ECONNREFUSED')) {
    console.error(`sa: cannot reach ${base} — is the server running? (npm start)`)
  } else {
    console.error(`sa: ${message}`)
  }
  process.exit(1)
}
