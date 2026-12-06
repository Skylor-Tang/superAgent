/**
 * The central router's own record: which route was tried, which project accepted it, and what happened.
 *
 * This is deliberately separate from a project's Store. Router monitoring is about the ingress, not one project's domain,
 * and a project that failed to start must not take its route history with it. The log is bounded and written after every
 * event, so a restart does not erase what an operator needs to diagnose a delivery.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { Received } from './projects.ts'

export type RouterResult = Received | 'error'

export interface RouterRecord {
  at: string
  /** The kind named in `/api/router/<source>/events`, such as `github`. */
  source: string
  /** The Source instance in the target project, when one was found. */
  sourceId?: string
  projectId?: string
  projectName?: string
  /** The GitHub repository, Hook thread, or another source-native route key. */
  identifier?: string
  result: RouterResult
  error?: string
}

export interface RouterCounters {
  received: number
  stored: number
  duplicate: number
  filtered: number
  ignored: number
  errors: number
  lastAt?: string
}

export interface RouterRoute {
  projectId: string
  projectName: string
  sourceId: string
  kind: string
  identifier: string
  enabled: boolean
  lastAt?: string
  lastResult?: RouterResult
  lastError?: string
}

export interface RouterView {
  counters: RouterCounters
  routes: RouterRoute[]
  recent: RouterRecord[]
}

interface RouterFile {
  version: 1
  counters: RouterCounters
  records: RouterRecord[]
}

const EMPTY: RouterCounters = { received: 0, stored: 0, duplicate: 0, filtered: 0, ignored: 0, errors: 0 }

const clean = (value: unknown): RouterFile | undefined => {
  if (!value || typeof value !== 'object') return undefined
  const file = value as Partial<RouterFile>
  if (!file.counters || !Array.isArray(file.records)) return undefined
  return {
    version: 1,
    counters: { ...EMPTY, ...file.counters },
    records: file.records.filter(record => record && typeof record === 'object' && typeof record.at === 'string'
      && typeof record.source === 'string' && typeof record.result === 'string').slice(-200),
  }
}

export class RouterLog {
  readonly file: string
  private counters: RouterCounters = { ...EMPTY }
  private records: RouterRecord[] = []

  constructor(baseStateDir: string) {
    this.file = `${baseStateDir}/router-events.json`
    if (!existsSync(this.file)) return
    try {
      const stored = clean(JSON.parse(readFileSync(this.file, 'utf8')))
      if (!stored) return
      this.counters = stored.counters
      this.records = stored.records
    } catch {
      // A corrupt monitoring file must not prevent projects from starting. The next append replaces it.
    }
  }

  append(record: RouterRecord): void {
    this.records = [...this.records, record].slice(-200)
    this.counters = {
      ...this.counters,
      received: this.counters.received + 1,
      ...record.result === 'error' ? { errors: this.counters.errors + 1 } : { [record.result]: this.counters[record.result] + 1 },
      lastAt: record.at,
    }
    try {
      const body: RouterFile = { version: 1, counters: this.counters, records: this.records }
      const temporary = `${this.file}.tmp`
      writeFileSync(temporary, JSON.stringify(body))
      renameSync(temporary, this.file)
    } catch {
      // Monitoring is best-effort; a read-only state directory must not turn a valid webhook into a failed delivery.
    }
  }

  view(): { counters: RouterCounters; recent: RouterRecord[] } {
    return { counters: { ...this.counters }, recent: [...this.records].reverse() }
  }
}
