/**
 * The assessor: the only place a semantic judgement enters the system.
 *
 * It looks at one candidate, judges every enabled rule exactly once, states whether the request has a settled direction,
 * and returns an assessment. `assessmentOutcome` then converts that judgement into an Engine outcome, which is where
 * judgement stops and authority begins: no model output can widen a Mandate, and outside `auto` mode a positive
 * assessment is only recorded as "would accept".
 *
 * Two judges ship: an LLM judge for a real deployment, and a deterministic heuristic one so the reproduction runs and
 * tests without a provider. The panel always names which one is answering.
 */
import type { Assessor, Candidate } from '../core/ports.ts'
import { assessmentOutcome, AssessmentRefused, type Assessment, type RuleAssessment, type Settings } from './policy.ts'
import { UserError } from '../core/errors.ts'
import OpenAI from 'openai'
import type { ChatCompletion } from 'openai/resources/chat/completions'
import { modelCallError } from './model.ts'
import type { EngineForMainSession } from '../core/engine.ts'
import type { Thread } from '../core/model.ts'
import type { Effects } from './effects.ts'
import type { HealthBoard } from './health.ts'
import { reasonText } from '../core/reasons.ts'
import { DEFAULT_PROMPTS, systemMessage, type PromptSet } from './prompts.ts'

export interface Judge {
  readonly name: 'llm' | 'heuristic'
  readonly model?: string
  /**
   * Judge one candidate.
   * @param note what the previous answer got wrong, when this is the one repair question a refused answer earns.
   */
  judge(candidate: Candidate, settings: Settings, note?: string, options?: { signal?: AbortSignal }): Promise<Assessment>
}

