/**
 * The Policy: settings schemas, the gate, Mandate revalidation, and the conversion of an assessment into an outcome.
 *
 * Who may originate work is configured per Source, in that Source's own identities. Identities are never mapped across
 * Sources; that a person has accounts on several Sources is prompt text, not a domain fact.
 */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { ADMISSION_DEFAULTS, ADMISSION_OPTIONS, type Admission, type AdmissionCell, type AdmissionRow } from './admission.ts'
import { LIMITS } from './limits.ts'
import { EMPTY_LLM, type LlmEndpoint, type LlmSettings } from './llm.ts'
import { key } from '../core/ids.ts'
import type { AcceptMode, Mandate, Strength, Thread, Ticket, Trigger, ActorRef } from '../core/model.ts'
import type { AssessmentOutcome, GateResult, Policy, ScopeResult, SourceScope } from '../core/ports.ts'

// ---------------------------------------------------------------- settings

export interface Rule { id: string; name: string; enabled: boolean; instruction: string }
export interface Allowed { id: string; name?: string }
export interface SourcePolicyPart { allowed: Allowed[]; bots?: Allowed[]; admission: Record<string, AdmissionRow> }
export interface SourceInstance { enabled: boolean; config: Record<string, unknown> }
export interface Settings {
  paused: boolean
  sources: Record<string, SourceInstance>
  policy: { rules: Rule[]; sources: Record<string, SourcePolicyPart> }
  eval: { mode: AcceptMode; timeoutSeconds: number }
  executor: { maxWorkers: number; directory: string; prepare: string; workerCommand: string }
  /** Where the judge and the worker call a model; empty fields fall back to the environment. */
  llm: LlmSettings
}
export type SettingsBlock = 'policy' | 'eval' | 'executor' | 'pause' | 'prompts' | 'llm' | `source:${string}`
export type SettingsOrigin = 'panel' | 'tool' | 'sync' | 'prompts'

/**
 * The default rules describe kinds of proactive work a team may allow. Each is instruction text an assessor reads; the
 * acceptance itself still needs a settled direction and evidence, which no rule can grant.
 */
export const DEFAULT_RULES: Rule[] = [
  {
    id: 'copy',
    name: '文案修正 / Copy fixes',
    enabled: true,
    instruction: '修正错别字、措辞、标点或已有译文的明确请求；保留产品承诺与业务含义。',
  },
  {
    id: 'visual',
    name: '视觉修正 / Visual fixes',
    enabled: true,
    instruction: '针对局部间距、对齐、溢出或样式的明确实现请求，并且目标位置明确或存在一个客观的既有正确状态可恢复；'
      + '仅指出“这里不一致/不好看/难理解”不算确定目标；不做重设计、新交互或新行为。',
  },
  {
    id: 'test',
    name: '补测试 / Missing tests',
    enabled: true,
    instruction: '为已存在的模块补齐缺失的单元测试或回归测试，且不改变生产代码行为。',
  },
]

export const DEFAULTS: Settings = {
  paused: false,
  sources: {},
  policy: { rules: DEFAULT_RULES, sources: {} },
  eval: { mode: 'observe', timeoutSeconds: 120 },
  executor: { maxWorkers: 3, directory: '', prepare: '', workerCommand: '' },
  llm: EMPTY_LLM,
}

export interface ValidationResult { ok: boolean; errors: string[] }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const nonEmptyString = (value: unknown, max = 500): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max
const sourceIdPattern = /^[a-z][a-z0-9-]{0,30}$/

