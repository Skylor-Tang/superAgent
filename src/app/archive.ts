/**
 * A complete state archive: one consistent SQLite snapshot plus the ticket work directories.
 *
 * The SQLite-only backup is enough to restore the domain, but not the artifacts an operator needs to inspect a turn. This
 * archive stages a copy of the state directory, replaces the live database with a `VACUUM INTO` snapshot, and lets the
 * system tar write a single gzip file. `tar` is present on Linux/macOS and in the container image; a host without it gets
 * an explicit error rather than a partial download.
 */
import { spawn } from 'node:child_process'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Store } from './store.ts'

const EXCLUDED = new Set(['superagent.sqlite', 'superagent.sqlite-wal', 'superagent.sqlite-shm', 'superagent.sqlite-journal'])

export interface StateArchive { file: string; cleanup: () => void }

export async function createStateArchive(stateDir: string, store: Store): Promise<StateArchive> {
  const staging = mkdtempSync(join(tmpdir(), 'superagent-state-'))
  const file = `${staging}.tar.gz`
  try {
    cpSync(stateDir, staging, {
      recursive: true,
      filter: source => !EXCLUDED.has(basename(source)),
    })
    store.backup(join(staging, 'superagent.sqlite'))
    await new Promise<void>((resolve, reject) => {
      const child = spawn('tar', ['-czf', file, '-C', staging, '.'], { stdio: ['ignore', 'ignore', 'pipe'] })
      let error = ''
      child.stderr?.on('data', chunk => { error += String(chunk) })
      child.on('error', reject)
      child.on('close', code => code === 0
        ? resolve()
        : reject(new Error(`tar failed (${code ?? 'signal'}): ${error.trim().slice(-300)}`)))
    })
    return { file, cleanup: () => { rmSync(staging, { recursive: true, force: true }); rmSync(file, { force: true }) } }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    rmSync(file, { force: true })
    throw error
  }
}
