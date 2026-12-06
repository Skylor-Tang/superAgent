/**
 * Settings: revisioned blocks with validation, and the one place a Policy change is turned into its consequences.
 *
 * A save names the revision it started from, so two edits never silently overwrite each other. Only a panel save may change
 * the execution environment, and a Policy save is what tells live Tickets that the rules they run under moved.
 */
import { DEFAULTS, policyEffects, policyVersion, validateBlock,
  type Settings as AppSettings, type SettingsBlock, type SettingsOrigin } from './policy.ts'
import type { Store, SettingsVersion } from './store.ts'
import { redactLlm, type LlmEndpoint, type LlmSettings } from './llm.ts'
import { decryptFields, decryptValue, encryptFields, encryptValue, mergeSecrets, redactFields } from './secrets.ts'
import type { FieldSpec } from './sources/kind.ts'
import type { EngineForSettings } from '../core/engine.ts'
import type { SourceRegistry } from './registry.ts'
import type { HealthBoard } from './health.ts'

export class RevisionConflict extends Error {
  readonly revision: number
  constructor(revision: number) {
    super(`Settings changed since revision ${revision}`)
    this.name = 'RevisionConflict'
    this.revision = revision
  }
}

export class Settings {
  private readonly store: Store
  private readonly registry: SourceRegistry
  private readonly health: HealthBoard
  private readonly secretKey?: string
  private engine?: EngineForSettings

  constructor(store: Store, registry: SourceRegistry, health: HealthBoard, secretKey?: string) {
    this.store = store
    this.registry = registry
    this.health = health
    this.secretKey = secretKey
    for (const kind of registry.kindsList()) this.health.claim(`sync:${kind.id}`, 'a Source', `settings:${kind.id}`)
  }

  attach(engine: EngineForSettings): void { this.engine = engine }

  /** The current settings, with every block read on its own so one stale block cannot poison another. */
  current(): AppSettings {
    const read = <T>(name: SettingsBlock, fallback: T): T => this.store.kvGetJson<T>(`settings-block:${name}`) ?? fallback
    const policy = read<AppSettings['policy']>('policy', DEFAULTS.policy)
    const evalBlock = read<AppSettings['eval']>('eval', DEFAULTS.eval)
    const executor = read<AppSettings['executor']>('executor', DEFAULTS.executor)
    // Source blocks are read straight from the Store: asking the registry here would make the registry ask Settings,
    // which asks the registry again. The registry canonicalises each config with its kind when it needs one.
    const sources: AppSettings['sources'] = {}
    for (const key of this.store.kvKeys('settings-block:source:')) {
      const id = key.slice('settings-block:source:'.length)
      const stored = read<AppSettings['sources'][string]>(`source:${id}`, { enabled: true, config: {} })
      const config = stored.config ?? {}
      sources[id] = { enabled: stored.enabled ?? true, config: decryptFields(this.fieldsOf(id, config), config, this.secretKey) }
    }
    const paused = read<boolean>('pause', DEFAULTS.paused)
    const rawLlm = read<LlmSettings>('llm', DEFAULTS.llm)
    const llm = {
      judge: { ...rawLlm.judge, apiKey: decryptValue(rawLlm.judge.apiKey, this.secretKey) },
      worker: { ...rawLlm.worker, apiKey: decryptValue(rawLlm.worker.apiKey, this.secretKey) },
    }
    return { paused, sources, policy, eval: evalBlock, executor, llm }
  }

  version(): string { return policyVersion(this.current()) }
  revision(): number { return this.store.settingsRevision() }
  history(limit = 50): SettingsVersion[] { return this.store.settingsVersions(limit) }

