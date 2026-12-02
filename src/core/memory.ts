/** The Store's repositories in memory, in the Store's order and with its nested rollback, for domain tests. */
import type { Decision, Thread, Ticket, Trigger, TriggerDisposition } from './model.ts'
import type { Repositories } from './ports.ts'

type Family<T> = { get(id: string): T | undefined; save(value: T): void; list(): T[] }

function family<T>(id: (value: T) => string): Family<T> & { all: Map<string, T> } {
  const all = new Map<string, T>()
  return {
    all,
    get: key => all.get(key),
    save: value => { all.set(id(value), structuredClone(value)) },
    list: () => [...all.values()].map(value => structuredClone(value)),
  }
}

/**
 * In-memory repositories with the same shape as the SQLite ones. `atomic` snapshots every map and restores it when the
 * work throws, so a test sees exactly the rollback the store gives a real command.
 */
export function MemoryRepositories(): Repositories & { triggers: Family<Trigger> & { dispositions: Map<string, TriggerDisposition> } } {
  let triggers = family<Trigger>(value => value.id)
  let dispositions = new Map<string, TriggerDisposition>()
  let threads = family<Thread>(value => value.key)
  let tickets = family<Ticket>(value => value.id)
  let decisions = family<Decision>(value => value.id)
  let depth = 0
  let snapshots: (() => void)[] = []

  const snapshot = (): (() => void) => {
    const state = {
      triggers: structuredClone(triggers.all), dispositions: structuredClone(dispositions),
      threads: structuredClone(threads.all), tickets: structuredClone(tickets.all), decisions: structuredClone(decisions.all),
    }
    return () => {
      triggers.all.clear(); for (const [k, v] of state.triggers) triggers.all.set(k, v)
      dispositions = state.dispositions
      threads.all.clear(); for (const [k, v] of state.threads) threads.all.set(k, v)
      tickets.all.clear(); for (const [k, v] of state.tickets) tickets.all.set(k, v)
      decisions.all.clear(); for (const [k, v] of state.decisions) decisions.all.set(k, v)
    }
  }

  const repo: Repositories = {
    atomic<T>(work: () => T): T {
      const restore = depth === 0 ? snapshot() : undefined
      depth++
      try {
        const result = work()
        depth--
        if (!depth) snapshots = []
        return result
      } catch (error) {
        depth--
        if (restore) restore()
        else snapshots.at(-1)?.()
        throw error
      } finally {
        void restoreLength()
      }
    },
    triggers: {
      get: id => triggers.get(id),
      save: value => triggers.save(value),
      list: () => triggers.list(),
      disposition: id => dispositions.get(id),
      saveDisposition: (id, value) => { dispositions.set(id, structuredClone(value)) },
    },
    threads: {
      get: key => threads.get(key),
      save: value => threads.save(value),
      list: () => threads.list(),
      active: () => threads.list().filter(thread => thread.pending.length > 0 || !!thread.evaluating),
    },
    tickets: {
      get: id => tickets.get(id),
      save: value => tickets.save(value),
      list: () => tickets.list(),
      open: () => tickets.list().filter(ticket => !ticket.ended),
      active: () => tickets.list().filter(ticket => !ticket.ended
        && (ticket.undelivered.length > 0 || ticket.assignments.some(a => a.state !== 'ended'))),
    },
    decisions: {
      get: id => decisions.get(id),
      save: value => decisions.save(value),
      byThread: key => decisions.list().filter(decision => decision.threadKey === key).sort((a, b) => a.at.localeCompare(b.at)),
      list: () => decisions.list(),
    },
  }
  function restoreLength(): void { snapshots = [] }
  Object.assign(repo.triggers, { dispositions })
  return repo as Repositories & { triggers: Family<Trigger> & { dispositions: Map<string, TriggerDisposition> } }
}