/** Validate one settings block on its own, so a bad Source block cannot block a Policy save. */
export function validateBlock(block: SettingsBlock, value: unknown): ValidationResult {
  const errors: string[] = []
  const fail = (message: string) => { errors.push(message) }
  if (block === 'pause') {
    if (typeof value !== 'boolean') fail('paused must be a boolean')
    return { ok: !errors.length, errors }
  }
  if (!isObject(value)) return { ok: false, errors: [`${block} must be an object`] }
  if (block === 'policy') {
    const rules = value.rules
    if (Array.isArray(rules)) {
      if (rules.length > LIMITS.rules) fail(`At most ${LIMITS.rules} rules`)
      const ids = new Set<string>()
      for (const [index, rule] of rules.entries()) {
        if (!isObject(rule)) { fail(`rules[${index}] must be an object`); continue }
        if (!nonEmptyString(rule.id, 80) || !/^[a-zA-Z0-9_-]+$/.test(String(rule.id))) fail(`rules[${index}].id is not valid`)
        else if (ids.has(String(rule.id))) fail(`rules[${index}].id is duplicated`)
        else ids.add(String(rule.id))
        if (!nonEmptyString(rule.name, LIMITS.ruleName)) fail(`rules[${index}].name must be 1-${LIMITS.ruleName} characters`)
        if (!nonEmptyString(rule.instruction, LIMITS.ruleInstruction)) fail(`rules[${index}].instruction must be 1-${LIMITS.ruleInstruction} characters`)
        if (typeof rule.enabled !== 'boolean') fail(`rules[${index}].enabled must be a boolean`)
      }
    } else fail('policy.rules must be an array')
    if (isObject(value.sources)) {
      for (const [id, part] of Object.entries(value.sources)) {
        if (!sourceIdPattern.test(id)) { fail(`policy.sources.${id} is not a valid Source id`); continue }
        if (!isObject(part)) { fail(`policy.sources.${id} must be an object`); continue }
        const allowed = part.allowed
        if (Array.isArray(allowed)) {
          if (allowed.length > LIMITS.allowed) fail(`policy.sources.${id}.allowed exceeds ${LIMITS.allowed}`)
          for (const [index, entry] of allowed.entries()) {
            if (!isObject(entry) || !nonEmptyString(entry.id, 200)) fail(`policy.sources.${id}.allowed[${index}].id is required`)
          }
        } else fail(`policy.sources.${id}.allowed must be an array`)
        const bots = part.bots
        if (bots !== undefined) {
          if (Array.isArray(bots)) {
            for (const [index, entry] of bots.entries()) {
              if (!isObject(entry) || !nonEmptyString(entry.id, 200)) fail(`policy.sources.${id}.bots[${index}].id is required`)
            }
          } else fail(`policy.sources.${id}.bots must be an array`)
        }
        const admission = part.admission
        if (admission !== undefined) {
          if (isObject(admission)) {
            for (const [row, cells] of Object.entries(admission)) {
              if (!isObject(cells)) { fail(`policy.sources.${id}.admission.${row} must be an object`); continue }
              for (const [cell, admissionValue] of Object.entries(cells)) {
                const options = ADMISSION_OPTIONS[cell as AdmissionCell]
                if (!options) { fail(`Unknown admission cell ${cell}`); continue }
                if (!(options as readonly string[]).includes(String(admissionValue))) fail(`admission.${row}.${cell} must be one of ${options.join(', ')}`)
              }
            }
          } else fail(`policy.sources.${id}.admission must be an object`)
        }
      }
    }
    return { ok: !errors.length, errors }
  }
  if (block === 'eval') {
    if (!['off', 'observe', 'auto'].includes(String(value.mode))) fail('eval.mode must be off, observe or auto')
    const timeout = value.timeoutSeconds
    if (typeof timeout !== 'number' || !Number.isInteger(timeout)
      || timeout < LIMITS.evalTimeoutSeconds.min || timeout > LIMITS.evalTimeoutSeconds.max) {
      fail(`eval.timeoutSeconds must be an integer between ${LIMITS.evalTimeoutSeconds.min} and ${LIMITS.evalTimeoutSeconds.max}`)
    }
    return { ok: !errors.length, errors }
  }
  if (block === 'executor') {
    const workers = value.maxWorkers
    if (typeof workers !== 'number' || !Number.isInteger(workers)
      || workers < LIMITS.maxWorkers.min || workers > LIMITS.maxWorkers.max) {
      fail(`executor.maxWorkers must be an integer between ${LIMITS.maxWorkers.min} and ${LIMITS.maxWorkers.max}`)
    }
    // `isAbsolute` is the platform's own rule: `C:\work` on Windows, `/srv/work` on POSIX. A leading slash is not a
    // portable test and silently made every custom directory unsettable on Windows.
    if (typeof value.directory !== 'string' || (value.directory !== '' && !isAbsolute(value.directory))) {
      fail('executor.directory must be an absolute path, or empty for <stateDir>/work')
    }
    for (const field of ['prepare', 'workerCommand'] as const) {
      if (typeof value[field] !== 'string') fail(`executor.${field} must be a string`)
      else if (String(value[field]).length > 2000) fail(`executor.${field} is too long`)
    }
    return { ok: !errors.length, errors }
  }
  if (block === 'llm') {
    for (const name of ['judge', 'worker'] as const) {
      const part = value[name]
      if (!isObject(part)) { fail(`llm.${name} must be an object`); continue }
      const { baseUrl, model, apiKey } = part as Partial<LlmEndpoint> & { apiKey?: string | null }
      if (typeof baseUrl !== 'string') fail(`llm.${name}.baseUrl must be a string`)
      else if (baseUrl.trim() && !/^https?:\/\/[^\s]+$/i.test(baseUrl.trim())) fail(`llm.${name}.baseUrl must be an http(s) URL`)
      if (typeof model !== 'string' || model.length > 120) fail(`llm.${name}.model must be a string of at most 120 characters`)
      // `null` is how the panel clears a stored key; an absent or empty one means "keep what is there".
      if (apiKey !== undefined && apiKey !== null && typeof apiKey !== 'string') fail(`llm.${name}.apiKey must be a string or null`)
      else if (typeof apiKey === 'string' && apiKey.length > 500) fail(`llm.${name}.apiKey is too long`)
    }
    return { ok: !errors.length, errors }
  }
  // source:<id>
  if (!isObject(value.config) && value.config !== undefined) fail('source.config must be an object')
  if (typeof value.enabled !== 'boolean') fail('source.enabled must be a boolean')
  return { ok: !errors.length, errors }
}

