/**
 * The Store: one SQLite file, reachable only through these repositories and queries.
 *
 * Rows keep their record as JSON, with the few columns a pass needs lifted out of it: a Thread is `active` while Triggers
 * wait or an Eval runs; a Ticket is `open` while it has not ended and `active` while Inputs wait or an Assignment runs. A
 * pass therefore reads only live work, while the record stays one object with exactly one writer.
 */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Decision, Ticket, Thread, Trigger, TriggerDisposition } from '../core/model.ts'
import type { Repositories } from '../core/ports.ts'
import type { SettingsBlock, SettingsOrigin } from './policy.ts'
import { runMigrations, schemaVersion } from './migration.ts'

export type Receipt = {
  id: string
  status: 'pending' | 'sent' | 'dropped'
  attempts: number
  failures: number
  due: string | null
  droppedReason?: string
  lastError?: string
  channel: { source: string; thread: string; address: Record<string, string> }
  text: string
  kind: string
  ticketId?: string
  at: string
}

type OutboxRow = { json: string; status: string; attempts: number; failures: number; due: string | null; dropped_reason: string | null }

const OUTBOX_COLUMNS = 'json, status, attempts, failures, due, dropped_reason'

export type EffectRow = { kind: string; key: string; payload: string; seq: number; generation: number; due: string; attempts: number; error?: string }
export interface SettingsVersion { revision: number; at: string; origin: SettingsOrigin; json: string; summary: string }
export type ForumMessage = {
  id: string; actor: string; actorName?: string; human: boolean; text: string; addressed?: string; at: string; kind: string
  topic?: string
}

type Param = string | number | null

/**
 * Open the one database. `atomic` nests: a top-level call takes a transaction and an inner call a savepoint, so an Engine
 * command that calls into another part still commits once and rolls back whole.
 */
export class Store implements Repositories {
  readonly db: DatabaseSync
  readonly file: string
  private depth = 0
  private seq = 0

  constructor(file: string) {
    this.file = file
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA journal_mode = WAL')
    this.db.exec('PRAGMA foreign_keys = ON')
    this.migrate()
  }

  private all<T>(sql: string, ...params: Param[]): T[] {
    // SAFETY: node:sqlite types rows as an untyped record map, while each call site's SQL selects exactly the fields its
    // type names; the cast is the boundary where that invariant is stated once instead of at every call.
    return this.db.prepare(sql).all(...params) as unknown as T[]
  }

  private one<T>(sql: string, ...params: Param[]): T | undefined {
    // SAFETY: the same invariant as `all`, for a query that returns at most one row.
    return this.db.prepare(sql).get(...params) as unknown as T | undefined
  }

  /**
   * Read one stored record. SAFETY: a `json` column holds a value this Store wrote itself; a corrupt row is surfaced as an
   * error rather than silently dropped, because a silently missing Ticket is worse than a failed read.
   */
  private static parse<T>(json: string): T {
    try {
      return JSON.parse(json) as T
    } catch {
      throw new Error('A stored record is not valid JSON')
    }
  }

  private static parseAll<T>(rows: { json: string }[]): T[] {
    return rows.map(row => Store.parse<T>(row.json))
  }

  /**
   * Bring the file to the schema this build knows, before any repository reads a table. The steps and the version they
   * reach live in `migration.ts`; a step already applied is never replayed, so a start never rewrites live work.
   */
  private migrate(): void {
    runMigrations(this.db)
  }

  /** The schema version the file is at, for the panel and for a test that upgrades a file on disk. */
  schemaVersion(): number { return schemaVersion(this.db) }

  close(): void { this.db.close() }

