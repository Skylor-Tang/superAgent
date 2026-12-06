/** A full backup still works when its temporary staging directory lives inside the state directory. */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStateArchive } from '../src/app/archive.ts'
import { Store } from '../src/app/store.ts'
import { list } from 'tar'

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

test('the default project archive does not copy other projects live databases', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-archive-nested-'))
  const store = new Store(join(stateDir, 'superagent.sqlite'))
  try {
    mkdirSync(join(stateDir, 'projects', 'other'), { recursive: true })
    writeFileSync(join(stateDir, 'projects', 'other', 'superagent.sqlite'), 'not a live db')
    mkdirSync(join(stateDir, 'work'), { recursive: true })
    writeFileSync(join(stateDir, 'work', 'note.txt'), 'artifact')
    const archive = await createStateArchive(stateDir, store)
    const entries: string[] = []
    await list({ file: archive.file, onReadEntry: entry => { entries.push(entry.path) } })
    const paths = entries.map(path => path.replace(/^\.\//, ''))
    assert.ok(paths.includes('superagent.sqlite'))
    assert.ok(paths.includes('work/note.txt'))
    assert.ok(!paths.some(path => path === 'projects' || path.startsWith('projects/')))
    archive.cleanup()
  } finally {
    store.close()
    rmSync(stateDir, { recursive: true, force: true })
  }
})
