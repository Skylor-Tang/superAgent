/** What a Source kind sees of the runtime: its own configuration, its Channel, and the Engine's Source role. */
import type { EngineForSources, ReceiveResult } from '../../core/engine.ts'
import type { Trigger } from '../../core/model.ts'
import type { Store } from '../store.ts'

export interface SourceContext {
  /** The instance id, which is also the kind-agnostic name the Policy uses for it. */
  id: string
  engine: EngineForSources
  store: Store
  /** Take in a Trigger. Returns whether it was stored, a duplicate, or filtered by the scope. */
  receive(trigger: Trigger): ReceiveResult
  now(): string
  /** Aborted when the host stops, so a Source call does not keep the process waiting on its timeout. */
  signal: AbortSignal
}
