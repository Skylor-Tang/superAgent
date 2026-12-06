/**
 * The entry point: read the machine settings, start the Runtime, and serve the panel and its API on loopback.
 *
 * There is one process and one panel, with one isolated Runtime per watched project. That is the whole deployment story;
 * the interesting part of this system is its rules, not its infrastructure.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ProjectHost } from './host.ts'
import { authorized, basicAuthFromEnv, webhookAllowed } from './auth.ts'
import { serveStatic } from './static.ts'

const here = dirname(fileURLToPath(import.meta.url))
const stateDir = process.env.SUPERAGENT_STATE_DIR ?? join(process.cwd(), '.superagent')
const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 8787)
const webRoot = process.env.SUPERAGENT_WEB_ROOT ?? join(here, '..', '..', 'dist', 'web')

const projectHost = new ProjectHost({ baseStateDir: stateDir })
const api = projectHost.handle()
const auth = basicAuthFromEnv()
const webhookToken = process.env.SUPERAGENT_WEBHOOK_TOKEN

const deny = (response: ServerResponse): void => {
  response.writeHead(401, {
    'www-authenticate': 'Basic realm="superagent", charset="UTF-8"',
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
  })
  response.end('Authentication required')
}

const server = createServer((request: IncomingMessage, response: ServerResponse) => {
  // The health check is deliberately open: Docker probes it without credentials. Everything else is protected.
  if (auth && request.url?.split('?')[0] !== '/api/healthz' && !webhookAllowed(request, webhookToken) && !authorized(request, auth)) {
    deny(response)
    return
  }
  void (async () => {
    if (await api(request, response)) return
    serveStatic(webRoot, request, response)
  })()
})

await projectHost.start()
server.on('error', (error: NodeJS.ErrnoException) => {
  const detail = error.code === 'EADDRINUSE'
    ? `port ${port} is already in use`
    : error.code === 'EACCES' ? `permission denied binding ${host}:${port}` : error.message
  console.error(`superagent: cannot listen on ${host}:${port} — ${detail}`)
  process.exit(1)
})
server.listen(port, host, () => {
  const projects = projectHost.list().projects
  console.log(`superagent · state ${stateDir}`)
  console.log(`panel   http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`)
  console.log(`projects ${projects.length}${projects.length > 1 ? ` (${projects.map(project => project.name).join(', ')})` : ''}`)
  console.log(`auth    ${auth ? `basic (${auth.user})` : 'off · loopback only'}`)
})

let shuttingDown = false
const shutdown = async (signal: string) => {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`\n${signal}: stopping`)
  // A worker or effect that never settles must not turn a stop into an unbounded hang. The container gets 30 seconds;
  // leave a few seconds for SQLite to flush before the supervisor's hard stop.
  const force = setTimeout(() => {
    console.error('superagent: shutdown timed out; exiting')
    process.exit(1)
  }, 15_000)
  force.unref()
  let code = 0
  try {
    server.close()
    server.closeAllConnections()
    await projectHost.stop()
  } catch (error) {
    code = 1
    console.error('superagent: shutdown failed:', error instanceof Error ? error.message : error)
  } finally {
    clearTimeout(force)
    process.exit(code)
  }
}
process.on('SIGINT', () => { void shutdown('SIGINT') })
process.on('SIGTERM', () => { void shutdown('SIGTERM') })
