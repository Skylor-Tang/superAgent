/** The contract between the shell and a page. Kept in its own module so a page never imports the shell back. */
import type { State } from './types.ts'

export type PageId = 'overview' | 'source' | 'trigger' | 'eval' | 'execution' | 'settings'

export interface PageProps {
  /** The header's facts, refreshed every two seconds; undefined until the first read. */
  state: State | undefined
  /** Ask the shell to re-read its counts, after a command that changes them. */
  reload: () => void
  /** A quiet, short confirmation at the bottom of the screen. */
  notify: (text: string, error?: boolean) => void
  go: (page: PageId, param?: string, query?: URLSearchParams) => void
  /** The route's second segment, such as a thread key or a ticket id. */
  param?: string
  /** The hash's query, for a page that can open a specific room, topic or filter. */
  query?: URLSearchParams
}
