/**
 * The Source registry: the installed kinds, the configured instances, and the one place generic code reaches a Source.
 *
 * The domain never learns a Source's words. It asks the registry one question — does any Source listen to this? — and the
 * registry answers by pairing the Trigger's Source id with its kind and that instance's configuration. Generic code
 * therefore works for a Source written later, and a broken instance disables itself instead of breaking the runtime.
 */
import type { ScopeResult, SourceScope, OutboundMessage, ReplyStatus } from '../core/ports.ts'
import type { Trigger } from '../core/model.ts'
import type { Settings } from './policy.ts'
import type { SourceKind, ReceivingScope } from './sources/kind.ts'
import type { SourceContext } from './sources/context.ts'
import type { Store } from './store.ts'
import type { HealthBoard } from './health.ts'
import type { EngineForSources } from '../core/engine.ts'

export interface SourceInstanceView {
  id: string
  kind: SourceKind
  enabled: boolean
  config: Record<string, unknown>
  /** Set when the stored configuration does not validate; the instance is disabled. */
  problem?: string
  scopes: ReceivingScope[]
}

export class SourceRegistry implements SourceScope {
  private readonly kindsById = new Map<string, SourceKind>()
  private engine?: EngineForSources
  private readonly store: Store
  private readonly health: HealthBoard
  private readonly settings: () => Settings
  private readonly shutdown = new AbortController()

  constructor(store: Store, health: HealthBoard, settings: () => Settings) {
    this.store = store
    this.health = health
    this.settings = settings
  }

  /** Bind the Engine's Source role after construction, so a Source never needs the Engine to be built first. */
  attach(engine: EngineForSources): void { this.engine = engine }

  /** Abort in-flight Source calls; a stop must not wait for a network timeout. */
  stop(): void { this.shutdown.abort(new Error('superagent stopped')) }

  register(kind: SourceKind): void {
    if (this.kindsById.has(kind.id)) throw new Error(`Source kind ${kind.id} is registered twice`)
    this.kindsById.set(kind.id, kind)
    this.health.claim(`source:${kind.id}`, 'a Source', `registry:${kind.id}`)
  }

  kindsList(): SourceKind[] { return [...this.kindsById.values()] }
  kind(id: string): SourceKind | undefined { return this.kindsById.get(id) }

  /** Every configured instance, with the kind's verdict on its configuration. */
  instances(): SourceInstanceView[] {
    const settings = this.settings()
    return Object.entries(settings.sources).flatMap(([id, instance]) => {
      const kind = this.kindOf(id)
      if (!kind) return []
      let config = instance.config
      let problem: string | undefined
      try {
        config = kind.validate(instance.config)
      } catch (error) {
        problem = error instanceof Error ? error.message : String(error)
      }
      let scopes: ReceivingScope[] = []
      try { scopes = kind.scopes(config) } catch { scopes = [] }
      return [{ id, kind, enabled: instance.enabled && !problem, config, ...problem ? { problem } : {}, scopes }]
    })
  }

  instance(id: string): SourceInstanceView | undefined { return this.instances().find(view => view.id === id) }

  /** The kind of an instance is its `kind` config field, falling back to the id, so `forum` and `hook` work out of the box. */
  private kindOf(id: string): SourceKind | undefined {
    const instance = this.settings().sources[id]
    const named = typeof instance?.config?.kind === 'string' ? instance.config.kind : id
    return this.kindsById.get(named)
  }

  /** The receiving scopes of one instance, each naming a row of the admission table. */
  scopes(sourceId: string): ReceivingScope[] { return this.instance(sourceId)?.scopes ?? [] }

  /**
   * Whether the Source listens to a Trigger. `meta.scope` names the receiving scope the Source recorded; `observed` says
   * whether that scope receives messages not addressed to the agent.
   */
  scope(input: { source: string; meta: Record<string, unknown> }): ScopeResult {
    const instance = this.instance(input.source)
    if (!instance) return { listened: false, reason: 'unknownSource' }
    if (!this.settings().sources[input.source]?.enabled) return { listened: false, reason: 'sourceOff' }
    if (instance.problem) return { listened: false, reason: 'sourceInvalid' }
    return instance.kind.scope(instance.config, { meta: input.meta } as Pick<Trigger, 'meta' | 'addressed'>)
  }

  /** Post a message through the Source's Channel. A kind that is not installed makes the message wait, never vanish. */
  async send(message: OutboundMessage): Promise<'sent' | 'gone' | 'waiting'> {
    const instance = this.instance(message.channel.source)
    if (!instance || !instance.kind.send) return 'waiting'
    if (!this.settings().sources[message.channel.source]?.enabled) return 'waiting'
    try {
      const result = await instance.kind.send(this.context(instance.id), instance.config, message)
      if (result === 'sent') this.health.ok(`source:${instance.kind.id}`)
      return result
    } catch (error) {
      this.health.fail(`source:${instance.kind.id}`, error instanceof Error ? error.message : String(error))
      throw error
    }
  }

  /** A message a person wrote in the panel, for a Source whose write side is part of this product. */
  async post(sourceId: string, input: { scope: string; topic?: string; label?: string; actor: string; actorName?: string
    text: string; human: boolean; id?: string; addressed?: 'mention' | 'direct' }): Promise<{ triggerId: string }> {
    const instance = this.instance(sourceId)
    if (!instance) throw new Error(`Unknown Source ${sourceId}`)
    if (!this.settings().sources[sourceId]?.enabled) throw new Error(`Source ${sourceId} is off`)
    if (!instance.kind.post) throw new Error(`Source ${sourceId} is fed by its own events, not by the panel`)
    return instance.kind.post(this.context(sourceId), instance.config, input)
  }

  /**
   * Hand one event from a Source's own system — a GitHub webhook — to the kind that understands it.
   * @returns what the intake decided, so the sender gets a truthful answer.
   */
  async ingest(sourceId: string, event: {
    payload: Record<string, unknown>
    headers: Record<string, string | undefined>
    rawBody?: string
  }): Promise<'stored' | 'duplicate' | 'filtered' | 'ignored'> {
    const instance = this.instance(sourceId)
    if (!instance) throw new Error(`Unknown Source ${sourceId}`)
    if (!instance.kind.ingest) throw new Error(`Source ${sourceId} does not take events`)
    if (!this.settings().sources[sourceId]?.enabled) return 'ignored'
    return instance.kind.ingest(this.context(sourceId), instance.config, event)
  }

  /** Ask a Source to close one of its own Threads, such as an accepted review. */
  close(sourceId: string, thread: string, outcome: 'merged' | 'closed'): void {
    const instance = this.instance(sourceId)
    if (!instance?.kind.close) throw new Error(`Source ${sourceId} cannot close its threads`)
    instance.kind.close(this.context(sourceId), instance.config, thread, outcome)
  }

  /** The context a kind receives. It writes only through the Engine's Source role and the Store. */
  context(id: string): SourceContext {
    if (!this.engine) throw new Error('The registry is not attached to an Engine yet')
    return {
      id,
      engine: this.engine,
      store: this.store,
      receive: trigger => this.engine!.receive(trigger),
      now: () => new Date().toISOString(),
      signal: this.shutdown.signal,
    }
  }

  /** Receipt state of a message, for the panel's "did it go out" question. */
  receipt(id: string): ReplyStatus | undefined { return this.store.receipt(id)?.status }
}
