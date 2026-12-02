import { createHash } from 'node:crypto'

/**
 * Stable id derived from its inputs: equal inputs give equal ids, so a command that runs twice writes the same records
 * instead of a second one. This is the whole idempotence story of the domain.
 */
export function key(...parts: (string | number)[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 16)
}
