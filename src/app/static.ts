/** Serve the built panel, with an SPA fallback, and nothing else. */
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
} as const

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
}

/** Answer a static request from `root`, falling back to `index.html` for a client-side route. */
export function serveStatic(root: string, request: IncomingMessage, response: ServerResponse): void {
  const url = new URL(request.url ?? '/', 'http://localhost')
  let decoded: string
  try { decoded = decodeURIComponent(url.pathname) } catch {
    response.writeHead(400, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' })
    response.end('Malformed URL encoding')
    return
  }
  const path = normalize(decoded).replace(/^(\.\.[/\\])+/, '')
  const file = resolve(root, `.${path}`)
  const rootPath = resolve(root)
  // A prefix check without the separator would accept a sibling directory such as `<root>2`.
  const inside = file === rootPath || file.startsWith(`${rootPath}${sep}`)
  const target = inside && existsSync(file) && statSync(file).isFile() ? file : join(root, 'index.html')
  if (!existsSync(target)) {
    response.writeHead(503, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' })
    response.end('The panel is not built yet. Run `npm run web:build`, or `npm run web:dev` for the dev server.')
    return
  }
  response.writeHead(200, {
    ...SECURITY_HEADERS,
    'content-type': TYPES[extname(target)] ?? 'application/octet-stream',
    'cache-control': target.endsWith('index.html') ? 'no-store' : 'public, max-age=300',
  })
  createReadStream(target).pipe(response)
}