  /**
   * Save one block. The previous Policy is kept just long enough to work out which Tickets the change bears on, and the
   * Engine records that as an Input on each of them.
   * @throws RevisionConflict when the save started from a revision another save replaced.
   */
  save(block: SettingsBlock, value: unknown, revision: number, origin: SettingsOrigin): { revision: number; settings: AppSettings } {
    if (revision !== this.revision()) throw new RevisionConflict(revision)
    // The panel never receives a key, so a save that omits one is saying "keep it", and `null` is how it says "remove it".
    const prepared = block === 'llm' ? this.mergeLlm(value)
      : block.startsWith('source:') ? this.mergeSource(block.slice('source:'.length), value)
        : value
    const result = validateBlock(block, prepared)
    if (!result.ok) throw new Error(result.errors.join('; '))
    if (block.startsWith('source:')) {
      const kind = this.sourceKind(block.slice('source:'.length))
      const config = prepared && typeof prepared === 'object' && 'config' in prepared ? prepared.config : undefined
      if (kind && config !== undefined) kind.validate(config)
    }
    const before = this.current()
    const beforeVersion = policyVersion(before)
    // The history is read by the panel, so a key must never be written into it.
    const recorded = block === 'llm' ? JSON.stringify(redactLlm(prepared as LlmSettings))
      : block.startsWith('source:') ? JSON.stringify(this.redactSource(block.slice('source:'.length), prepared))
        : JSON.stringify(prepared)
    const next = this.store.settingsSave(block, recorded, new Date().toISOString(), origin, `${block} saved`, this.encrypted(block, prepared))
    const settings = this.current()
    const afterVersion = policyVersion(settings)
    if (beforeVersion !== afterVersion && this.engine) {
      // The change is recorded and delivered; it never cancels a running Ticket, because a cancelled change leaves half work.
      const effects = policyEffects(this.store.tickets.open(), before, settings, () => this.registry)
      this.engine.policyChanged(beforeVersion, afterVersion, effects)
    }
    this.health.ok('settings', 'saved')
    return { revision: next, settings }
  }

  /** A Source kind's secret fields, by instance id or by the `kind` named in its config. */
  private fieldsOf(id: string, config: Record<string, unknown>): readonly FieldSpec[] {
    const named = typeof config.kind === 'string' ? config.kind : id
    return this.registry.kind(id)?.fields ?? this.registry.kind(named)?.fields ?? []
  }

  /** The value actually written to SQLite: secret fields are encrypted when a key is configured. */
  private encrypted(block: SettingsBlock, prepared: unknown): unknown {
    if (block === 'llm') {
      const llm = prepared as LlmSettings
      return {
        judge: { ...llm.judge, apiKey: encryptValue(llm.judge.apiKey, this.secretKey) },
        worker: { ...llm.worker, apiKey: encryptValue(llm.worker.apiKey, this.secretKey) },
      }
    }
    if (block.startsWith('source:')) {
      const value = prepared as { config?: Record<string, unknown> }
      const config = value.config ?? {}
      return { ...value, config: encryptFields(this.fieldsOf(block.slice('source:'.length), config), config, this.secretKey) }
    }
    return prepared
  }

  /** A Source kind by instance id, even when an instance has a custom id rather than the kind's own. */
  private sourceKind(id: string) {
    return this.registry.kind(id) ?? this.registry.instance(id)?.kind
  }

  /** Fill in secret Source fields the panel could not send: empty keeps the stored value, `null` clears it. */
  private mergeSource(id: string, value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const block = value as { config?: Record<string, unknown> }
    const fields = this.sourceKind(id)?.fields ?? []
    const stored = this.current().sources[id]?.config ?? {}
    return { ...block, config: mergeSecrets(fields, block.config ?? {}, stored) }
  }

  /** The Source block as the panel's history may read it, with every secret field blanked. */
  private redactSource(id: string, value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value
    const block = value as { config?: Record<string, unknown> }
    const fields = this.sourceKind(id)?.fields ?? []
    return { ...block, config: redactFields(fields, block.config ?? {}).config }
  }

  /** Pause or resume processing. A separate setting, deliberately not part of the Policy version. */
  pause(paused: boolean, origin: SettingsOrigin = 'panel'): number {
    const revision = this.store.settingsSave('pause', JSON.stringify(paused), new Date().toISOString(), origin,
      paused ? 'processing paused' : 'processing resumed', paused)
    this.health.ok('settings', paused ? 'paused' : 'running')
    return revision
  }

  /**
   * Fill in the parts of an `llm` save the panel could not send: the key it was never given stays, unless the save says
   * `null`, which is how a person removes a key they can no longer see.
   */
  private mergeLlm(value: unknown): LlmSettings {
    const current = this.current().llm
    const merge = (name: 'judge' | 'worker', raw: unknown): LlmEndpoint => {
      const stored = current[name]
      if (!raw || typeof raw !== 'object') return { ...stored }
      const part = raw as Partial<LlmEndpoint> & { apiKey?: string | null }
      const apiKey = part.apiKey === null
        ? ''
        : typeof part.apiKey === 'string' && part.apiKey.trim() ? part.apiKey.trim() : stored.apiKey
      return {
        baseUrl: typeof part.baseUrl === 'string' ? part.baseUrl.trim() : stored.baseUrl,
        model: typeof part.model === 'string' ? part.model.trim() : stored.model,
        apiKey,
      }
    }
    const parts = (value ?? {}) as Record<string, unknown>
    return { judge: merge('judge', parts.judge), worker: merge('worker', parts.worker) }
  }

}
