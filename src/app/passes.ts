/**
 * Passes: one pass at a time, every two seconds and whenever a command asks for one.
 *
 * A pass does the clock's work — expire Evals, start the Evals whose Triggers wait, resume Tickets a person woke during a
 * pause — and never overlaps itself, so a slow pass delays the next one instead of running twice. Routing is a durable
 * effect, not an in-memory queue, so a pass has no routing state to lose.
 */
import type { Engine } from '../core/engine.ts'
import type { HealthBoard } from './health.ts'

export class Passes {
  private readonly engine: Engine
  private readonly health: HealthBoard
  private timer?: NodeJS.Timeout
  private running = false
  private asked = false
  private readonly intervalMs: number

  constructor(engine: Engine, health: HealthBoard, intervalMs = 2_000) {
    this.engine = engine
    this.health = health
    this.intervalMs = intervalMs
  }

  start(): void {
    this.timer ??= setInterval(() => { this.wake() }, this.intervalMs)
  }

  stop(): void {
    clearInterval(this.timer)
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
        this.engine.evaluateDue()
      } while (this.asked)
      this.health.ok('runtime', 'pass ok')
    } catch (error) {
      this.health.fail('runtime', error instanceof Error ? error.message : String(error))
    } finally {
      this.running = false
    }
  }
}
