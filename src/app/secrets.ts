/** Redaction, write-only handling, and optional encryption at rest for configuration fields that carry credentials. */
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import type { FieldSpec } from './sources/kind.ts'

const ENCRYPTED = 'enc:v1.'
const KEYS = new Map<string, Buffer>()

/** Derive one AES key per configured passphrase; the secret key itself is never stored next to the ciphertext. */
const keyFor = (secret: string): Buffer => {
  const existing = KEYS.get(secret)
  if (existing) return existing
  const key = scryptSync(secret, 'superagent-settings-v1', 32)
  KEYS.set(secret, key)
  return key
}

/** Whether a stored value was produced by `encryptValue`. */
export const isEncrypted = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith(ENCRYPTED)

/** Encrypt one string with AES-256-GCM. Empty values and already-encrypted values pass through. */
export function encryptValue(value: string, secret: string | undefined): string {
  if (!secret || !value || isEncrypted(value)) return value
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', keyFor(secret), iv)
  const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return `${ENCRYPTED}${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${body.toString('base64url')}`
}

/** Decrypt one stored string. Plaintext values from older databases are returned unchanged. */
export function decryptValue(value: string, secret: string | undefined): string {
  if (!isEncrypted(value)) return value
  if (!secret) throw new Error('Stored secrets need SUPERAGENT_SECRET_KEY to be read')
  const [iv, tag, body] = value.slice(ENCRYPTED.length).split('.')
  if (!iv || !tag || !body) throw new Error('A stored secret is not in the expected encrypted form')
  try {
    const decipher = createDecipheriv('aes-256-gcm', keyFor(secret), Buffer.from(iv, 'base64url'))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('Stored secrets cannot be decrypted with the current SUPERAGENT_SECRET_KEY')
  }
}

/** Encrypt every field a Source marks secret. Non-secret fields are copied untouched. */
export function encryptFields(
  fields: readonly FieldSpec[], config: Record<string, unknown>, secret: string | undefined,
): Record<string, unknown> {
  const result = { ...config }
  for (const field of fields) {
    if (!field.secret) continue
    const value = result[field.key]
    if (typeof value === 'string') result[field.key] = encryptValue(value, secret)
  }
  return result
}

/** Decrypt every field a Source marks secret, for the in-memory configuration only. */
export function decryptFields(
  fields: readonly FieldSpec[], config: Record<string, unknown>, secret: string | undefined,
): Record<string, unknown> {
  const result = { ...config }
  for (const field of fields) {
    if (!field.secret) continue
    const value = result[field.key]
    if (typeof value === 'string') result[field.key] = decryptValue(value, secret)
  }
  return result
}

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