// ---------------------------------------------------------------- version

const POLICY_REVISION = 'mandate-v1'

/**
 * A hash of everything that decides who may originate work: the rules, the accept mode, and each Source's Policy part.
 * Every Mandate records the version it was accepted under; a change discards running Evals and notices live Tickets.
 * Models, concurrency, pause state and polling intervals deliberately do not appear here.
 */
export function policyVersion(settings: Settings): string {
  const body = JSON.stringify({ rules: settings.policy.rules, mode: settings.eval.mode, sources: settings.policy.sources })
  return key(POLICY_REVISION, createHash('sha256').update(body).digest('hex').slice(0, 16))
}

// ---------------------------------------------------------------- gate

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

export function allowedSender(settings: Settings, actor: ActorRef): Allowed | undefined {
  return settings.policy.sources[actor.source]?.allowed.find(entry => sameName(entry.id, actor.id))
}
export function listedBot(settings: Settings, actor: ActorRef): Allowed | undefined {
  return (settings.policy.sources[actor.source]?.bots ?? []).find(entry => sameName(entry.id, actor.id))
}
export const senderName = (entry: Allowed): string => entry.name || entry.id

/** Whether a Thread has Tickets of its own, excluding context-only subscriptions. */
const participating = (thread: Thread, tickets: Ticket[]): boolean =>
  [...thread.subscriptions, ...tickets.map(ticket => ticket.id)].some(id => !thread.context?.includes(id))

const listened = (sources: SourceScope, source: string, meta: Record<string, unknown>): ScopeResult => sources.scope({ source, meta })

function admissionCell(allowed: boolean, addressed: boolean): AdmissionCell | undefined {
  if (!addressed) return allowed ? 'listedUnaddressed' : 'unlistedUnaddressed'
  return allowed ? undefined : 'unlistedAddressed'
}
function admissionOf(settings: Settings, source: string, row: string | undefined, cell: AdmissionCell): Admission {
  return (row === undefined ? undefined : settings.policy.sources[source]?.admission[row]?.[cell]) ?? ADMISSION_DEFAULTS[cell]
}
const STRENGTH: Readonly<Record<Admission, number>> = { ignore: 0, inferred: 1, explicit: 2 }

