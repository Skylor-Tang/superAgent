/**
 * Migrations: a file written by an older build is brought forward without losing a row, and a step that fails leaves the
 * file where it was. The old ad-hoc papering over (`PRAGMA table_info` then a guessed ALTER) could do neither.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { MIGRATIONS, SCHEMA_VERSION, runMigrations, schemaVersion } from '../src/app/migration.ts'
import { Store } from '../src/app/store.ts'

const withDir = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-migration-'))
  try { await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

const tables = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(row => row.name)

const columns = (db: DatabaseSync, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map(row => row.name)

test('a fresh file ends at the newest version, with every table and column it needs', async () => {
  await withDir(async dir => {
    const db = new DatabaseSync(join(dir, 'fresh.sqlite'))
    try {
      assert.deepEqual(runMigrations(db), MIGRATIONS.map(migration => migration.version), 'every step ran, in order')
      assert.equal(schemaVersion(db), SCHEMA_VERSION)
      assert.ok(tables(db).includes('forum_message'))
      assert.ok(columns(db, 'forum_message').includes('topic'), 'the newest step reached the column')
      assert.ok(columns(db, 'effect').includes('generation'), 'an effect row can be replaced while its handler runs')
      assert.ok(tables(db).includes('trigger_thread'), 'triggers are indexed by thread')
      assert.ok(tables(db).includes('event'), 'domain events have a durable table')
      assert.deepEqual(runMigrations(db), [], 'a second start replays nothing')

      const recorded = db.prepare("SELECT value FROM meta WHERE key = 'applied.1'").get() as { value?: string }
      assert.ok(recorded?.value, 'what landed is recorded, not just the version')
    } finally { db.close() }
  })
})

test('a file written at version 1 is brought forward with its rows intact', async () => {
  await withDir(async dir => {
    const file = join(dir, 'v1.sqlite')
    const v1 = new DatabaseSync(file)
    v1.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE forum_message (id TEXT PRIMARY KEY, source TEXT NOT NULL, room TEXT NOT NULL, at TEXT NOT NULL,
        actor TEXT NOT NULL, actor_name TEXT, human INTEGER NOT NULL, text TEXT NOT NULL, addressed TEXT, kind TEXT NOT NULL);
      INSERT INTO meta (key, value) VALUES ('schema', '1');
      INSERT INTO forum_message (id, source, room, at, actor, human, text, kind)
        VALUES ('m1', 'forum', 'general', '2026-01-01T00:00:00.000Z', 'mei', 1, '这句话不能丢', 'chat');
    `)
    v1.close()

    // The Store is what an upgrade actually goes through: it migrates before any repository reads a table.
    const store = new Store(file)
    try {
      assert.equal(store.schemaVersion(), SCHEMA_VERSION)
      const kept = store.db.prepare('SELECT text, topic FROM forum_message').all() as { text: string; topic: string | null }[]
      assert.equal(kept.length, 1, 'the row survived the upgrade')
      assert.equal(kept[0]?.text, '这句话不能丢')
      assert.equal(kept[0]?.topic, null, 'the new column starts empty rather than guessed')
    } finally { store.close() }
  })
})

test('a file that records its version in the old key-value table is upgraded in place, not treated as empty', async () => {
  await withDir(async dir => {
    const db = new DatabaseSync(join(dir, 'legacy.sqlite'))
    try {
      db.exec(`
        CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO kv (key, value) VALUES ('schema', '2');
      `)
      assert.equal(schemaVersion(db), 2, 'the old record is still read')
      assert.deepEqual(runMigrations(db), [3, 4, 5], 'only the steps after the recorded version are applied')
      assert.equal(schemaVersion(db), SCHEMA_VERSION)
    } finally { db.close() }
  })
})

test('a trigger written before the thread index is indexed on open', async () => {
  await withDir(async dir => {
    const file = join(dir, 'v3.sqlite')
    const old = new DatabaseSync(file)
    old.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE trigger (id TEXT PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, json TEXT NOT NULL);
      INSERT INTO meta (key, value) VALUES ('schema', '3');
      INSERT INTO trigger (id, at, source, json) VALUES ('t1', '2026-01-01T00:00:00.000Z', 'forum',
        '{"id":"t1","source":"forum","threads":[{"source":"forum","id":"general"}],"at":"2026-01-01T00:00:00.000Z","text":"before the index"}');
    `)
    old.close()

    const store = new Store(file)
    try {
      assert.deepEqual(store.triggerThread('forum:general').map(trigger => trigger.id), ['t1'], 'the migration backfilled the index')
    } finally { store.close() }
  })
})

test('a step that fails rolls back, leaving the file at the version that landed', async () => {
  await withDir(async dir => {
    const db = new DatabaseSync(join(dir, 'broken.sqlite'))
    try {
      runMigrations(db)
      const broken = [
        ...MIGRATIONS,
        {
          version: SCHEMA_VERSION + 1, what: 'a step that cannot finish',
          up: (handle: DatabaseSync) => { handle.exec('CREATE TABLE half_done (id TEXT)'); throw new Error('nope') },
        },
      ]
      assert.throws(() => runMigrations(db, broken), /a step that cannot finish.*nope/)

      assert.equal(schemaVersion(db), SCHEMA_VERSION, 'the version did not move')
      assert.ok(!tables(db).includes('half_done'), 'the half-finished table was rolled back')
    } finally { db.close() }
  })
})
