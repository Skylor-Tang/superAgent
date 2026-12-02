/**
 * Passes: one pass at a time, every two seconds and whenever a command asks for one.
 *
 * A pass does the clock's work — expire Evals, start the Evals whose Triggers wait, resume Tickets a person woke during a
 * pause — and drains the routing queue that the last commit left. It never overlaps itself, so a slow pass delays the next
 * one instead of running twice.
 */
import type { Engine } from '../core/engine.ts'
import type { Router } from './router.ts'
import type { HealthBoard } from './health.ts'

export class Passes {
  private readonly engine: Engine
  private readonly router: Router
  private readonly health: HealthBoard
  private readonly queue: string[] = []
  private timer?: NodeJS.Timeout
  private running = false
  private asked = false
  private readonly intervalMs: number

  constructor(engine: Engine, router: Router, health: HealthBoard, intervalMs = 2_000) {
    this.engine = engine
    this.router = router
    this.health = health
    this.intervalMs = intervalMs
  }

  /** Note that a Trigger arrived, so the next pass lets the main Session route it. Called after the intake commit. */
  received(triggerId: string): void { this.queue.push(triggerId) }

  start(): void {
    this.timer ??= setInterval(() => { this.wake() }, this.intervalMs)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = undefined
  }

  /** Ask for a pass now, such as after an accept or a policy change. */
  wake(): void {
    this.asked = true
    void this.run()
  }

  /** Run a pass, or one more if one is already running. Never two at once. */
  async run(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      do {
        this.asked = false
        this.drainQueue()
        this.engine.evaluateDue()
      } while (this.asked)
      this.health.ok('runtime', 'pass ok')
    } catch (error) {
      this.health.fail('runtime', error instanceof Error ? error.message : String(error))
    } finally {
      this.running = false
    }
  }

  /** Let the main Session route the Triggers that arrived since the last pass, now that their transaction committed. */
  private drainQueue(): void {
    const batch = this.router.take(this.queue)
    if (!batch.length) return
    this.queue.splice(0, batch.length)
    for (const triggerId of batch) {
      try {
        this.router.consider(triggerId)
      } catch (error) {
        this.health.fail('runtime', error instanceof Error ? error.message : String(error))
      }
    }
  }
}
