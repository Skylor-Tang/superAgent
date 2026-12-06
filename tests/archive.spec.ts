/** A full backup still works when its temporary staging directory lives inside the state directory. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStateArchive } from '../src/app/archive.ts'
import { Store } from '../src/app/store.ts'

test('a full backup stages inside the state directory without copying itself', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-archive-'))
  const previous = { TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP }
  process.env.TMPDIR = stateDir
  process.env.TMP = stateDir
  process.env.TEMP = stateDir
  const store = new Store(join(stateDir, 'superagent.sqlite'))
  try {
    const archive = await createStateArchive(stateDir, store)
    assert.ok(statSync(archive.file).size > 0, 'the archive has bytes')
    archive.cleanup()
  } finally {
    store.close()
    if (previous.TMPDIR === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous.TMPDIR
    if (previous.TMP === undefined) delete process.env.TMP
    else process.env.TMP = previous.TMP
    if (previous.TEMP === undefined) delete process.env.TEMP
    else process.env.TEMP = previous.TEMP
    rmSync(stateDir, { recursive: true, force: true })
  }
})
