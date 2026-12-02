/**
 * Shared fixtures for the domain tests: an in-memory Engine harness whose clock and policy a test can move, plus the
 * Trigger and accept shapes the tests vary.
 */
import assert from 'node:assert/strict'
import { Engine } from '../src/core/engine.ts'
import { MemoryRepositories } from '../src/core/memory.ts'
import type { Decision, Trigger } from '../src/core/model.ts'
import type { AssessmentOutcome, Candidate, OutboundMessage } from '../src/core/ports.ts'
import { settingsPolicy, DEFAULTS, type Settings } from '../src/app/policy.ts'

const SOURCE = 'forum'

interface Harness {
  engine: Engine
  repo: ReturnType<typeof MemoryRepositories>
  settings: Settings
  clock: { at: string }
  candidates: Candidate[]
  replies: OutboundMessage[]
  decided: Decision[]
  setMode(mode: Settings['eval']['mode']): void
  removeFromAllowed(id: string): void
  receive(trigger: Trigger): 'stored' | 'duplicate' | 'filtered'
  decide(outcome: AssessmentOutcome, triggerId?: string): Decision
}

/** A Source that observes the rooms it lists, and a clock a test can move. */
function harness(overrides: Partial<Settings> = {}): Harness {
  const repo = MemoryRepositories()
  const clock = { at: '2026-01-01T00:00:00.000Z' }
  const settings: Settings = {
    ...DEFAULTS,
    ...overrides,
    policy: {
      rules: DEFAULTS.policy.rules,
      sources: { [SOURCE]: { allowed: [{ id: 'mei', name: 'Mei' }, { id: 'lin', name: 'Lin' }], bots: [{ id: 'ci-bot' }], admission: {} } },
      ...overrides.policy,
    },
    eval: { mode: 'auto', timeoutSeconds: 60, ...overrides.eval },
    executor: { ...DEFAULTS.executor, ...overrides.executor },
  }
  const candidates: Candidate[] = []
  const replies: OutboundMessage[] = []
  const decided: Decision[] = []
  const scope = {
    scope: ({ meta }: { source: string; meta: Record<string, unknown> }) => ({
      listened: true as const, observed: !!meta.observed, row: String(meta.scope ?? 'general'),
    }),
  }
  const engine = new Engine({
    repo,
    policy: () => settingsPolicy(settings, scope),
    scope,
    now: () => clock.at,
    assessor: { request: candidate => { candidates.push(candidate) }, release: () => {} },
    executor: { start: () => {}, deliver: () => {}, stop: () => {} },
    outbox: { send: message => { replies.push(message) }, status: () => undefined, withdraw: () => {} },
    emit: () => {},
  })
  return {
    engine, repo, settings, clock, candidates, replies, decided,
    setMode(mode) { settings.eval.mode = mode },
    removeFromAllowed(id) { settings.policy.sources[SOURCE]!.allowed = settings.policy.sources[SOURCE]!.allowed.filter(entry => entry.id !== id) },
    receive: trigger => engine.receive(trigger),
    decide(outcome, triggerId) {
      const id = triggerId ?? candidates.at(-1)?.triggers[0]?.id
      assert.ok(id, 'a candidate must exist before deciding')
      const evalId = candidates.at(-1)?.evalId
      const decision = engine.decide(id, { ...outcome, ...evalId ? { evalId } : {} })
      decided.push(decision)
      return decision
    },
  }
}

let counter = 0
/** One immutable event from the forum Source, with everything the tests vary. */
function message(overrides: Partial<Trigger> & { text: string }): Trigger {
  counter++
  const at = overrides.at ?? `2026-01-01T00:00:0${counter % 10}.000Z`
  return {
    id: `trigger-${counter}`,
    source: SOURCE,
    threads: [{ source: SOURCE, id: 'general' }],
    actor: { source: SOURCE, id: 'mei' },
    human: true,
    addressed: 'mention',
    at,
    channel: { source: SOURCE, thread: 'general', address: { room: 'general' } },
    meta: { scope: 'general', observed: true },
    ...overrides,
  }
}

const accept = (title = 'Fix the copy'): AssessmentOutcome => ({
  kind: 'accept', title, scope: 'typo in the header', reason: 'The message asks for a clear fix',
  acknowledgement: 'On it.', rules: ['copy'],
})


export { SOURCE, accept, harness, message }
export type { Harness }
