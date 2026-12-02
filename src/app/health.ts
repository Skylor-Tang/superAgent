/**
 * The health board: one entry per part, each claimed by its one writer.
 *
 * A failed attempt is not a problem. An entry reports an error only after three consecutive failures, and its own next
 * success clears it. That rule is what keeps a flaky network from spending a person's attention.
 */
export type HealthState = 'ok' | 'error'

export interface Health {
  id: string
  /** Whom to look at when it fails, in words a person can act on. */
  owner: string
  state: HealthState
  failures: number
  message?: string
  at?: string
}

/** Three strikes per entry, not per attempt. */
const STRIKES = 3

export class HealthBoard {
  private readonly entries = new Map<string, Health & { claimedBy: string }>()

  /** Claim an entry. A second claim is refused, because two writers for one state is how a health board lies. */
  claim(id: string, owner: string, claimedBy: string): void {
    if (this.entries.has(id)) throw new Error(`Health entry ${id} is already claimed`)
    this.entries.set(id, { id, owner, state: 'ok', failures: 0, claimedBy })
  }

  ok(id: string, message?: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.state = 'ok'
    entry.failures = 0
    entry.message = message
    entry.at = new Date().toISOString()
  }

  fail(id: string, message: string): Health {
    const entry = this.entries.get(id)
    if (!entry) throw new Error(`Unknown health entry ${id}`)
    entry.failures++
    entry.message = message
    entry.at = new Date().toISOString()
    entry.state = entry.failures >= STRIKES ? 'error' : 'ok'
    return entry
  }

  get(id: string): Health | undefined {
    const entry = this.entries.get(id)
    if (!entry) return undefined
    const { claimedBy: _claimedBy, ...health } = entry
    return health
  }

  all(): Health[] {
    return [...this.entries.values()].map(({ claimedBy: _claimedBy, ...health }) => health)
  }

  problems(): Health[] { return this.all().filter(entry => entry.state === 'error') }
}
