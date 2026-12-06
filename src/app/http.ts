/**
 * The management API: the panel's only way in.
 *
 * It is the same surface the original exposes, with the same discipline: same-origin and loopback only, one status code per
 * kind of failure, a body limit, and commands that answer with the record they changed so the panel never guesses.
 */
import { createReadStream, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStateArchive } from './archive.ts'
import type { IncomingMessage, IncomingHttpHeaders, ServerResponse } from 'node:http'
import { UserError } from '../core/errors.ts'
import type { Runtime } from './runtime.ts'
import { createViews, type Views } from './views.ts'
import type { SettingsBlock } from './policy.ts'
import type { ProjectAdmin, ProjectsView, ProjectSummary, RoutedEvent } from './projects.ts'
import type { RouterView } from './router-monitor.ts'
import type { ConversationsView } from './conversations.ts'
import { RevisionConflict } from './settings.ts'
import { LIMITS } from './limits.ts'
import type { Decision, Ticket } from '../core/model.ts'
import type { Reply } from '../core/replies.ts'

/**
 * Everything the API can answer with. Named rather than `unknown`, so a route that invents a new shape has to say so
 * here instead of quietly changing the contract the panel reads.
 */
type ApiResult = ReturnType<Views[keyof Views]>
  | { paused: boolean } | { queued: boolean } | { dropped: boolean } | { asked: boolean } | { retried: boolean }
  | { revision: number; policyVersion: string } | { triggerId: string } | { ok: true }
  | { deleted: number; before: string }
  | { received: 'stored' | 'duplicate' | 'filtered' | 'ignored' }
  | { ok: boolean; model: string; from: 'panel' | 'env'; latencyMs?: number; error?: string }
  | { closed: boolean; outcome: 'merged' | 'closed' }
  | Decision | Ticket | Reply | { text: string } | void
  | ProjectsView | ProjectSummary | RoutedEvent | RouterView | ConversationsView

const MAX_BODY = 256 * 1024
/** The panel is self-contained; these headers keep a local control surface from becoming an injection or framing target. */
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
} as const

class HttpError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export const json = (response: ServerResponse, status: number, body: ApiResult | { error: string; code?: string }): void => {
  const text = JSON.stringify(body)
  response.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  response.end(text)
}

/** Read a ticket-owned artifact from the executor's recorded directory; never from a path in the URL. */
const ticketArtifact = (runtime: Runtime, id: string, name: 'RESULT.md' | 'worker.log'): string => {
  const ticket = runtime.store.tickets.get(id)
  if (!ticket?.execution) throw new HttpError(404, 'Unknown ticket or no execution directory')
  try {
    return readFileSync(join(ticket.execution.directory, name), 'utf8').slice(0, 256 * 1024)
  } catch {
    throw new HttpError(404, `This ticket has no ${name} yet`)
  }
}

const readBody = async (request: IncomingMessage): Promise<{ body: Record<string, unknown>; raw: string }> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'Request body is too large')
    chunks.push(chunk as Buffer)
  }
  if (!chunks.length) return { body: {}, raw: '' }
  const raw = Buffer.concat(chunks).toString('utf8')
  try {
    const value = JSON.parse(raw) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    return { body: value as Record<string, unknown>, raw }
  } catch {
    throw new HttpError(400, 'Request body must be a JSON object')
  }
}

/**
 * Whether a `Host` header names this machine or a host a deployment explicitly allowed.
 *
 * A missing Host is treated as local, as before. IPv6 addresses are bracketed by HTTP, so `[::1]:8787` must not be
 * split at the first colon the way an IPv4 host is.
 */
export const hostAllowed = (value: string | undefined, allowedHosts: ReadonlySet<string>): boolean => {
  const host = (value ?? '').trim().toLowerCase()
  // HTTP/1.1 requires Host. Treating a missing one as local let an HTTP/1.0 client past the loopback check when the
  // process was deliberately bound beyond loopback.
  if (!host) return false
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!
  const local = name === '127.0.0.1' || name === 'localhost' || name === '::1' || name === '[::1]'
  return local || allowedHosts.has(host) || allowedHosts.has(name)
}

