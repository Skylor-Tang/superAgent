/**
 * Process-tree termination for the worker and the executor.
 *
 * `child.kill()` stops only the process it names. A command run through `sh -c` usually has descendants, and on Windows a
 * surviving descendant keeps the working directory locked long after the direct child is gone. Stopping a turn therefore
 * means stopping the tree and waiting for that to finish, not just signalling the shell.
 */
import { spawn, type ChildProcess } from 'node:child_process'

/** Kill `child` and everything it started. Resolves once the kill has been issued. */
export async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (!pid) return
  if (process.platform === 'win32') {
    // `/T` includes descendants; `/F` terminates them even when they ignore a polite request.
    const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
    const { promise, resolve } = Promise.withResolvers<void>()
    killer.once('close', resolve)
    killer.once('error', () => {
      try { child.kill('SIGKILL') } catch { /* already gone */ }
      resolve()
    })
    await promise
    return
  }
  // Spawned detached on POSIX, so the pid is the process-group id and the negative signal reaches the whole tree.
  try { process.kill(-pid, 'SIGKILL') } catch {
    try { child.kill('SIGKILL') } catch { /* already gone */ }
  }
}
