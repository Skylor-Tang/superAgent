/** Network calls to a Source's own API. A Source must not leave the reply queue waiting on a socket forever. */
const DEFAULT_TIMEOUT_MS = 15_000

/** The timeout for one Source request; tests and constrained deployments may shorten it. */
export const sourceTimeoutMs = (): number => {
  const configured = Number(process.env.SUPERAGENT_SOURCE_TIMEOUT_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TIMEOUT_MS
}

/** `fetch` with a deadline, so an unreachable or silent Source becomes a retryable failure rather than a hung effect. */
export const sourceFetch = (url: string, init: RequestInit = {}, timeoutMs = sourceTimeoutMs()): Promise<Response> =>
  fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