const CHANGE_VERB = /(修复|修改|改成|改为|调整|添加|增加|删除|去掉|移除|替换|重命名|补(?:上|齐)?|优化|实现|支持|解决|修一下|fix|add|remove|delete|rename|replace|change|update|implement|support|refactor|adjust|resolve|correct)/i
const DESIGN_WORD = /(设计|方案|重做|重设计|改版|风格|redesign|design decision|restyle|should we)/i
const RESTORE_WORD = /(恢复|还原|一致|按原来|标准|restore|consistent|back to|as before|standard)/i
const SPECIFIC = /(`[^`]+`|"[^"]+"|【[^】]+】|\/[a-zA-Z0-9_./-]+|[\w-]+\.(ts|tsx|js|jsx|css|json|md)|行\s*\d+|第\s*\d+\s*行|#\d+)/i
/**
 * A request to fix or correct something names a state that already exists and is wrong, so the target is the existing
 * standard rather than an undetermined one. That distinction is what keeps "make this better" out and lets "fix the
 * typo" in.
 */
const FIX_WORD = /(修复|改正|纠正|还原|修好|修一下|恢复|改回|补上|补齐|补一个|补个|添加|增加|删除|去掉|移除|替换|重命名|调整一下|改一下|改改|fix|correct|restore|revert|add|remove|delete|rename|replace|adjust)/i
const QUESTION = /(\?|？|怎么|为什么|如何|是否|能不能|可以吗|how |why |what |should i)/i
const STOP_INTENT = /(^|\s|@)(停|停一下|停止|停下来|别做了|先别|stop|cancel|abort)(\s|$|。|!|！)/i

const RULE_HINTS: Record<string, RegExp> = {
  copy: /(错别字|typ(o|e)|拼写|措辞|文案|标点|翻译|wording|punctuation|translation|spelling)/i,
  visual: /(间距|对齐|溢出|样式|颜色|边距|宽度|高度|布局|spacing|align|overflow|style|colour|color|margin|padding|layout|css)/i,
  test: /(测试|用例|覆盖率|回归|test|spec|coverage|fixture)/i,
}

/** The request as one sentence, for evidence, so a Decision can be audited without re-reading the whole message. */
const evidenceOf = (text: string): string => {
  const line = text.split('\n').map(part => part.trim()).find(part => part.length > 0) ?? text
  return line.slice(0, 240)
}

const titleOf = (text: string): string => {
  const line = text.split('\n').map(part => part.trim()).find(part => part.length > 0) ?? 'Request'
  const sentence = line.split(/(?<=[。.!?！？])\s*/)[0] ?? line
  return sentence.slice(0, 60).replace(/^@\S+\s*/, '')
}

/**
 * A deterministic judge. It exists so the reproduction runs with no provider and so tests can assert the pipeline
 * rather than a model. It is deliberately crude: it reads change verbs, target words and rule keywords. The panel labels
 * every Decision it makes as `heuristic`, so nobody mistakes it for a model's judgement.
 */
export const heuristicJudge: Judge = {
  name: 'heuristic',
  async judge(candidate, settings) {
    const text = candidate.triggers.map(trigger => trigger.text).join('\n')
    const enabled = settings.policy.rules.filter(rule => rule.enabled)
    const rule_assessments: RuleAssessment[] = enabled.map(rule => {
      const hint = RULE_HINTS[rule.id]
      const matched = hint ? hint.test(text) : rule.name.split(/[\s/·]+/).some(word => word.length > 1 && text.includes(word))
      return { rule_id: rule.id, matched, reason: matched ? `提到与「${rule.name}」相关的具体内容` : `与「${rule.name}」无关` }
    })
    const implementation_requested = CHANGE_VERB.test(text)
    const target_basis = SPECIFIC.test(text) ? 'specified' as const
      : RESTORE_WORD.test(text) || FIX_WORD.test(text) ? 'existing-standard' as const
        : 'undetermined' as const
    const requires_design_decision = DESIGN_WORD.test(text)
    const direction = { implementation_requested, target_basis, requires_design_decision, evidence: evidenceOf(text) }
    return {
      decision: 'accept',
      rule_assessments,
      direction,
      title: titleOf(text),
      scope: text.slice(0, 400),
      reason: `启发式判定：${implementation_requested ? '存在实现意图' : '未发现实现意图'}，`
        + `目标${target_basis === 'specified' ? '明确' : target_basis === 'existing-standard' ? '可依既有标准恢复' : '不明确'}`
        + `${requires_design_decision ? '，且需要设计决策' : ''}`,
      intent_evidence: evidenceOf(text),
      acknowledgement: `收到，我先按「${titleOf(text)}」推进，完成后在这里给出结果。`,
    } satisfies Assessment
  },
}

export interface LlmConfig { baseUrl: string; apiKey: string; model: string }

/** Read the provider configuration from the environment. Empty when no key is set, which selects the heuristic judge. */
export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | undefined {
  const apiKey = env.SUPERAGENT_LLM_API_KEY ?? env.DEEPSEEK_API_KEY ?? env.OPENAI_API_KEY
  if (!apiKey) return undefined
  const baseUrl = env.SUPERAGENT_LLM_BASE_URL ?? (env.DEEPSEEK_API_KEY ? 'https://api.deepseek.com/v1' : 'https://api.openai.com/v1')
  const model = env.SUPERAGENT_LLM_MODEL ?? (env.DEEPSEEK_API_KEY ? 'deepseek-chat' : 'gpt-4o-mini')
  return { baseUrl, apiKey, model }
}

/**
 * The schema a judgement must match, built for the rules this team has enabled.
 *
 * The enabled rule ids are part of the schema, not only of the instruction: `rule_id` is limited to them and the array must
 * hold exactly one entry per enabled rule. A provider that honours strict schemas then cannot skip a rule — and the domain
 * still refuses an answer that does, which is what makes one repair question worth asking.
 *
 * `uniqueItems` would close the last gap (N entries from a set of N ids can still repeat one) but it is not part of every
 * provider's structured-output subset, so uniqueness is left to the domain check instead of risking a rejected request.
 */
const assessSchema = (ruleIds: string[]): Record<string, unknown> => ({
  type: 'object',
  additionalProperties: false,
  required: ['decision', 'rule_assessments', 'direction', 'title', 'scope', 'reason', 'intent_evidence'],
  properties: {
    decision: { enum: ['accept', 'ignore'] },
    rule_assessments: {
      type: 'array',
      minItems: ruleIds.length,
      maxItems: ruleIds.length,
      items: {
        type: 'object', additionalProperties: false, required: ['rule_id', 'matched', 'reason'],
        properties: {
          rule_id: ruleIds.length ? { enum: ruleIds } : { type: 'string' },
          matched: { type: 'boolean' },
          reason: { type: 'string' },
        },
      },
    },
    direction: {
      type: 'object', additionalProperties: false,
      required: ['implementation_requested', 'target_basis', 'requires_design_decision', 'evidence'],
      properties: {
        implementation_requested: { type: 'boolean' },
        target_basis: { enum: ['specified', 'existing-standard', 'undetermined'] },
        requires_design_decision: { type: 'boolean' },
        evidence: { type: 'string' },
      },
    },
    title: { type: 'string' },
    scope: { type: 'string' },
    reason: { type: 'string' },
    intent_evidence: { type: 'string' },
    acknowledgement: { type: 'string' },
    ticket_name: { type: 'string' },
  },
})

/** A judge that asks an OpenAI-compatible chat completion, with a strict JSON schema. */
export function llmJudge(config: LlmConfig, options: { prompts?: () => PromptSet; timeoutMs?: number } = {}): Judge {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    // One call inside 60s: the Eval's own timeout is 120s, and a call that outlives it makes its own retry pointless.
    timeout: options.timeoutMs ?? 60_000,
    // The durable effect layer is what retries a judgement, with backoff that survives a restart. Retrying here as well
    // would spend the Eval's deadline twice and still record the same failure.
    maxRetries: 0,
  })
  return {
    name: 'llm',
    model: config.model,
    async judge(candidate, settings, note, call) {
      const enabled = settings.policy.rules.filter(rule => rule.enabled)
      const ruleIds = enabled.map(rule => rule.id)
      const payload = {
        enabled_rules: enabled.map(rule => ({ rule_id: rule.id, name: rule.name, instruction: rule.instruction })),
        thread: candidate.thread.ref,
        thread_label: candidate.thread.meta?.label ?? candidate.thread.meta?.room ?? null,
        strength: candidate.strength,
        tickets_on_thread: candidate.tickets.length,
        messages: candidate.triggers.map(trigger => ({
          id: trigger.id, from: trigger.actor.id, human: trigger.human, addressed: trigger.addressed ?? null,
          at: trigger.at, text: trigger.text,
        })),
      }
      // On the one repair question, the judge is told what the previous answer got wrong rather than asked blind again.
      const request = note ? { ...payload, repair: note } : payload
      let completion: ChatCompletion
      try {
        completion = await client.chat.completions.create({
          model: config.model,
          temperature: 0,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'assessment', strict: true, schema: assessSchema(ruleIds) },
          },
          messages: [
            // The instruction and the team's sections come from the prompt files, so editing a file changes the judge.
            { role: 'system', content: systemMessage(options.prompts?.() ?? DEFAULT_PROMPTS) },
            { role: 'user', content: JSON.stringify(request) },
          ],
        }, call?.signal ? { signal: call.signal } : {})
      } catch (error) {
        throw modelCallError(error, '研判')
      }
      const content = completion.choices[0]?.message?.content
      if (!content) throw new Error('研判失败：模型没有返回内容')
      try {
        // The shape is the schema's job; whether the answer is *allowed* is the domain's, and it checks that separately.
        return JSON.parse(content) as Assessment
      } catch {
        throw new Error(`研判失败：模型返回的不是 JSON（${content.slice(0, 120)}）`)
      }
    },
  }
}

/**
 * What to tell a judge that returned an unusable answer: which rule ids it must cover, and which it missed or invented.
 * Written for a model to act on — the person-facing text is the domain's own refusal.
 */
const complaint = (answer: Assessment, settings: Settings): string => {
  const enabled = settings.policy.rules.filter(rule => rule.enabled).map(rule => rule.id)
  const judged = (answer.rule_assessments ?? []).map(item => item.rule_id)
  const missing = enabled.filter(id => !judged.includes(id))
  const unknown = judged.filter(id => !enabled.includes(id))
  return [
    'Your previous answer could not be used. Judge every enabled rule exactly once, matched or not.',
    `Enabled rule ids: ${enabled.join(', ') || '(none)'}.`,
    missing.length ? `Not judged: ${missing.join(', ')}.` : '',
    unknown.length ? `Not enabled, so remove: ${unknown.join(', ')}.` : '',
    answer.decision === 'accept' && !answer.intent_evidence ? 'An accept needs intent_evidence quoted from the message.' : '',
    'Return the same JSON shape again, with one rule_assessments entry per enabled rule id.',
  ].filter(Boolean).join(' ')
}

/** The durable assessment payload: the Eval id, and the primary Trigger that can rebuild its candidate after a restart. */
type AssessmentPayload = { evalId: string; triggerId?: string }

/** `request` enqueues an `assessment` effect inside the Eval's transaction; the effect asks
 * the judge, converts the judgement, and records the Decision through the Engine's main-Session role.
 */
export class MasterAssessor implements Assessor {
  private readonly candidates = new Map<string, Candidate>()
  private readonly effects: Effects
  private readonly engine: EngineForMainSession
  private readonly settings: () => Settings
  private readonly judge: () => Judge
  private readonly health: HealthBoard
  private readonly abort = new AbortController()

  constructor(options: {
    effects: Effects
    engine: () => EngineForMainSession
    settings: () => Settings
    judge: () => Judge
    health: HealthBoard
  }) {
    this.effects = options.effects
    this.engine = options.engine()
    this.settings = options.settings
    this.judge = options.judge
    this.health = options.health
    this.effects.register('assessment', {
      concurrency: 4, backoffMs: 2_000, maxMs: 60_000,
      handler: payload => {
        const assessment = payload as AssessmentPayload
        return this.assess(assessment.evalId, assessment.triggerId)
      },
    })
    this.health.claim('evals', 'the assessor', 'assessor')
  }

  request(candidate: Candidate): void {
    this.candidates.set(candidate.evalId, candidate)
    const triggerId = candidate.thread.evaluating?.primary ?? candidate.triggers[0]?.id
    this.effects.enqueue('assessment', candidate.evalId, { evalId: candidate.evalId, ...(triggerId ? { triggerId } : {}) })
  }

  release(evalId: string): void { this.candidates.delete(evalId) }

  /** Abort a judge call that is in flight, so a host stop does not wait for its provider timeout. */
  stop(): void { this.abort.abort(new Error('superagent stopped')) }

  /**
   * Rebuild the in-memory candidates of Evals that were already running when the process stopped, and enqueue each one
   * again. The Eval, its triggers and its deadlines are durable; only this map was lost.
   */
  restore(threads: readonly Thread[]): void {
    for (const thread of threads) {
      const evaluation = thread.evaluating
      if (!evaluation) continue
      const triggerId = evaluation.primary ?? evaluation.triggerIds[0]
      if (!triggerId) continue
      const candidate = this.engine.candidate(triggerId)
      if (candidate?.evalId === evaluation.id) this.request(candidate)
    }
  }

  /**
   * Judge one candidate and record the Decision.
   *
   * Two failures are handled differently, because they mean different things. An answer outside the contract earns one
   * repair question and is then recorded for a person: asking again unchanged would produce the same answer, so retrying
   * is wasted work. A provider failure is transient, so it is left to the Eval's own clock, which requeues twice and then
   * records `unavailable` — deciding here would take that chance away and no retry could decide this Eval again anyway.
   */
  private async assess(evalId: string, triggerId?: string): Promise<void> {
    const candidate = this.candidates.get(evalId) ?? (triggerId ? this.engine.candidate(triggerId) : undefined)
    if (!candidate || candidate.evalId !== evalId) return
    this.candidates.set(evalId, candidate)
    const settings = this.settings()
    const judge = this.judge()
    if (this.abort.signal.aborted) throw new Error('superagent stopped')
    const primary = candidate.triggers.find(trigger => trigger.id === (candidate.thread.evaluating?.primary ?? '')) ?? candidate.triggers[0]
    if (!primary) return
    // The deadline counts from delivery, not from the queue, so a busy queue never expires a candidate.
    this.engine.candidateDelivered(evalId)
    try {
      const outcome = await this.judgeOnce(judge, candidate, settings, this.abort.signal)
      this.engine.decide(primary.id, { ...outcome, evalId })
      this.health.ok('evals', `${judge.name} judged ${candidate.triggers.length} trigger(s)`)
    } catch (error) {
      // A shutdown must leave the durable assessment row for the next start; returning would mark it done.
      if (this.abort.signal.aborted) throw error
      const message = error instanceof Error ? error.message : String(error)
      // A refusal from the domain is final, not transient: the Eval this judgement belonged to is no longer the one to
      // decide — a replay replaced it, or it expired — so a retry can only produce the same refusal. The newer Eval owns
      // the Trigger and will decide it, so this is not a failure worth reporting either.
      if (error instanceof UserError) return
      this.health.fail('evals', message)
      if (!(error instanceof AssessmentRefused)) throw error
      // Asked twice and still outside the contract: a person should see that, and no retry can change it.
      this.engine.decide(primary.id, { kind: 'unavailable', reason: `${judge.name}: ${message}`, evalId })
    }
  }

  /**
   * Ask the judge, and ask once more if its answer cannot be used.
   *
   * One repair question, not a loop: a model that ignores the same instruction twice will not be talked round by a third
   * attempt, and every attempt costs a judgement. What it got wrong is put in front of it, so the second answer is a
   * correction rather than a guess.
   */
  private async judgeOnce(judge: Judge, candidate: Candidate, settings: Settings, signal: AbortSignal) {
    const answer = await judge.judge(candidate, settings, undefined, { signal })
    try {
      return assessmentOutcome(answer, settings, candidate.strength)
    } catch (error) {
      if (!(error instanceof AssessmentRefused)) throw error
      const repaired = await judge.judge(candidate, settings, complaint(answer, settings), { signal })
      return assessmentOutcome(repaired, settings, candidate.strength)
    }
  }

  /** The reason text an assessment's audit gives, for the panel. */
  static describe(assessment: unknown): string {
    if (!assessment || typeof assessment !== 'object') return ''
    const audit = assessment as { matches?: { rule_id: string }[]; direction?: { evidence?: string } }
    return [audit.matches?.map(match => match.rule_id).join(', '), audit.direction?.evidence].filter(Boolean).join(' · ')
  }

  static reasonText = reasonText
  static stopIntent = STOP_INTENT
  static question = QUESTION
}
