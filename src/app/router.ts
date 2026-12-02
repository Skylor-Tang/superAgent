/**
 * The main Session's routing role, reduced to the one decision it is still allowed to make about a follow-up.
 *
 * When a person's message reaches Tickets, their workers own it: they decide whether it belongs to their Ticket and hand
 * back what does not. The main Session may act on such a message in exactly one way — to stop the work at the person's
 * request. That is not a shortcut: the stop still goes through a Decision, and the gate decides its strength, so an
 * unlisted sender's "stop" is recorded as a refused stop rather than obeyed.
 */
import { followupOwners } from '../core/model.ts'
import type { EngineForMainSession } from '../core/engine.ts'
import { LIMITS } from './limits.ts'
import type { Store } from './store.ts'

const STOP = /(^|[\s，。,.!！])(停|停一下|停止|停下来|别做了|先别做|不用了|算了|stop|cancel|abort)([\s，。,.!！]|$)/i

export class Router {
  private readonly engine: EngineForMainSession
  private readonly store: Store

  constructor(engine: EngineForMainSession, store: Store) {
    this.engine = engine
    this.store = store
  }

  /**
   * The Triggers one pass may hand to the main Session: at most `LIMITS.routeItems`, the prototype's
   * `orchestrator_route` rule that one routing call carries 1–20 decisions. A burst leaves the rest queued for the next
   * pass rather than letting a single pass fan out without bound.
   */
  take(triggerIds: readonly string[]): string[] {
    return triggerIds.slice(0, LIMITS.routeItems)
  }

  /**
   * Route one received Trigger. Anything but an explicit stop is left to the Tickets' workers, which is why this function
   * is short: routing is not a place where a system earns trust by doing more.
   */
  consider(triggerId: string): void {
    const trigger = this.store.triggers.get(triggerId)
    if (!trigger?.human) return
    const disposition = this.store.triggers.disposition(triggerId)
    if (!disposition?.fanout.length) return
    if (!STOP.test(trigger.text)) return
    const owners = followupOwners(trigger, this.store)
    const target = owners.at(-1) ?? disposition.fanout.at(-1)
    if (!target) return
    try {
      this.engine.decide(triggerId, { kind: 'stop', ticketId: target, reason: 'A person asked to stop' })
    } catch {
      // A stop the gate refuses, or a Ticket already ended, is recorded as an ignore Decision by the Engine; nothing to do here.
    }
  }
}
