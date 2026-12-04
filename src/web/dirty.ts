/**
 * A tiny cross-page guard for settings drafts. Forms register whether they are dirty; navigation asks this module before
 * it throws the draft away. StrictMode's mount/unmount pass is balanced by the effect cleanup.
 */
import { useEffect } from 'react'

let dirty = 0

export const hasDirtyDraft = (): boolean => dirty > 0

export function useDirtyDraft(value: boolean): void {
  useEffect(() => {
    if (!value) return
    dirty++
    return () => { dirty-- }
  }, [value])
}