/** Refuse anything that is not same-origin on this machine or on a configured proxy host. */
const guard = (request: IncomingMessage, allowedHosts: ReadonlySet<string>): void => {
  if (!hostAllowed(request.headers.host, allowedHosts)) throw new HttpError(403, 'This API answers only on loopback or an allowed host')
  const origin = request.headers.origin
  if (!origin) return
  let originHost: string
  try {
    originHost = new URL(origin).host
  } catch {
    throw new HttpError(403, 'The Origin header is not a URL')
  }
  if (originHost !== request.headers.host) throw new HttpError(403, 'Cross-origin requests are refused')
}

const str = (value: unknown, field: string, max = 4000): string => {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} is required`)
  if (value.length > max) throw new HttpError(400, `${field} is longer than ${max} characters`)
  return value
}

const optionalStr = (value: unknown, max = 4000): string | undefined =>
  typeof value === 'string' && value.length <= max ? value : undefined

/** One API handler; a project host composes several and picks one per request. */
export type ApiHandler = (request: IncomingMessage, response: ServerResponse) => Promise<boolean>

/** Route the panel's calls. Commands go through the Engine's role interfaces, never through the repositories. */
export function createApi(runtime: Runtime, projects?: ProjectAdmin): ApiHandler {
  const views: Views = createViews(runtime)
  const engine = runtime.engine

  const post = async (path: string, body: Record<string, unknown>, raw: IncomingHttpHeaders, rawBody: string): Promise<ApiResult> => {
    /** Header names lowercased, and a repeated header collapsed to its first value: what a kind's `ingest` expects. */
    const headers: Record<string, string | undefined> = {}
    for (const [key, value] of Object.entries(raw)) headers[key.toLowerCase()] = Array.isArray(value) ? value[0] : value
    const routes: [RegExp, (match: RegExpMatchArray) => ApiResult | Promise<ApiResult>][] = [
      [/^\/api\/router\/([^/]+)\/events$/, async match => {
        if (!projects) throw new HttpError(404, 'The project router is not available')
        try {
          return await projects.route(decodeURIComponent(match[1]!), { payload: body, headers, ...rawBody ? { rawBody } : {} },
            headers['x-superagent-project'])
        } catch (error) {
          if (error instanceof HttpError || error instanceof UserError) throw error
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
      }],
      [/^\/api\/projects$/, async () => {
        if (!projects) throw new HttpError(404, 'Project management is not available')
        try {
          return await projects.create({
            name: str(body.name, 'name', 80),
            root: str(body.root, 'root', 2000),
          })
        } catch (error) {
          if (error instanceof HttpError || error instanceof UserError) throw error
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
      }],
      [/^\/api\/projects\/([^/]+)$/, async match => {
        if (!projects) throw new HttpError(404, 'Project management is not available')
        const id = decodeURIComponent(match[1]!)
        try {
          return await projects.update(id, {
            ...body.name === undefined ? {} : { name: str(body.name, 'name', 80) },
            ...body.root === undefined ? {} : { root: str(body.root, 'root', 2000) },
          })
        } catch (error) {
          if (error instanceof HttpError || error instanceof UserError) throw error
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
      }],
      [/^\/api\/pause$/, () => {
        const paused = !!body.paused
        runtime.settings.pause(paused)
        runtime.passes.wake()
        return { paused }
      }],
      [/^\/api\/sources\/([^/]+)\/events$/, async match => {
        const sourceId = decodeURIComponent(match[1]!)
        if (!runtime.registry.instance(sourceId)) throw new HttpError(404, `Unknown Source ${sourceId}`)
        try {
          const received = await runtime.registry.ingest(sourceId, { payload: body, headers, rawBody })
          // An event is the moment to run the clock, so the candidate appears without waiting for the timer.
          runtime.passes.wake()
          return { received }
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
      }],
      [/^\/api\/sources\/([^/]+)\/posts$/, async match => {
        const sourceId = decodeURIComponent(match[1]!)
        if (!runtime.registry.instance(sourceId)) throw new HttpError(404, `Unknown Source ${sourceId}`)
        try {
          const result = await runtime.registry.post(sourceId, {
            scope: str(body.room, 'room', 60),
            ...optionalStr(body.topic, 80) ? { topic: String(body.topic) } : {},
            actor: str(body.actor, 'actor', 200),
            ...body.actorName ? { actorName: String(body.actorName) } : {},
            ...optionalStr(body.id, 200) ? { id: String(body.id) } : {},
            text: str(body.text, 'text', LIMITS.chatMessage),
            human: body.human !== false,
            ...body.addressed === 'mention' || body.addressed === 'direct' ? { addressed: body.addressed } : {},
          })
          // A person writing is the moment to run the clock, so the panel shows the candidate without waiting for the timer.
          runtime.passes.wake()
          return result
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
      }],
      [/^\/api\/decisions\/([^/]+)\/dismiss$/, match => engine.dismiss(decodeURIComponent(match[1]!))],
      [/^\/api\/triggers\/([^/]+)\/reevaluate$/, match => {
        const queued = engine.reevaluate(decodeURIComponent(match[1]!))
        runtime.passes.wake()
        return { queued }
      }],
      [/^\/api\/threads\/([^/]+)\/close$/, match => {
        const thread = decodeURIComponent(match[1]!)
        const source = thread.split(':')[0] ?? ''
        if (!runtime.registry.instance(source)) throw new HttpError(404, `Unknown Source ${source}`)
        const outcome = body.outcome === 'closed' ? 'closed' : 'merged'
        try { runtime.registry.close(source, thread.slice(source.length + 1), outcome) } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
        runtime.passes.wake()
        return { closed: true, outcome }
      }],
      [/^\/api\/threads\/([^/]+)\/unsubscribe$/, match => {
        const dropped = engine.unsubscribe(decodeURIComponent(match[1]!))
        runtime.passes.wake()
        return { dropped }
      }],
      [/^\/api\/tickets\/([^/]+)\/stop$/, match => engine.stopTicket(decodeURIComponent(match[1]!), optionalStr(body.reason, 300))],
      [/^\/api\/tickets\/([^/]+)\/retry$/, match => {
        const ticket = engine.retryTicket(decodeURIComponent(match[1]!))
        runtime.passes.wake()
        return ticket
      }],
      [/^\/api\/llm\/test$/, match => {
        const role = str(body.role, 'role', 20)
        if (role !== 'judge' && role !== 'worker') throw new HttpError(400, 'role must be judge or worker')
        return runtime.testLlm(role)
      }],
      [/^\/api\/tickets\/([^/]+)\/status$/, match => ({ asked: engine.requestStatus(decodeURIComponent(match[1]!)) })],
      [/^\/api\/tickets\/([^/]+)\/note$/, match => engine.note(decodeURIComponent(match[1]!), str(body.text, 'text', 2000))],
      [/^\/api\/tickets\/([^/]+)\/answer$/, match => engine.answer(decodeURIComponent(match[1]!), str(body.text, 'text', LIMITS.chatMessage))],
      [/^\/api\/receipts\/([^/]+)\/retry$/, match => ({ retried: runtime.outbox.retry(decodeURIComponent(match[1]!)) })],
      [/^\/api\/tickets\/([^/]+)\/reply$/, match => engine.reply({
        purpose: str(body.purpose, 'purpose', 20) as 'answer' | 'result' | 'attention',
        ticketId: decodeURIComponent(match[1]!),
        text: str(body.text, 'text', LIMITS.chatMessage),
        ...optionalStr(body.triggerId, 200) ? { triggerId: String(body.triggerId) } : {},
      })],
      [/^\/api\/maintenance\/prune-receipts$/, () => {
        const days = Number(body.days)
        if (!Number.isInteger(days) || days < 1 || days > 3650) {
          throw new HttpError(400, 'days must be an integer between 1 and 3650')
        }
        const before = new Date(Date.now() - days * 86_400_000).toISOString()
        return { deleted: runtime.store.pruneReceipts(before), before }
      }],
      [/^\/api\/settings\/([^/]+)$/, match => {
        const block = decodeURIComponent(match[1]!) as SettingsBlock
        const revision = Number(body.revision)
        if (!Number.isInteger(revision)) throw new HttpError(400, 'revision is required')
        let saved: { revision: number }
        try { saved = runtime.settings.save(block, body.value, revision, 'panel') } catch (error) {
          if (error instanceof RevisionConflict) throw error
          throw new HttpError(400, error instanceof Error ? error.message : String(error))
        }
        runtime.passes.wake()
        return { revision: saved.revision, policyVersion: runtime.settings.version() }
      }],
    ]
    for (const [pattern, handler] of routes) {
      const match = path.match(pattern)
      if (match) return handler(match)
    }
    throw new HttpError(404, 'Unknown route')
  }

  const page = (query: URLSearchParams): { limit: number; offset: number } => {
    const rawLimit = Number(query.get('limit') ?? 100)
    const rawOffset = Number(query.get('offset') ?? 0)
    return {
      limit: Number.isInteger(rawLimit) ? Math.min(1000, Math.max(1, rawLimit)) : 100,
      offset: Number.isInteger(rawOffset) ? Math.max(0, rawOffset) : 0,
    }
  }

  const get = (path: string, query: URLSearchParams): ApiResult => {
    if (path === '/api/conversations') {
      if (!projects) throw new HttpError(404, 'The project conversation view is not available')
      const at = page(query)
      return projects.conversations({
        ...query.get('project') ? { project: query.get('project')! } : {},
        ...query.get('source') ? { source: query.get('source')! } : {},
        ...query.get('room') ? { room: query.get('room')! } : {},
        ...query.get('topic') ? { topic: query.get('topic')! } : {},
        ...query.get('before') ? { before: query.get('before')! } : {},
        limit: at.limit,
      })
    }
    if (path === '/api/router') {
      if (!projects) throw new HttpError(404, 'The project router is not available')
      return projects.router()
    }
    if (path === '/api/projects') {
      if (!projects) throw new HttpError(404, 'Project management is not available')
      return projects.list()
    }
    if (path === '/api/state') return views.state()
    if (path === '/api/health') return views.health()
    if (path === '/api/overview') return views.overview()
    if (path === '/api/sources') return views.sources()
    if (path === '/api/threads') { const at = page(query); return views.threads((query.get('filter') ?? 'all') as 'all', at.limit, at.offset) }
    if (path === '/api/decisions') { const at = page(query); return views.decisions((query.get('filter') ?? 'all') as 'all', at.limit, at.offset) }
    const decision = path.match(/^\/api\/decisions\/([^/]+)$/)
    if (decision) {
      const view = views.decision(decodeURIComponent(decision[1]!))
      if (!view) throw new HttpError(404, 'Unknown decision')
      return view
    }
    if (path === '/api/tickets') { const at = page(query); return views.tickets((query.get('filter') ?? 'open') as 'open', at.limit, at.offset) }
    if (path === '/api/settings') return views.settings()
    if (path === '/api/settings/history') return views.history()
    if (path === '/api/search') return views.search(query.get('q') ?? '')

    const conversation = path.match(/^\/api\/sources\/([^/]+)\/conversation$/)
    if (conversation) {
      return views.conversation(decodeURIComponent(conversation[1]!), query.get('room') ?? '', query.get('topic') ?? undefined, query.get('before') ?? undefined)
    }
    const thread = path.match(/^\/api\/threads\/(.+)$/)
    if (thread) {
      const key = decodeURIComponent(thread[1]!)
      const view = views.thread(key, query.get('before') ?? undefined)
      if (!view.ref) throw new HttpError(404, 'Unknown thread')
      return view
    }
    const result = path.match(/^\/api\/tickets\/([^/]+)\/result$/)
    if (result) return { text: ticketArtifact(runtime, decodeURIComponent(result[1]!), 'RESULT.md') }
    const log = path.match(/^\/api\/tickets\/([^/]+)\/log$/)
    if (log) return { text: ticketArtifact(runtime, decodeURIComponent(log[1]!), 'worker.log') }
    const ticket = path.match(/^\/api\/tickets\/([^/]+)$/)
    if (ticket) {
      const view = views.ticket(decodeURIComponent(ticket[1]!))
      if (!view) throw new HttpError(404, 'Unknown ticket')
      return view
    }
    throw new HttpError(404, 'Unknown route')
  }

  /** Handle one API call. Returns false when the path is not the API's, so the static server may take it. */
  return async function handle(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
    let url: URL
    try {
      url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
    } catch {
      // A malformed Host or request target must not take the process down; it is a bad request, not an exception path.
      json(response, 400, { error: 'Malformed request URL' })
      return true
    }
    if (!url.pathname.startsWith('/api/')) return false
    try {
      guard(request, runtime.allowedHosts)
      if (url.pathname === '/api/healthz') { json(response, 200, { ok: true }); return true }
      if (url.pathname === '/api/backup' && request.method === 'GET') {
        if (url.searchParams.get('full') === '1') {
          const archive = await createStateArchive(runtime.stateDir, runtime.store)
          const stream = createReadStream(archive.file)
          response.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'application/gzip',
            'content-disposition': `attachment; filename="superagent-state-${new Date().toISOString().slice(0, 10)}.tar.gz"`,
            'cache-control': 'no-store',
          })
          response.on('close', archive.cleanup)
          stream.on('error', () => { archive.cleanup(); response.destroy() })
          stream.pipe(response)
          return true
        }
        const directory = mkdtempSync(join(tmpdir(), 'superagent-backup-'))
        const file = join(directory, 'superagent.sqlite')
        try {
          runtime.store.backup(file)
          response.writeHead(200, {
            ...SECURITY_HEADERS,
            'content-type': 'application/vnd.sqlite3',
            'content-disposition': `attachment; filename="superagent-${new Date().toISOString().slice(0, 10)}.sqlite"`,
            'cache-control': 'no-store',
          })
          response.end(readFileSync(file))
        } finally {
          rmSync(directory, { recursive: true, force: true })
        }
        return true
      }
      const download = url.pathname.match(/^\/api\/tickets\/([^/]+)\/(result|log)$/)
      if (download && request.method === 'GET' && url.searchParams.get('download') === '1') {
        const name = download[2] === 'result' ? 'RESULT.md' : 'worker.log'
        const text = ticketArtifact(runtime, decodeURIComponent(download[1]!), name)
        response.writeHead(200, {
          ...SECURITY_HEADERS,
          'content-type': 'text/plain; charset=utf-8',
          'content-disposition': `attachment; filename="${name}"`,
          'cache-control': 'no-store',
        })
        response.end(text)
        return true
      }
      if (request.method === 'GET') {
        json(response, 200, get(url.pathname, url.searchParams))
        return true
      }
      if (request.method === 'POST') {
        const parsed = await readBody(request)
        json(response, 200, await post(url.pathname, parsed.body, request.headers, parsed.raw))
        return true
      }
      throw new HttpError(405, 'Only GET and POST are supported')
    } catch (error) {
      if (error instanceof UserError) {
        json(response, error.missing ? 404 : 400, { error: error.message, code: error.code })
        return true
      }
      if (error instanceof RevisionConflict) {
        json(response, 409, { error: error.message, code: 'revisionConflict' })
        return true
      }
      if (error instanceof HttpError) {
        json(response, error.status, { error: error.message })
        return true
      }
      if (error instanceof URIError) {
        json(response, 400, { error: 'Malformed URL encoding' })
        return true
      }
      json(response, 500, { error: error instanceof Error ? error.message : String(error) })
      return true
    }
  }
}
