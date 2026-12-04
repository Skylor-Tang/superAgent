/**
 * Effects: the durable side-effect queue that makes "store first, do afterwards" true.
 *
 * A command writes a row inside its transaction; after the commit, a handler performs the external work. If the handler
 * throws, the row stays with a later due time; if the process dies, the row is still there. Throwing `Later` defers
 * without counting a failure, which is how a launch waits for a free worker slot without looking broken.
 */
import type { Store } from './store.ts'
import type { HealthBoard } from './health.ts'

/** Defer this work without recording a failure. */
export class Later extends Error {
  readonly retryAfterMs: number
  constructor(retryAfterMs: number, message = 'Later') {
    super(message)
    this.name = 'Later'
    this.retryAfterMs = retryAfterMs
  }
}

export interface EffectOptions {
  /** How many rows of this kind run at once. */
  concurrency: number
  /** Backoff from the first failure, doubling up to `maxMs`. */
  backoffMs: number
  maxMs: number
  /** A kind whose rows must run in queue order, one at a time (relays, notices, replies). */
  ordered?: boolean
  /** A control-plane kind (routing a stop) still runs while processing is paused. */
  runWhilePaused?: true
  /** Runs at most one row per pass for this kind, so a shared resource is not hammered. */
  handler: (payload: unknown, row: { kind: string; key: string }) => Promise<void>
}

/**
 * Runs the queue. Each pass takes the due rows oldest first, up to the kind's concurrency, and never more than one row of
 * an ordered kind. A failure reschedules with backoff; a `Later` needs no failure count.
 */
export class Effects {
  private readonly kinds = new Map<string, EffectOptions>()
  private timer?: NodeJS.Timeout
  private running = 0
  private draining = false
  private readonly active = new Map<string, number>()
  /** A row already being handled is not started again until that attempt finishes. */
  private readonly inFlight = new Set<string>()

  private readonly store: Store
  private readonly health: HealthBoard
  /** Processing holds every kind of effect: no new work starts until it resumes. */
  private readonly paused: () => boolean

  constructor(store: Store, health: HealthBoard, paused: () => boolean = () => false) {
    this.store = store
    this.health = health
    this.paused = paused
  }

  register(kind: string, options: EffectOptions): void {
    this.kinds.set(kind, options)
    this.health.claim(kind, 'an effect handler', `effects:${kind}`)
  }

  /** Enqueue inside a command's transaction: nothing happens until that transaction commits. */
  enqueue(kind: string, key: string, payload: unknown, options: { dueInMs?: number; replaceDue?: boolean } = {}): void {
    const due = new Date(Date.now() + (options.dueInMs ?? 0)).toISOString()
    this.store.effectPut(kind, key, payload, due, { replaceDue: options.replaceDue })
  }

  start(intervalMs = 250): void {
    this.timer ??= setInterval(() => { void this.drain() }, intervalMs)
  }

  async stop(): Promise<void> {
    this.draining = true
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
    while (this.running > 0) await new Promise(resolve => setTimeout(resolve, 20))
  }

  /** One pass. Public so a test or a command can force work without waiting for the timer. */
  async drain(): Promise<void> {
    if (this.draining) return
    const paused = this.paused()
    const rows = this.store.effectDue(100)
    for (const row of rows) {
      const options = this.kinds.get(row.kind)
      if (!options) continue
      if (paused && !options.runWhilePaused) continue
      const active = this.active.get(row.kind) ?? 0
      if (options.ordered ? active > 0 : active >= options.concurrency) continue
      // A later row of a kind that failed earlier in this pass would run out of order.
      if (options.ordered && rows.some(other => other.kind === row.kind && other.attempts > 0 && other.seq < row.seq)) continue
      const key = `${row.kind}\u0000${row.key}`
      if (this.inFlight.has(key)) continue
      this.inFlight.add(key)
      this.active.set(row.kind, active + 1)
      this.running++
      void this.run(row, options).finally(() => {
        this.inFlight.delete(key)
        this.active.set(row.kind, (this.active.get(row.kind) ?? 1) - 1)
        this.running--
      })
    }
  }

  private async run(row: { kind: string; key: string; payload: string; attempts: number; generation: number }, options: EffectOptions): Promise<void> {
    try {
      await options.handler(JSON.parse(row.payload), { kind: row.kind, key: row.key })
      // A row replaced while this handler ran is a different piece of work: leave it for the next pass.
      this.store.effectDone(row.kind, row.key, row.generation)
      this.health.ok(row.kind)
    } catch (error) {
      if (error instanceof Later) {
        this.store.effectDefer(row.kind, row.key, new Date(Date.now() + error.retryAfterMs).toISOString(), row.generation)
        return
      }
      const attempts = row.attempts + 1
      const delay = Math.min(options.backoffMs * 2 ** (attempts - 1), options.maxMs)
      this.store.effectFailed(row.kind, row.key, error instanceof Error ? error.message : String(error), new Date(Date.now() + delay).toISOString(), row.generation)
      this.health.fail(row.kind, `${row.kind} failed ${attempts} time(s): ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  pending(): number { return this.store.effectPending() }
}
