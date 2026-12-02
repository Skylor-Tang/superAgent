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
import { assessmentOutcome, type Assessment, type RuleAssessment, type Settings } from './policy.ts'
import OpenAI from 'openai'
import type { ChatCompletion } from 'openai/resources/chat/completions'
import { modelCallError } from './model.ts'
import type { EngineForMainSession } from '../core/engine.ts'
import type { Effects } from './effects.ts'
import type { HealthBoard } from './health.ts'
import { reasonText } from '../core/reasons.ts'
import { DEFAULT_PROMPTS, systemMessage, type PromptSet } from './prompts.ts'

export interface Judge {
  readonly name: 'llm' | 'heuristic'
  readonly model?: string
  judge(candidate: Candidate, settings: Settings): Promise<Assessment>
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

const ASSESS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['decision', 'rule_assessments', 'direction', 'title', 'scope', 'reason', 'intent_evidence'],
  properties: {
    decision: { enum: ['accept', 'ignore'] },
    rule_assessments: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['rule_id', 'matched', 'reason'],
        properties: { rule_id: { type: 'string' }, matched: { type: 'boolean' }, reason: { type: 'string' } },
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
} as const

/**
 * SAFETY: `ASSESS_SCHEMA` is a JSON Schema literal declared `as const`, so TypeScript sees it as deeply readonly while the
 * SDK's parameter asks for a mutable `Record<string, unknown>`. The cast erases only `readonly`: the schema is not built
 * from input, nothing mutates it, and the JSON sent is the same one the strict `response_format` has always carried.
 */
const ASSESS_SCHEMA_FOR_SDK = ASSESS_SCHEMA as unknown as Record<string, unknown>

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
    async judge(candidate, settings) {
      const enabled = settings.policy.rules.filter(rule => rule.enabled)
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
      let completion: ChatCompletion
      try {
        completion = await client.chat.completions.create({
          model: config.model,
          temperature: 0,
          response_format: {
            type: 'json_schema',
            json_schema: { name: 'assessment', strict: true, schema: ASSESS_SCHEMA_FOR_SDK },
          },
          messages: [
            // The instruction and the team's sections come from the prompt files, so editing a file changes the judge.
            { role: 'system', content: systemMessage(options.prompts?.() ?? DEFAULT_PROMPTS) },
            { role: 'user', content: JSON.stringify(payload) },
          ],
        })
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
 * The assessor the Engine sees. `request` enqueues an `assessment` effect inside the Eval's transaction; the effect asks
 * the judge, converts the judgement, and records the Decision through the Engine's main-Session role.
 */
export class MasterAssessor implements Assessor {
  private readonly candidates = new Map<string, Candidate>()
  private readonly effects: Effects
  private readonly engine: EngineForMainSession
  private readonly settings: () => Settings
  private readonly judge: () => Judge
  private readonly health: HealthBoard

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
      handler: payload => this.assess((payload as { evalId: string }).evalId),
    })
    this.health.claim('evals', 'the assessor', 'assessor')
  }

  request(candidate: Candidate): void {
    this.candidates.set(candidate.evalId, candidate)
    this.effects.enqueue('assessment', candidate.evalId, { evalId: candidate.evalId })
  }

  release(evalId: string): void { this.candidates.delete(evalId) }

  /** Judge one candidate and record the Decision. A provider failure records `unavailable`, which a person can replay. */
  private async assess(evalId: string): Promise<void> {
    const candidate = this.candidates.get(evalId)
    if (!candidate) return
    const settings = this.settings()
    const judge = this.judge()
    // The deadline counts from delivery, not from the queue, so a busy queue never expires a candidate.
    this.engine.candidateDelivered(evalId)
    try {
      const assessment = await judge.judge(candidate, settings)
      const outcome = assessmentOutcome(assessment, settings, candidate.strength)
      const primary = candidate.triggers.find(trigger => trigger.id === (candidate.thread.evaluating?.primary ?? '')) ?? candidate.triggers[0]
      if (!primary) return
      this.engine.decide(primary.id, { ...outcome, evalId })
      this.health.ok('evals', `${judge.name} judged ${candidate.triggers.length} trigger(s)`)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.health.fail('evals', message)
      const primary = candidate.triggers[0]
      if (primary) this.engine.decide(primary.id, { kind: 'unavailable', reason: `${judge.name}: ${message}`, evalId })
      throw error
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
