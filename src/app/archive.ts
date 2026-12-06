/**
 * A complete state archive: one consistent SQLite snapshot plus the ticket work directories.
 *
 * The SQLite-only backup is enough to restore the domain, but not the artifacts an operator needs to inspect a turn. This
 * archive stages a copy of the state directory, replaces the live database with a `VACUUM INTO` snapshot, and lets the
 * cross-platform `tar` package write a single gzip file, so a Windows host does not need a system tar binary.
 */
import { create } from 'tar'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import type { Store } from './store.ts'

const EXCLUDED = new Set(['superagent.sqlite', 'superagent.sqlite-wal', 'superagent.sqlite-shm', 'superagent.sqlite-journal'])

export interface StateArchive { file: string; cleanup: () => void }

export async function createStateArchive(stateDir: string, store: Store): Promise<StateArchive> {
  const staging = mkdtempSync(join(tmpdir(), 'superagent-state-'))
  const file = `${staging}.tar.gz`
  const stagingPath = resolve(staging)
  const filePath = resolve(file)
  try {
    // Copy one entry at a time. `cpSync(stateDir, staging)` refuses to run when the temporary directory is inside the
    // state directory (for example `SUPERAGENT_STATE_DIR=/tmp`), even if its filter would skip that entry.
    // The default project's state directory also hosts the registry and other projects. Their live SQLite files are
    // deliberately not copied here: a project archive is per project, and a live DB must be snapshotted through `Store`.
    const nestedProjects = existsSync(join(stateDir, 'projects'))
    for (const name of readdirSync(stateDir)) {
      if (name === basename(staging)) continue
      if (nestedProjects && name === 'projects') continue
      cpSync(join(stateDir, name), join(staging, name), {
        recursive: true,
        filter: source => {
          const absolute = resolve(source)
          if (absolute === stagingPath || absolute.startsWith(stagingPath + sep) || absolute === filePath) return false
          return !EXCLUDED.has(basename(source))
        },
      })
    }
    store.backup(join(staging, 'superagent.sqlite'))
    await create({ gzip: true, file, cwd: staging }, ['.'])
    return { file, cleanup: () => { rmSync(staging, { recursive: true, force: true }); rmSync(file, { force: true }) } }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    rmSync(file, { force: true })
    throw error
  }
}
