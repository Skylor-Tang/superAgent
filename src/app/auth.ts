/**
 * Optional HTTP Basic authentication for deployments that expose the panel beyond loopback.
 *
 * The default is still no authentication: a single-user tool on 127.0.0.1 should start without a setup step. Setting
 * `SUPERAGENT_AUTH_PASSWORD` turns protection on for the panel and the management API; `/api/healthz` stays open so a
 * container health check does not need credentials. Credentials travel in the clear over HTTP, so a public deployment
 * still terminates TLS in front of this process.
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export interface BasicAuth {
  user: string
  password: string
}

/** The configured credentials, or undefined when authentication is deliberately off. */
export function basicAuthFromEnv(env: NodeJS.ProcessEnv = process.env): BasicAuth | undefined {
  const password = env.SUPERAGENT_AUTH_PASSWORD
  if (!password) return undefined
  return { user: env.SUPERAGENT_AUTH_USER || 'superagent', password }
}

/** The Authorization value a CLI or test sends for the configured credentials. */
export function basicAuthHeader(auth: BasicAuth): string {
  return `Basic ${Buffer.from(`${auth.user}:${auth.password}`).toString('base64')}`
}

/** A separate credential for inbound webhooks, compared without leaking length or position. */
export function tokenMatches(given: string | undefined, expected: string | undefined): boolean {
  if (!given || !expected) return false
  const left = createHash('sha256').update(given).digest()
  const right = createHash('sha256').update(expected).digest()
  return timingSafeEqual(left, right)
}

/** Whether this request is a Source event carrying the dedicated webhook token, rather than a panel request. */
export function webhookAllowed(
  request: Pick<IncomingMessage, 'url' | 'headers'>, expected: string | undefined,
): boolean {
  if (!expected || !/^\/api\/sources\/[^/]+\/events(?:\?|$)/.test(request.url ?? '')) return false
  const header = request.headers['x-superagent-webhook-token']
  const query = new URL(request.url ?? '/', 'http://localhost').searchParams.get('token')
  return tokenMatches(typeof header === 'string' ? header : query ?? undefined, expected)
}

/**
 * Whether a request carries the configured Basic credentials.
 *
 * Both sides are hashed to 32 bytes before comparison, so a missing, malformed or differently-sized header cannot make
 * `timingSafeEqual` throw or vary by length.
 */
export function authorized(request: Pick<IncomingMessage, 'headers'>, auth: BasicAuth): boolean {
  const header = request.headers.authorization
  if (typeof header !== 'string') return false
  const match = /^Basic\s+(.+)$/i.exec(header.trim())
  if (!match) return false
  const given = Buffer.from(match[1]!, 'base64')
  const expected = createHash('sha256').update(`${auth.user}:${auth.password}`).digest()
  const actual = createHash('sha256').update(given).digest()
  return timingSafeEqual(expected, actual)
}
