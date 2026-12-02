/**
 * Settings: revisioned blocks with validation, and the one place a Policy change is turned into its consequences.
 *
 * A save names the revision it started from, so two edits never silently overwrite each other. Only a panel save may change
 * the execution environment, and a Policy save is what tells live Tickets that the rules they run under moved.
 */
import { DEFAULTS, policyEffects, policyVersion, validateBlock,
  type Settings as AppSettings, type SettingsBlock, type SettingsOrigin } from './policy.ts'
import type { Store, SettingsVersion } from './store.ts'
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

/** The blocks that decide who may originate work; a save of one of them can change the Policy version. */
const POLICY_BLOCKS: SettingsBlock[] = ['policy', 'eval']

export class Settings {
  private readonly store: Store
  private readonly registry: SourceRegistry
  private readonly health: HealthBoard
  private engine?: EngineForSettings

  constructor(store: Store, registry: SourceRegistry, health: HealthBoard) {
    this.store = store
    this.registry = registry
    this.health = health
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
      sources[id] = { enabled: stored.enabled ?? true, config: stored.config ?? {} }
    }
    const paused = read<boolean>('pause', DEFAULTS.paused)
    return { paused, sources, policy, eval: evalBlock, executor }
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
    const result = validateBlock(block, value)
    if (!result.ok) throw new Error(result.errors.join('; '))
    const before = this.current()
    const beforeVersion = policyVersion(before)
    const next = this.store.settingsSave(block, JSON.stringify(value), new Date().toISOString(), origin, `${block} saved`, value)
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

  /** Pause or resume processing. A separate setting, deliberately not part of the Policy version. */
  pause(paused: boolean, origin: SettingsOrigin = 'panel'): number {
    const revision = this.store.settingsSave('pause', JSON.stringify(paused), new Date().toISOString(), origin,
      paused ? 'processing paused' : 'processing resumed', paused)
    this.health.ok('settings', paused ? 'paused' : 'running')
    return revision
  }

  /** Whether a save changes which accounts or repositories setup reads; the runtime restarts when it does. */
  static changesSetup(block: SettingsBlock): boolean {
    return block.startsWith('source:') || block === 'executor'
  }

  isPolicyBlock(block: SettingsBlock): boolean { return POLICY_BLOCKS.includes(block) }
}