/** Build the active Policy for gating incoming Triggers and revalidating existing Mandates. Stateless and cheap per call. */
export function settingsPolicy(settings: Settings, sources: SourceScope): Policy {
  const version = policyVersion(settings)
  const mode = settings.eval.mode

  /**
   * Machine events: only a listed bot, and only as an inferred candidate, may pass; a senderless system or CI event uses
   * the last admission cell. Everything else from a bot is refused before it becomes work.
   */
  const machineGate = (trigger: Trigger): GateResult => {
    const bot = trigger.actor.id ? listedBot(settings, trigger.actor) : undefined
    if (trigger.actor.id && !bot) return { admissible: false, reason: 'notHuman' }
    const scope = listened(sources, trigger.source, trigger.meta)
    if (!scope.listened || !(trigger.addressed || scope.observed)) return { admissible: false, reason: 'notHuman' }
    const recorded = { source: trigger.source, scope: trigger.meta, ...scope.row === undefined ? {} : { row: scope.row } }
    const addressed = trigger.addressed ? { addressed: trigger.addressed } : {}
    if (bot) {
      if (mode === 'off') return { admissible: false, reason: 'admissionIgnored' }
      return { admissible: true, strength: 'inferred', basis: { ...recorded, via: 'bot', sender: senderName(bot), ...addressed, observation: { mode } } }
    }
    const cell = 'unlistedUnaddressed' as const
    if (admissionOf(settings, trigger.source, scope.row, cell) !== 'inferred' || mode === 'off') {
      return { admissible: false, reason: 'admissionIgnored' }
    }
    return { admissible: true, strength: 'inferred', basis: { ...recorded, via: 'admission', cell, observation: { mode } } }
  }

  return {
    version,
    paused: settings.paused,
    evalTimeoutMs: settings.eval.timeoutSeconds * 1000,

    gate(trigger: Trigger, thread: Thread, tickets: Ticket[]): GateResult {
      if (!trigger.human) return machineGate(trigger)
      const allowed = allowedSender(settings, trigger.actor)
      const scope = listened(sources, trigger.source, trigger.meta)
      const row = scope.listened ? scope.row : undefined
      const recorded = {
        source: trigger.source, scope: trigger.meta, ...row === undefined ? {} : { row },
        ...allowed ? { sender: senderName(allowed) } : {},
      }
      // A listed sender who addresses the agent is the one unambiguous explicit request.
      if (allowed && trigger.addressed) {
        return { admissible: true, strength: 'explicit', basis: { ...recorded, via: 'addressed', addressed: trigger.addressed } }
      }
      const cell = admissionCell(!!allowed, !!trigger.addressed)!
      // Unaddressed messages only use the table where the Source observes every message in that scope.
      const receivable = !!trigger.addressed || (scope.listened && scope.observed)
      const admission = receivable ? admissionOf(settings, trigger.source, row, cell) : 'ignore'
      const basis = { ...recorded, via: 'admission' as const, cell, ...trigger.addressed ? { addressed: trigger.addressed } : {} }
      // An explicit cell is checked before Thread follow-ups, so a Thread's Tickets never weaken it into a follow-up.
      if (admission === 'explicit') return { admissible: true, strength: 'explicit', basis }
      // A direct message's Thread belongs to one sender, so no one else inherits follow-up strength from it.
      if (!(trigger.addressed === 'direct' && !allowed) && (allowed || mode !== 'off') && participating(thread, tickets)) {
        return { admissible: true, strength: allowed ? 'explicit' : 'inferred', basis: { ...recorded, via: 'followup' } }
      }
      if (admission === 'inferred' && mode !== 'off') return { admissible: true, strength: 'inferred', basis: { ...basis, observation: { mode } } }
      if (!allowed) return { admissible: false, reason: 'senderNotMember' }
      const ignored = receivable && admission === 'ignore'
      return { admissible: false, reason: ignored ? 'admissionIgnored' : 'noMention' }
    },

    admitsInferred: rules => mode === 'auto' && rules.length > 0
      && rules.every(id => settings.policy.rules.some(rule => rule.enabled && rule.id === id)),

    /**
     * Re-check a Mandate's gate-layer basis under this Policy. This is the rule that keeps a withdrawn permission from
     * being spent later: a Mandate is not a token that survives the rules that granted it.
     */
    revalidate(mandate: Mandate) {
      const { basis } = mandate
      const { source } = basis
      const current = source && basis.scope ? listened(sources, source, basis.scope) : undefined
      if (current && !current.listened) return false
      const rulesOn = (rules: string[] | undefined) =>
        (rules ?? []).every(id => settings.policy.rules.some(rule => rule.enabled && rule.id === id))
      // An explicit follow-up stands on its own; an inferred one still needs auto mode and its matched rules.
      if (basis.via === 'followup') return mandate.strength === 'explicit' || (mode === 'auto' && rulesOn(basis.rules))
      // A bot's candidate holds only while the bot stays on its Source's bot list.
      if (basis.via === 'bot' && !listedBot(settings, mandate.actor)) return false
      if (basis.via === 'admission') {
        const { cell } = basis
        const listed = !!allowedSender(settings, mandate.actor)
        // A listed sender who addresses the agent is always explicit and uses no table cell.
        if (cell === 'unlistedAddressed' && listed) return true
        // A sender added to the allowed list since acceptance moves to the listed cell.
        const now = cell === 'unlistedUnaddressed' && listed ? 'listedUnaddressed' : cell
        if (now === 'listedUnaddressed' && !listed) return false
        const admission = admissionOf(settings, source ?? '', current?.listened ? current.row : undefined, now)
        if (STRENGTH[admission] < STRENGTH[mandate.strength]) return false
        if (mandate.strength === 'explicit') return true
      } else if (basis.via !== 'bot' && !allowedSender(settings, mandate.actor)) return false
      // An observed or inferred Mandate holds only while auto mode is active and all its matched rules stay enabled.
      if ((basis.via === 'admission' || basis.via === 'bot') && basis.observation) return mode === 'auto' && rulesOn(basis.rules)
      return true
    },
  }
}

