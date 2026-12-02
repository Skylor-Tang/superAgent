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

export type EffectRow = { kind: string; key: string; payload: string; seq: number; due: string; attempts: number; error?: string }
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

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS trigger (id TEXT PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS disposition (trigger_id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS thread (key TEXT PRIMARY KEY, source TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ticket (id TEXT PRIMARY KEY, open INTEGER NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 0, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS decision (id TEXT PRIMARY KEY, thread_key TEXT NOT NULL, at TEXT NOT NULL, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS decision_thread ON decision (thread_key, at);
      CREATE TABLE IF NOT EXISTS effect (kind TEXT NOT NULL, key TEXT NOT NULL, payload TEXT NOT NULL, seq INTEGER NOT NULL,
        due TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, error TEXT, PRIMARY KEY (kind, key));
      CREATE INDEX IF NOT EXISTS effect_due ON effect (due);
      CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY, status TEXT NOT NULL, ticket_id TEXT, channel_key TEXT, json TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0, due TEXT, dropped_reason TEXT);
      CREATE INDEX IF NOT EXISTS outbox_waiting ON outbox (status, due);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings_version (revision INTEGER PRIMARY KEY, at TEXT NOT NULL, origin TEXT NOT NULL,
        json TEXT NOT NULL, summary TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS forum_message (id TEXT PRIMARY KEY, source TEXT NOT NULL, room TEXT NOT NULL, at TEXT NOT NULL,
        actor TEXT NOT NULL, actor_name TEXT, human INTEGER NOT NULL, text TEXT NOT NULL, addressed TEXT, kind TEXT NOT NULL,
        topic TEXT);
      CREATE INDEX IF NOT EXISTS forum_room ON forum_message (source, room, at);
    `)
    // A database written before a column existed gets it here, so an upgrade never asks a person to delete their state.
    const columns = this.all<{ name: string }>('PRAGMA table_info(forum_message)').map(column => column.name)
    if (!columns.includes('topic')) this.db.exec('ALTER TABLE forum_message ADD COLUMN topic TEXT')
    if (!this.kvGet('schema')) this.kvSet('schema', '2')
  }

  close(): void { this.db.close() }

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
      const active = !ticket.ended && (ticket.undelivered.length > 0 || ticket.assignments.some(a => a.state !== 'ended')) ? 1 : 0
      this.db.prepare('INSERT OR REPLACE INTO ticket (id, open, active, json) VALUES (?, ?, ?, ?)')
        .run(ticket.id, open, active, JSON.stringify(ticket))
    },
    list: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket ORDER BY json_extract(json, '$.createdAt'), id")),
    open: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket WHERE open = 1 ORDER BY json_extract(json, '$.createdAt'), id")),
    active: (): Ticket[] => Store.parseAll<Ticket>(this.all<{ json: string }>("SELECT json FROM ticket WHERE active = 1 ORDER BY json_extract(json, '$.createdAt'), id")),
  }

  decisions = {
    get: (id: string): Decision | undefined => this.json<Decision>('SELECT json FROM decision WHERE id = ?', id),
    save: (decision: Decision): void => {
      this.db.prepare('INSERT OR REPLACE INTO decision (id, thread_key, at, json) VALUES (?, ?, ?, ?)')
        .run(decision.id, decision.threadKey, decision.at, JSON.stringify(decision))
    },
    byThread: (key: string): Decision[] => Store.parseAll<Decision>(this.all<{ json: string }>('SELECT json FROM decision WHERE thread_key = ? ORDER BY at, id', key)),
    list: (limit = 200): Decision[] => Store.parseAll<Decision>(this.all<{ json: string }>('SELECT json FROM decision ORDER BY at DESC, id LIMIT ?', limit)),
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
    return this.all<EffectRow>('SELECT kind, key, payload, seq, due, attempts, error FROM effect WHERE due <= ? ORDER BY seq LIMIT ?',
      new Date().toISOString(), limit)
  }

  effectPut(kind: string, key: string, payload: unknown, due: string, options: { replaceDue?: boolean } = {}): void {
    const existing = this.one<{ seq: number; due: string }>('SELECT seq, due FROM effect WHERE kind = ? AND key = ?', kind, key)
    if (existing) {
      // Enqueuing the same waiting key replaces its payload and makes it due, without changing queue order.
      const nextDue = options.replaceDue === false ? existing.due : due
      this.db.prepare('UPDATE effect SET payload = ?, due = ? WHERE kind = ? AND key = ?')
        .run(JSON.stringify(payload), nextDue, kind, key)
      return
    }
    this.seq = Number(this.kvGet('effect-seq') ?? '0') + 1
    this.kvSet('effect-seq', String(this.seq))
    this.db.prepare('INSERT INTO effect (kind, key, payload, seq, due) VALUES (?, ?, ?, ?, ?)')
      .run(kind, key, JSON.stringify(payload), this.seq, due)
  }

  effectDone(kind: string, key: string): void {
    this.db.prepare('DELETE FROM effect WHERE kind = ? AND key = ?').run(kind, key)
  }

  effectFailed(kind: string, key: string, error: string, due: string): void {
    this.db.prepare('UPDATE effect SET attempts = attempts + 1, error = ?, due = ? WHERE kind = ? AND key = ?')
      .run(error.slice(0, 500), due, kind, key)
  }

  effectDefer(kind: string, key: string, due: string): void {
    this.db.prepare('UPDATE effect SET due = ? WHERE kind = ? AND key = ?').run(due, kind, key)
  }

  effectPending(): number { return this.one<{ n: number }>('SELECT COUNT(*) AS n FROM effect')?.n ?? 0 }

  /** The waiting rows of one kind, in queue order, which is how relays and notices keep theirs. */
  effectQueue(kind: string): EffectRow[] {
    return this.all<EffectRow>('SELECT kind, key, payload, seq, due, attempts, error FROM effect WHERE kind = ? ORDER BY seq', kind)
  }

  effectFailures(kind: string): { key: string; attempts: number; error?: string }[] {
    return this.all<{ key: string; attempts: number; error?: string }>(
      'SELECT key, attempts, error FROM effect WHERE kind = ? AND attempts > 0 ORDER BY seq', kind)
  }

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

  receiptsWaiting(limit = 20): Receipt[] {
    return this.all<OutboxRow>(`SELECT ${OUTBOX_COLUMNS} FROM outbox WHERE status = ? AND (due IS NULL OR due <= ?)
      ORDER BY rowid LIMIT ?`, 'pending', new Date().toISOString(), limit).map(row => Store.receiptOf(row))
  }

  /**
   * Whether an earlier message for the same Ticket and conversation still waits with fewer than three failures, so a
   * Ticket's messages to one conversation go out in the order they were queued.
   */
  receiptBehind(ticketId: string | undefined, channelKey: string, id: string): boolean {
    if (!ticketId) return false
    return (this.one<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending' AND ticket_id = ?
      AND channel_key = ? AND failures < 3 AND id <> ?`, ticketId, channelKey, id)?.n ?? 0) > 0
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
  forumMessages(source: string, room: string, topic?: string, limit = 200): ForumMessage[] {
    return this.all<{ id: string; actor: string; actor_name: string | null; human: number; text: string; addressed: string | null
      at: string; kind: string; topic: string | null }>(`SELECT id, actor, actor_name, human, text, addressed, at, kind, topic
      FROM forum_message WHERE source = ? AND room = ? AND (? IS NULL OR topic = ?) ORDER BY at DESC, id DESC LIMIT ?`,
      source, room, topic ?? null, topic ?? null, limit).map(row => ({
        id: row.id, actor: row.actor, ...row.actor_name ? { actorName: row.actor_name } : {}, human: !!row.human,
        text: row.text, ...row.addressed ? { addressed: row.addressed } : {}, at: row.at, kind: row.kind,
        ...row.topic ? { topic: row.topic } : {},
      })).reverse()
  }

  forumRooms(source: string): { room: string; messages: number; lastAt?: string }[] {
    return this.all<{ room: string; messages: number; lastAt?: string }>(
      'SELECT room, COUNT(*) AS messages, MAX(at) AS lastAt FROM forum_message WHERE source = ? GROUP BY room ORDER BY room', source)
  }

  /** The topics of a room, with how many messages each holds. */
  forumTopics(source: string, room: string): { topic: string; messages: number; lastAt?: string }[] {
    return this.all<{ topic: string; messages: number; lastAt?: string }>(`SELECT topic, COUNT(*) AS messages, MAX(at) AS lastAt
      FROM forum_message WHERE source = ? AND room = ? AND topic IS NOT NULL GROUP BY topic ORDER BY lastAt DESC`, source, room)
  }

  /** The Triggers of a Thread, newest first, continuing from a `<at>|<id>` cursor. */
  triggerThread(threadKey: string, limit = 50, cursor?: string): Trigger[] {
    const [at, id] = cursor?.split('|') ?? []
    return this.triggers.list()
      .filter(trigger => trigger.threads.some(ref => `${ref.source}:${ref.id}` === threadKey))
      .filter(trigger => !cursor || `${trigger.at}|${trigger.id}` < `${at}|${id}`)
      .slice(0, limit)
  }

  triggersSince(since: string): { trigger: Trigger; disposition?: TriggerDisposition }[] {
    return this.all<{ id: string; json: string }>('SELECT id, json FROM trigger WHERE at >= ? ORDER BY at DESC', since)
      .map(row => {
        const disposition = this.triggers.disposition(row.id)
        return { trigger: Store.parse<Trigger>(row.json), ...disposition ? { disposition } : {} }
      })
  }
}
