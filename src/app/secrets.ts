/** Redaction and write-only handling for Source configuration fields that carry credentials. */
import type { FieldSpec } from './sources/kind.ts'

/** What the panel may know about a stored secret: whether one is set, and a hint at its end. */
export interface SecretView { has: boolean; hint: string }

/**
 * Replace every secret field's value with an empty string and report whether one was stored. The panel never receives the
 * secret itself; a save that submits an empty secret means "keep it", as the LLM endpoints already do.
 */
export function redactFields(fields: readonly FieldSpec[], config: Record<string, unknown>): {
  config: Record<string, unknown>
  secrets: Record<string, SecretView>
} {
  const redacted: Record<string, unknown> = { ...config }
  const secrets: Record<string, SecretView> = {}
  for (const field of fields) {
    if (!field.secret) continue
    const value = redacted[field.key]
    const has = typeof value === 'string' && value.length > 0
    secrets[field.key] = { has, hint: has && value.length >= 8 ? `…${value.slice(-4)}` : '' }
    redacted[field.key] = ''
  }
  return { config: redacted, secrets }
}

/**
 * Merge a submitted Source configuration with the stored one for secret fields: absent or empty keeps the stored value,
 * `null` clears it, and a non-empty string replaces it.
 */
export function mergeSecrets(
  fields: readonly FieldSpec[], submitted: Record<string, unknown>, stored: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...submitted }
  for (const field of fields) {
    if (!field.secret) continue
    const value = merged[field.key]
    if (value === null) merged[field.key] = ''
    else if (typeof value !== 'string' || !value.trim()) merged[field.key] = stored[field.key] ?? ''
    else merged[field.key] = value.trim()
  }
  return merged
}