// ---------------------------------------------------------------- effects

/**
 * Which live Tickets a Policy change bears on, and how. Only those Tickets are told; the change never revokes a Mandate
 * on its own, because a half-finished change is worse than a stale one.
 */
export function policyEffects(tickets: readonly Ticket[], old: Settings, now: Settings, scope: (settings: Settings) => SourceScope) {
  const before = settingsPolicy(old, scope(old))
  const after = settingsPolicy(now, scope(now))
  const effects = new Map<string, import('../core/model.ts').PolicyEffect>()
  for (const ticket of tickets) {
    const rules = (ticket.mandate.basis.rules ?? []).flatMap((id): NonNullable<import('../core/model.ts').PolicyEffect['rules']> => {
      const was = old.policy.rules.find(rule => rule.id === id)
      const is = now.policy.rules.find(rule => rule.id === id)
      if (!is?.enabled) return was?.enabled ? [{ id, name: was.name, change: 'disabled' }] : []
      return JSON.stringify(was) === JSON.stringify(is) ? [] : [{ id, name: is.name, change: 'changed', instruction: is.instruction }]
    })
    const effect: import('../core/model.ts').PolicyEffect = rules.length ? { rules } : {}
    if (before.revalidate(ticket.mandate) && !after.revalidate(ticket.mandate)) {
      // With the previous accept mode and rules the Mandate holds unless the sender or the scope lost authorization.
      const asBefore: Settings = { ...now, eval: old.eval, policy: { ...now.policy, rules: old.policy.rules } }
      if (!settingsPolicy(asBefore, scope(now)).revalidate(ticket.mandate)) {
        Object.assign(effect, { requesterAllowed: false, requester: ticket.mandate.actor })
      } else if (ticket.mandate.strength === 'inferred' && old.eval.mode === 'auto' && now.eval.mode !== 'auto') {
        effect.proactive = false
      }
    }
    if (Object.keys(effect).length) effects.set(ticket.id, effect)
  }
  return effects
}