  /** Write a consistent copy of the live database, including committed WAL pages, to a new file. */
  backup(destination: string): void {
    const escaped = destination.replace(/'/g, "''")
    this.db.exec(`VACUUM INTO '${escaped}'`)
  }

  // -------------------------------------------------------------- transactions

  atomic<T>(work: () => T): T {
    const savepoint = `sp_${this.depth}`
    this.db.exec(this.depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`)
    this.depth++
    try {
      const result = work()
      this.depth--
      this.db.exec(this.depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`)
      return result
    } catch (error) {
      this.depth--
      try { this.db.exec(this.depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`) } catch { /* already unwound */ }
      throw error
    }
  }

  // -------------------------------------------------------------- domain repositories

  private json<T>(sql: string, ...params: Param[]): T | undefined {
    const found = this.one<{ json: string }>(sql, ...params)
    return found ? Store.parse<T>(found.json) : undefined
  }

  triggers = {
    get: (id: string): Trigger | undefined => this.json<Trigger>('SELECT json FROM trigger WHERE id = ?', id),
    save: (trigger: Trigger): void => {
      this.db.prepare('INSERT OR REPLACE INTO trigger (id, at, source, json) VALUES (?, ?, ?, ?)')
        .run(trigger.id, trigger.at, trigger.source, JSON.stringify(trigger))
      this.db.prepare('DELETE FROM trigger_thread WHERE id = ?').run(trigger.id)
      const insert = this.db.prepare('INSERT OR REPLACE INTO trigger_thread (thread, id, at) VALUES (?, ?, ?)')
      for (const ref of trigger.threads) insert.run(`${ref.source}:${ref.id}`, trigger.id, trigger.at)
    },
    list: (): Trigger[] => Store.parseAll<Trigger>(this.all<{ json: string }>('SELECT json FROM trigger ORDER BY at DESC, id DESC')),
    disposition: (id: string): TriggerDisposition | undefined =>
      this.json<TriggerDisposition>('SELECT json FROM disposition WHERE trigger_id = ?', id),
    saveDisposition: (id: string, value: TriggerDisposition): void => {
      this.db.prepare('INSERT OR REPLACE INTO disposition (trigger_id, json) VALUES (?, ?)').run(id, JSON.stringify(value))
    },
  }

  threads = {
    get: (key: string): Thread | undefined => this.json<Thread>('SELECT json FROM thread WHERE key = ?', key),
    save: (thread: Thread): void => {
      const active = thread.pending.length > 0 || !!thread.evaluating ? 1 : 0
      this.db.prepare('INSERT OR REPLACE INTO thread (key, source, active, json) VALUES (?, ?, ?, ?)')
        .run(thread.key, thread.ref.source, active, JSON.stringify(thread))
    },
    list: (): Thread[] => Store.parseAll<Thread>(this.all<{ json: string }>('SELECT json FROM thread ORDER BY key')),
    active: (): Thread[] => Store.parseAll<Thread>(this.all<{ json: string }>('SELECT json FROM thread WHERE active = 1 ORDER BY key')),
  }

  tickets = {
    get: (id: string): Ticket | undefined => this.json<Ticket>('SELECT json FROM ticket WHERE id = ?', id),
    save: (ticket: Ticket): void => {
      const open = ticket.ended ? 0 : 1
      // An ended Ticket with an undelivered message is active too: a pass must be able to resume it after a pause.
      const active = ticket.undelivered.length > 0 || ticket.assignments.some(a => a.state !== 'ended') ? 1 : 0
      this.db.prepare('INSERT OR REPLACE INTO ticket (id, open, active, json) VALUES (?, ?, ?, ?)')
        .run(ticket.id, open, active, JSON.stringify(ticket))
    },
    list: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket ORDER BY json_extract(json, '$.createdAt'), id")),
    open: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket WHERE open = 1 ORDER BY json_extract(json, '$.createdAt'), id")),
    ended: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket WHERE open = 0 ORDER BY json_extract(json, '$.createdAt') DESC, id DESC")),
    active: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket WHERE active = 1 ORDER BY json_extract(json, '$.createdAt'), id")),
    count: (kind: 'open' | 'ended' | 'all' = 'all'): number => Number(this.one<{ n: number }>(kind === 'all'
      ? 'SELECT COUNT(*) AS n FROM ticket'
      : `SELECT COUNT(*) AS n FROM ticket WHERE open = ${kind === 'open' ? 1 : 0}`)?.n ?? 0),
  }

  decisions = {
    get: (id: string): Decision | undefined => this.json<Decision>('SELECT json FROM decision WHERE id = ?', id),
    save: (decision: Decision): void => {
      this.db.prepare('INSERT OR REPLACE INTO decision (id, thread_key, at, json) VALUES (?, ?, ?, ?)')
        .run(decision.id, decision.threadKey, decision.at, JSON.stringify(decision))
    },
    byThread: (key: string): Decision[] => Store.parseAll<Decision>(this.all<{ json: string }>('SELECT json FROM decision WHERE thread_key = ? ORDER BY at, id', key)),
    list: (limit = 200): Decision[] => Store.parseAll<Decision>(this.all<{ json: string }>('SELECT json FROM decision ORDER BY at DESC, id LIMIT ?', limit)),
    byKind: (kind: string | undefined, limit = 500, offset = 0): Decision[] => kind
      ? Store.parseAll<Decision>(this.all<{ json: string }>(
        "SELECT json FROM decision WHERE json_extract(json, '$.kind') = ? ORDER BY at DESC, id LIMIT ? OFFSET ?", kind, limit, offset))
      : Store.parseAll<Decision>(this.all<{ json: string }>('SELECT json FROM decision ORDER BY at DESC, id LIMIT ? OFFSET ?', limit, offset)),
    count: (kind?: string): number => Number(this.one<{ n: number }>(kind
      ? "SELECT COUNT(*) AS n FROM decision WHERE json_extract(json, '$.kind') = ?"
      : 'SELECT COUNT(*) AS n FROM decision', ...(kind ? [kind] : []))?.n ?? 0),
  }

  /** The counts a person reads on the health page, in one query rather than six full scans. */
  storageCounts(): { triggers: number; threads: number; tickets: number; decisions: number; events: number; receipts: number } {
    const row = this.one<{ triggers: number; threads: number; tickets: number; decisions: number; events: number; receipts: number }>(
      `SELECT
        (SELECT COUNT(*) FROM trigger) AS triggers,
        (SELECT COUNT(*) FROM thread) AS threads,
        (SELECT COUNT(*) FROM ticket) AS tickets,
        (SELECT COUNT(*) FROM decision) AS decisions,
        (SELECT COUNT(*) FROM event) AS events,
        (SELECT COUNT(*) FROM outbox) AS receipts`)
    return {
      triggers: Number(row?.triggers ?? 0), threads: Number(row?.threads ?? 0), tickets: Number(row?.tickets ?? 0),
      decisions: Number(row?.decisions ?? 0), events: Number(row?.events ?? 0), receipts: Number(row?.receipts ?? 0),
    }
  }

  /** Counts of the Decisions in a window, from SQL rather than a capped in-memory list. */
  decisionFlow(since: string): { judged: number; accepted: number; ignored: number; stopped: number; unavailable: number } {
    const row = this.one<{ judged: number; accepted: number; ignored: number; stopped: number; unavailable: number }>(
      `SELECT COUNT(*) AS judged,
        SUM(json_extract(json, '$.kind') = 'accept') AS accepted,
        SUM(json_extract(json, '$.kind') = 'ignore') AS ignored,
        SUM(json_extract(json, '$.kind') = 'stop') AS stopped,
        SUM(json_extract(json, '$.kind') = 'unavailable' AND json_extract(json, '$.dismissed') IS NULL) AS unavailable
       FROM decision WHERE at >= ?`, since)
    return {
      judged: Number(row?.judged ?? 0), accepted: Number(row?.accepted ?? 0), ignored: Number(row?.ignored ?? 0),
      stopped: Number(row?.stopped ?? 0), unavailable: Number(row?.unavailable ?? 0),
    }
  }

  // -------------------------------------------------------------- domain events

  /** The recent domain events, oldest last. Bounded so the panel's activity strip cannot grow without limit. */
  events = {
    append: (event: { type: string; at: string; data: unknown }): void => {
      this.db.prepare('INSERT INTO event (at, type, json) VALUES (?, ?, ?)').run(event.at, event.type, JSON.stringify(event.data))
      this.db.prepare('DELETE FROM event WHERE seq <= (SELECT seq FROM event ORDER BY seq DESC LIMIT 1 OFFSET 2000)').run()
    },
    recent: (limit = 40): { type: string; at: string; data: unknown }[] =>
      this.all<{ type: string; at: string; json: string }>('SELECT type, at, json FROM event ORDER BY seq DESC LIMIT ?', limit)
        .map(row => ({ type: row.type, at: row.at, data: Store.parse<unknown>(row.json) })),
  }

  // -------------------------------------------------------------- key-value

  kvGet(key: string): string | undefined { return this.one<{ value: string }>('SELECT value FROM kv WHERE key = ?', key)?.value }
  kvSet(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)').run(key, value)
  }
  /** Every key under a prefix, oldest first, so a block family needs no index of its own. */
  kvKeys(prefix: string): string[] {
    return this.all<{ key: string }>('SELECT key FROM kv WHERE key LIKE ? ORDER BY key', `${prefix}%`).map(row => row.key)
  }

  kvGetJson<T>(key: string): T | undefined {
    const value = this.kvGet(key)
    return value === undefined ? undefined : Store.parse<T>(value)
  }
  kvSetJson(key: string, value: unknown): void { this.kvSet(key, JSON.stringify(value)) }

  // -------------------------------------------------------------- effects

  effectDue(limit = 20): EffectRow[] {
    return this.all<EffectRow>('SELECT kind, key, payload, seq, generation, due, attempts, error FROM effect WHERE due <= ? ORDER BY seq LIMIT ?',
      new Date().toISOString(), limit)
  }

  effectPut(kind: string, key: string, payload: unknown, due: string, options: { replaceDue?: boolean } = {}): void {
    const existing = this.one<{ seq: number; due: string }>('SELECT seq, due FROM effect WHERE kind = ? AND key = ?', kind, key)
    if (existing) {
      // Enqueuing the same waiting key replaces its payload and makes it due, without changing queue order. The new
      // generation tells a handler that was already running that its row is no longer the one it started.
      const nextDue = options.replaceDue === false ? existing.due : due
      this.db.prepare('UPDATE effect SET payload = ?, due = ?, generation = generation + 1, attempts = 0, error = \'\' WHERE kind = ? AND key = ?')
        .run(JSON.stringify(payload), nextDue, kind, key)
      return
    }
    this.seq = Number(this.kvGet('effect-seq') ?? '0') + 1
    this.kvSet('effect-seq', String(this.seq))
    this.db.prepare('INSERT INTO effect (kind, key, payload, seq, generation, due) VALUES (?, ?, ?, ?, 0, ?)')
      .run(kind, key, JSON.stringify(payload), this.seq, due)
  }

  effectDone(kind: string, key: string, generation: number): void {
    this.db.prepare('DELETE FROM effect WHERE kind = ? AND key = ? AND generation = ?').run(kind, key, generation)
  }

  effectFailed(kind: string, key: string, error: string, due: string, generation: number): void {
    this.db.prepare('UPDATE effect SET attempts = attempts + 1, error = ?, due = ? WHERE kind = ? AND key = ? AND generation = ?')
      .run(error.slice(0, 500), due, kind, key, generation)
  }

  effectDefer(kind: string, key: string, due: string, generation: number): void {
    this.db.prepare('UPDATE effect SET due = ? WHERE kind = ? AND key = ? AND generation = ?').run(due, kind, key, generation)
  }

  effectPending(): number { return this.one<{ n: number }>('SELECT COUNT(*) AS n FROM effect')?.n ?? 0 }

  // -------------------------------------------------------------- outbox

  /**
   * A receipt as the Outbox sees it: the record it queued, plus the columns that record what happened to it. The mutable
   * facts live in columns, never in the stored JSON, so a status changed by one writer is read by the next.
   */
  private static receiptOf(row: OutboxRow): Receipt {
    return {
      ...Store.parse<Receipt>(row.json), status: row.status as Receipt['status'], attempts: row.attempts,
      failures: row.failures, due: row.due, ...row.dropped_reason ? { droppedReason: row.dropped_reason } : {},
    }
  }

  receipt(id: string): Receipt | undefined {
    const found = this.one<OutboxRow>(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE id = ?`, id)
    return found ? Store.receiptOf(found) : undefined
  }

  /**
   * Whether an earlier message for the same Ticket and conversation still waits with fewer than three failures, so a
   * Ticket's messages to one conversation go out in the order they were queued.
   */
  /**
   * Whether `id` is still waiting behind an *earlier* queued message of its own Ticket for the same conversation.
   *
   * Earlier means queued earlier — insertion order, and nothing else. An earlier version asked only whether *any* other
   * pending message existed, which deadlocked the queue: every message saw the others and deferred forever, and because
   * a deferral is not a failure nothing ever looked wrong.
   */
  receiptBehind(ticketId: string | undefined, channelKey: string, id: string): boolean {
    if (!ticketId) return false
    return (this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox
      WHERE status = 'pending' AND ticket_id = ? AND channel_key = ? AND failures < 3
        AND rowid < (SELECT rowid FROM outbox WHERE id = ?)`, ticketId, channelKey, id)?.n ?? 0) > 0
  }

  receiptAdd(receipt: Receipt): void {
    this.db.prepare(`INSERT OR IGNORE INTO outbox (id, status, ticket_id, channel_key, json, attempts, failures, due)
      VALUES (?, ?, ?, ?, ?, 0, 0, ?)`).run(receipt.id, receipt.status, receipt.ticketId ?? null,
      `${receipt.channel.source}:${receipt.channel.thread}:${JSON.stringify(receipt.channel.address)}`, JSON.stringify(receipt), receipt.due)
  }

  receiptSettle(id: string, status: 'sent' | 'dropped', reason?: string): void {
    this.db.prepare('UPDATE outbox SET status = ?, dropped_reason = ?, due = NULL WHERE id = ?').run(status, reason ?? null, id)
  }

  receiptAttempt(id: string, error: string, due: string): void {
    this.db.prepare(`UPDATE outbox SET attempts = attempts + 1, failures = failures + 1, due = ?,
      json = json_set(json, '$.lastError', ?) WHERE id = ?`).run(due, error.slice(0, 300), id)
  }

  receiptWithdraw(id: string): void {
    this.db.prepare(`UPDATE outbox SET status = 'dropped', dropped_reason = 'withdrawn', due = NULL
      WHERE id = ? AND status = 'pending'`).run(id)
  }

  /**
   * Delete settled receipts older than `before`. A pending message is never removed: it is still a promise to a Channel.
   * Returns how many rows went away, so the caller can report something true.
   */
  pruneReceipts(before: string): number {
    const result = this.db.prepare(
      "DELETE FROM outbox WHERE status != 'pending' AND json_extract(json, '$.at') < ?",
    ).run(before)
    return Number(result.changes)
  }

  receipts(limit = 100): Receipt[] {
    return this.all<OutboxRow>(`SELECT ${OUTBOX_COLUMNS} FROM outbox ORDER BY rowid DESC LIMIT ?`, limit)
      .map(row => Store.receiptOf(row))
  }

  failingReceipts(limit = 50): Receipt[] {
    return this.all<OutboxRow>(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE status = 'pending' AND failures > 0
      ORDER BY failures DESC LIMIT ?`, limit).map(row => Store.receiptOf(row))
  }

  // -------------------------------------------------------------- settings history

  settingsVersions(limit = 50): SettingsVersion[] {
    return this.all<SettingsVersion>('SELECT revision, at, origin, json, summary FROM settings_version ORDER BY revision DESC LIMIT ?', limit)
  }

  settingsVersion(revision: number): SettingsVersion | undefined {
    return this.one<SettingsVersion>('SELECT revision, at, origin, json, summary FROM settings_version WHERE revision = ?', revision)
  }

  settingsAppend(version: SettingsVersion): void {
    this.db.prepare('INSERT INTO settings_version (revision, at, origin, json, summary) VALUES (?, ?, ?, ?, ?)')
      .run(version.revision, version.at, version.origin, version.json, version.summary)
  }

  settingsRevision(): number { return Number(this.kvGet('settings-revision') ?? '0') }

  settingsSave(block: SettingsBlock, json: string, at: string, origin: SettingsOrigin, summary: string, value: unknown): number {
    const revision = this.settingsRevision() + 1
    this.kvSetJson(`settings-block:${block}`, value)
    this.kvSet('settings-revision', String(revision))
    this.settingsAppend({ revision, at, origin, json, summary })
    return revision
  }

  // -------------------------------------------------------------- the demo Source's own words

  forumAppend(message: { id: string; source: string; room: string; topic?: string; at: string; actor: string; actorName?: string
    human: boolean; text: string; addressed?: string; kind: 'message' | 'reply' }): void {
    this.db.prepare(`INSERT OR REPLACE INTO forum_message (id, source, room, topic, at, actor, actor_name, human, text, addressed, kind)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(message.id, message.source, message.room, message.topic ?? null, message.at,
      message.actor, message.actorName ?? null, message.human ? 1 : 0, message.text, message.addressed ?? null, message.kind)
  }

  /** A room's conversation, oldest first; a topic's messages when `topic` is given. */
  forumMessages(source: string, room: string, topic?: string, limit = 200, before?: string): ForumMessage[] {
    const [at, id] = before?.split('|') ?? []
    const rows = before
      ? this.all<{ id: string; actor: string; actor_name: string | null; human: number; text: string; addressed: string | null
          at: string; kind: string; topic: string | null }>(`SELECT id, actor, actor_name, human, text, addressed, at, kind, topic
          FROM forum_message WHERE source = ? AND room = ? AND (? IS NULL OR topic = ?)
            AND (at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT ?`,
        source, room, topic ?? null, topic ?? null, at ?? '', at ?? '', id ?? '', limit)
      : this.all<{ id: string; actor: string; actor_name: string | null; human: number; text: string; addressed: string | null
          at: string; kind: string; topic: string | null }>(`SELECT id, actor, actor_name, human, text, addressed, at, kind, topic
          FROM forum_message WHERE source = ? AND room = ? AND (? IS NULL OR topic = ?) ORDER BY at DESC, id DESC LIMIT ?`,
        source, room, topic ?? null, topic ?? null, limit)
    return rows.map(row => ({
      id: row.id, actor: row.actor, ...row.actor_name ? { actorName: row.actor_name } : {}, human: !!row.human,
      text: row.text, ...row.addressed ? { addressed: row.addressed } : {}, at: row.at, kind: row.kind,
      ...row.topic ? { topic: row.topic } : {},
    })).reverse()
  }

  forumRooms(source: string, limit = 100): { room: string; messages: number; lastAt?: string }[] {
    return this.all<{ room: string; messages: number; lastAt?: string }>(
      'SELECT room, COUNT(*) AS messages, MAX(at) AS lastAt FROM forum_message WHERE source = ? GROUP BY room ORDER BY room LIMIT ?', source, limit)
  }

  /** The topics of a room, with how many messages each holds. */
  forumTopics(source: string, room: string, limit = 100): { topic: string; messages: number; lastAt?: string }[] {
    return this.all<{ topic: string; messages: number; lastAt?: string }>(`SELECT topic, COUNT(*) AS messages, MAX(at) AS lastAt
      FROM forum_message WHERE source = ? AND room = ? AND topic IS NOT NULL GROUP BY topic ORDER BY lastAt DESC LIMIT ?`, source, room, limit)
  }

  /** Triggers whose id or text matches a search term, newest first. */
  searchTriggers(query: string, limit = 8): Trigger[] {
    const pattern = `%${query.replace(/[\\%_]/g, match => `\\${match}`)}%`
    return Store.parseAll<Trigger>(this.all<{ json: string }>(
      "SELECT json FROM trigger WHERE id LIKE ? ESCAPE '\\' OR json_extract(json, '$.text') LIKE ? ESCAPE '\\' ORDER BY at DESC LIMIT ?",
      pattern, pattern, limit))
  }

  /** Decisions whose id or recorded reason/audit text matches a search term, newest first. */
  searchDecisions(query: string, limit = 6): Decision[] {
    const pattern = `%${query.replace(/[\\%_]/g, match => `\\${match}`)}%`
    return Store.parseAll<Decision>(this.all<{ json: string }>(
      "SELECT json FROM decision WHERE id LIKE ? ESCAPE '\\' OR json LIKE ? ESCAPE '\\' ORDER BY at DESC LIMIT ?",
      pattern, pattern, limit))
  }

  /** The Triggers of a Thread, newest first, continuing from a `<at>|<id>` cursor. */
  triggerThread(threadKey: string, limit = 50, cursor?: string): Trigger[] {
    const [at, id] = cursor?.split('|') ?? []
    const rows = cursor
      ? this.all<{ json: string }>(`SELECT t.json FROM trigger_thread x JOIN trigger t ON t.id = x.id
          WHERE x.thread = ? AND (x.at < ? OR (x.at = ? AND x.id < ?)) ORDER BY x.at DESC, x.id DESC LIMIT ?`,
        threadKey, at ?? '', at ?? '', id ?? '', limit)
      : this.all<{ json: string }>(`SELECT t.json FROM trigger_thread x JOIN trigger t ON t.id = x.id
          WHERE x.thread = ? ORDER BY x.at DESC, x.id DESC LIMIT ?`, threadKey, limit)
    return Store.parseAll<Trigger>(rows)
  }

  triggersSince(since: string): { trigger: Trigger; disposition?: TriggerDisposition }[] {
    return this.all<{ id: string; json: string; disposition: string | null }>(
      `SELECT t.id, t.json, d.json AS disposition FROM trigger t LEFT JOIN disposition d ON d.trigger_id = t.id
       WHERE t.at >= ? ORDER BY t.at DESC`, since)
      .map(row => {
        const disposition = row.disposition ? Store.parse<TriggerDisposition>(row.disposition) : undefined
        return { trigger: Store.parse<Trigger>(row.json), ...disposition ? { disposition } : {} }
      })
  }
}
