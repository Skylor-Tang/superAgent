/**
 * Source kinds and the configuration blocks they need.
 *
 * Seeding runs once, on a brand-new database. A kind added afterwards used to stay invisible for ever — registered in code,
 * absent from the panel, no admission row, impossible to configure — which is what happened to the GitHub Source on an
 * install that predated it. The fix is that each kind describes its own starting point and the runtime fills in gaps on
 * every start, so these tests are about that contract rather than about any one kind.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../src/app/runtime.ts'
import { createViews } from '../src/app/views.ts'

const withDir = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-sources-'))
  try { await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** One runtime over `stateDir`, started and stopped, so a test can restart it and see what the start did. */
const open = async (stateDir: string, run: (runtime: Runtime) => Promise<void> | void): Promise<void> => {
  const runtime = new Runtime({ stateDir })
  await runtime.start()
  try { await run(runtime) } finally { await runtime.stop() }
}

test('every registered kind can describe the instance it starts with, and that instance is valid', async () => {
  await withDir(async dir => {
    await open(dir, runtime => {
      const kinds = runtime.registry.kindsList()
      assert.ok(kinds.length >= 3, 'the runtime registers its kinds')
      for (const kind of kinds) {
        assert.equal(typeof kind.defaults, 'function', `${kind.id} cannot describe a starting point`)
        const defaults = kind.defaults!()
        assert.equal(typeof defaults.enabled, 'boolean', `${kind.id} must say whether it starts on`)
        // The kind has to accept its own default: otherwise a fresh install would show a broken configuration.
        const config = kind.validate(defaults.config)
        assert.ok(kind.scopes(config).length > 0, `${kind.id} exposes no receiving scope by default`)
      }
    })
  })
})

test('a database seeded before a kind existed gets its block on the next start', async () => {
  await withDir(async dir => {
    await open(dir, runtime => {
      // Exactly the state of an install created before this kind was written.
      runtime.store.db.prepare('DELETE FROM kv WHERE key = ?').run('settings-block:source:github')
      assert.equal(createViews(runtime).sources().instances.some(instance => instance.id === 'github'), false,
        'with no block the kind is invisible, which is the bug')
    })

    await open(dir, runtime => {
      const listed = createViews(runtime).sources().instances.find(instance => instance.id === 'github')
      assert.ok(listed, 'the kind reaches an install that never had it')
      assert.equal(listed.enabled, false, 'it arrives switched off')
      assert.equal(listed.problem, undefined, 'and valid, not shown as a broken configuration')
      assert.deepEqual(runtime.settings.current().sources.github?.config, runtime.registry.kind('github')!.defaults!().config)
      const recorded = runtime.store.settingsVersions(5).find(row => row.summary.includes('source:github'))
      assert.equal(recorded?.origin, 'sync', 'a filled-in block is recorded like the rest of the seeding')
    })
  })
})

test('a hook post with an idempotency id is stored once', async () => {
  await withDir(async dir => {
    await open(dir, async runtime => {
      const revision = runtime.settings.revision()
      runtime.settings.save('source:hook', {
        enabled: true,
        config: { kind: 'hook', sink: '', observeAll: true, threads: [{ id: 'inbox', name: 'Inbox' }] },
      }, revision, 'tool')
      const input = { scope: 'inbox', actor: 'mei', actorName: 'Mei', text: 'hello', human: true, id: 'event-1' }
      const first = await runtime.registry.post('hook', input)
      const second = await runtime.registry.post('hook', input)
      assert.equal(first.triggerId, second.triggerId, 'the retry names the same Trigger')
      assert.equal(runtime.store.triggers.list().filter(trigger => trigger.source === 'hook').length, 1, 'and the Trigger was stored once')
    })
  })
})

test('the settings view shows the canonical Source configuration', async () => {
  await withDir(async dir => {
    await open(dir, runtime => {
      const config = runtime.registry.kind('github')!.defaults!().config
      runtime.settings.save('source:github', {
        enabled: true,
        config: { ...config, agent: '@superagent' },
      }, runtime.settings.revision(), 'panel')
      const view = createViews(runtime).settings().sources.find(source => source.id === 'github')
      assert.equal(view?.config.agent, 'superagent', 'the form reads the configuration the kind actually uses')
    })
  })
})

test('a block that already exists is never overwritten by a start', async () => {
  await withDir(async dir => {
    await open(dir, runtime => {
      runtime.settings.save('source:github', {
        enabled: true,
        config: { ...runtime.registry.kind('github')!.defaults!().config, repo: 'acme/web' },
      }, runtime.settings.revision(), 'panel')
    })

    await open(dir, runtime => {
      assert.equal(runtime.settings.current().sources.github?.config.repo, 'acme/web', 'the configured instance survived')
      assert.equal(runtime.settings.current().sources.github?.enabled, true, 'including the switch a person set')
    })
  })
})