// ---------------------------------------------------------------- assessment

export interface RuleAssessment { rule_id: string; matched: boolean; reason: string }
export interface AdmissionDirection {
  implementation_requested: boolean
  target_basis: 'specified' | 'existing-standard' | 'undetermined'
  requires_design_decision: boolean
  evidence: string
}
/** A model's assessment of one candidate, as the assessor returns it. */
export interface Assessment {
  decision: 'accept' | 'ignore' | 'unavailable'
  rule_assessments: RuleAssessment[]
  direction: AdmissionDirection | null
  title: string
  scope: string
  reason: string
  intent_evidence?: string | null
  acknowledgement?: string | null
  ticket_name?: string
}

/** Whether an assessment established implementation intent and a settled target without an open design decision. */
export function directionAllowed(value: AdmissionDirection | null): value is AdmissionDirection {
  return !!value && value.implementation_requested && value.target_basis !== 'undetermined' && !value.requires_design_decision
}

/**
 * The judge's answer was well-formed JSON but not an acceptable judgement: it skipped or invented a rule, or accepted
 * without evidence of intent.
 *
 * Distinguishable from a provider failure for two reasons. It is worth exactly one more question, because a model can
 * usually fix it when told what it got wrong; and asking the same question again unchanged would only produce the same
 * answer, so it must never be retried blindly.
 */
export class AssessmentRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AssessmentRefused'
  }
}

/**
 * Convert a model's assessment into an Engine outcome. This is the single place where free judgement becomes authority:
 *
 * - every enabled rule is judged exactly once, whether it matches or not;
 * - an accept needs a settled direction, at least one enabled matching rule, and evidence of intent;
 * - outside `auto` mode, an inferred accept becomes a "would accept" record instead of a Ticket.
 *
 * @throws {AssessmentRefused} when a rule is missing, duplicated or unknown, or an accept omits `intent_evidence`.
 */
export function assessmentOutcome(assessment: Assessment, settings: Pick<Settings, 'policy' | 'eval'>, strength: Strength): AssessmentOutcome {
  const enabled = settings.policy.rules.filter(rule => rule.enabled)
  const judged = assessment.rule_assessments
  const ids = new Set(judged.map(item => item.rule_id))
  if (judged.length !== enabled.length || ids.size !== judged.length || enabled.some(rule => !ids.has(rule.id))) {
    throw new AssessmentRefused('Exactly one assessment for every enabled rule is required; disabled, unknown or missing rule ids are refused')
  }
  const matches = judged.filter(item => item.matched).map(({ rule_id, reason }) => ({ rule_id, reason }))
  const evidence = assessment.intent_evidence ? { intent_evidence: assessment.intent_evidence } : {}
  const audit = { matches, rule_assessments: judged, direction: assessment.direction, ...evidence }
  if (assessment.decision !== 'accept') return { kind: assessment.decision, reason: assessment.reason, audit }
  if (!directionAllowed(assessment.direction)) return { kind: 'ignore', audit, reason: { code: 'directionUnsettled' } }
  if (!matches.length) return { kind: 'ignore', audit, reason: { code: 'noRuleMatched' } }
  if (!assessment.intent_evidence) throw new AssessmentRefused('Acceptance requires intent_evidence')
  if (strength === 'inferred' && settings.eval.mode !== 'auto') {
    const proposal = { title: assessment.title, scope: assessment.scope, ticket_name: assessment.ticket_name }
    return { kind: 'ignore', audit: { ...audit, would_accept: true, proposal }, reason: { code: 'observed', values: { text: assessment.reason } } }
  }
  return {
    kind: 'accept', title: assessment.title, scope: assessment.scope, reason: assessment.reason,
    ...(assessment.acknowledgement ? { acknowledgement: assessment.acknowledgement } : {}),
    rules: matches.map(match => match.rule_id), audit, ...(assessment.ticket_name ? { name: assessment.ticket_name } : {}),
  }
}
