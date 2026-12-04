/**
 * Migrations: the schema's own history, applied in order and recorded once it lands.
 *
 * Every change to a table is a numbered step, never an edit to an earlier one: a database written by an older build is
 * brought forward by replaying only the steps it has not seen, so an upgrade never asks a person to delete their state.
 * A step runs inside a transaction together with the version it reaches, so a step that fails leaves the file exactly as
 * it was and the next start tries it again.
 *
 * The `meta` table holds the version. `kv.schema` is what earlier builds wrote, and is still read so those files upgrade
 * in place instead of being treated as empty.
 */
import type { DatabaseSync } from 'node:sqlite'

/** One irreversible step forward: what it reaches, what it does, and how. */
export interface Migration {
  /** The version this step brings the file to. Steps run in ascending order. */
  version: number
  /** What changes, in words someone reading a half-finished upgrade can act on. */
  what: string
  up(db: DatabaseSync): void
}

/** Whether a table exists yet, so a step can be written without depending on another step having run. */
const hasTable = (db: DatabaseSync, table: string): boolean =>
  db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined

/**
 * Whether `forum_message` already has `topic`. The statement is written out rather than built from a name: SQLite cannot
 * parameterise an identifier, so a migration spells the table it touches instead of accepting one.
 */
const forumMessageColumns = (db: DatabaseSync): string[] =>
  (db.prepare('PRAGMA table_info(forum_message)').all() as { name: string }[]).map(found => found.name)

/** Add `forum_message.topic` unless it is there, which is the one shape a step of this kind needs. */
const addForumTopic = (db: DatabaseSync): void => {
  if (!hasTable(db, 'forum_message')) return
  if (forumMessageColumns(db).includes('topic')) return
  db.exec('ALTER TABLE forum_message ADD COLUMN topic TEXT')
}

/** Columns of the durable effect queue, guarded because a file may predate it. */
const effectColumns = (db: DatabaseSync): string[] =>
  (db.prepare('PRAGMA table_info(effect)').all() as { name: string }[]).map(found => found.name)

/** Add `effect.generation` unless it is there, so a row replaced while a handler runs is a different row. */
const addEffectGeneration = (db: DatabaseSync): void => {
  if (!hasTable(db, 'effect')) return
  if (effectColumns(db).includes('generation')) return
  db.exec('ALTER TABLE effect ADD COLUMN generation INTEGER NOT NULL DEFAULT 0')
}

/**
 * The steps, oldest first. A step already applied is never replayed, so its `up` may assume the file is at
 * `version - 1` — except for the column guards above, which exist because an older build patched some of them ad hoc.
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    what: 'the first schema: every table the Engine writes',
    up(db) {
      db.exec(`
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
          actor TEXT NOT NULL, actor_name TEXT, human INTEGER NOT NULL, text TEXT NOT NULL, addressed TEXT, kind TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS forum_room ON forum_message (source, room, at);
      `)
    },
  },
  {
    version: 2,
    what: 'a forum message remembers which topic inside its room it belongs to',
    up(db) { addForumTopic(db) },
  },
  {
    version: 3,
    what: 'an effect row replaced while a handler runs is a new generation',
    up(db) { addEffectGeneration(db) },
  },
  {
    version: 4,
    what: 'triggers are indexed by thread and the hot pass reads have indexes',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS trigger_thread (thread TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL,
          PRIMARY KEY (thread, id));
        CREATE INDEX IF NOT EXISTS trigger_thread_at ON trigger_thread (thread, at);
      `)
      if (hasTable(db, 'trigger')) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS trigger_at ON trigger (at);
          CREATE INDEX IF NOT EXISTS trigger_source ON trigger (source);
          INSERT OR IGNORE INTO trigger_thread (thread, id, at)
            SELECT json_extract(j.value, '$.source') || ':' || json_extract(j.value, '$.id'), t.id, t.at
            FROM trigger t, json_each(t.json, '$.threads') j
        `)
      }
      if (hasTable(db, 'ticket')) db.exec('CREATE INDEX IF NOT EXISTS ticket_open ON ticket (open); CREATE INDEX IF NOT EXISTS ticket_active ON ticket (active)')
      if (hasTable(db, 'thread')) db.exec('CREATE INDEX IF NOT EXISTS thread_active ON thread (active)')
      if (hasTable(db, 'decision')) db.exec(`
        CREATE INDEX IF NOT EXISTS decision_at ON decision (at);
        CREATE INDEX IF NOT EXISTS decision_kind ON decision (json_extract(json, '$.kind'), at)
      `)
    },
  },
  {
    version: 5,
    what: 'domain events are kept for the activity strip, bounded to recent history',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS event (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          at TEXT NOT NULL,
          type TEXT NOT NULL,
          json TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS event_seq ON event (seq);
      `)
    },
  },
]

/** The newest version this build knows, which is what a fresh file ends at. */
export const SCHEMA_VERSION = MIGRATIONS.reduce((newest, migration) => Math.max(newest, migration.version), 0)

/** What the file says its version is, or 0 when it has never been migrated. */
export const schemaVersion = (db: DatabaseSync): number => {
  if (hasTable(db, 'meta')) {
    const recorded = db.prepare("SELECT value FROM meta WHERE key = 'schema'").get() as { value?: string } | undefined
    if (recorded?.value !== undefined) return Number(recorded.value) || 0
  }
  // A file written before `meta` existed records its version in the key-value table.
  if (!hasTable(db, 'kv')) return 0
  const legacy = db.prepare("SELECT value FROM kv WHERE key = 'schema'").get() as { value?: string } | undefined
  return legacy?.value === undefined ? 0 : Number(legacy.value) || 0
}

/**
 * Bring `db` to the newest version this build knows, one step at a time.
 * @returns the versions that were applied, in order — empty when the file was already current.
 * @throws when a step fails, after rolling it back: the file stays at the last version that landed.
 */
export const runMigrations = (db: DatabaseSync, migrations: Migration[] = MIGRATIONS): number[] => {
  db.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const from = schemaVersion(db)
  const pending = migrations.filter(migration => migration.version > from).sort((a, b) => a.version - b.version)
  const applied: number[] = []
  for (const migration of pending) {
    // The step and the version it reaches land together, so a crash cannot record a step that did not finish.
    db.exec('BEGIN')
    try {
      migration.up(db)
      const at = new Date().toISOString()
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run('schema', String(migration.version))
      db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(`applied.${migration.version}`, `${at} ${migration.what}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw new Error(`schema migration ${migration.version} (${migration.what}) failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    applied.push(migration.version)
  }
  return applied
}
