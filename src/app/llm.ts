/**
 * The AI endpoints, as a setting the panel owns.
 *
 * Two consumers read the same shape: the judge, which decides whether a message asks for work, and the worker agent, which
 * does the work. Each may point at a different model — cheap and strict for judging, strong for working.
 *
 * Precedence is one rule: a setting that names a key and a model wins, otherwise the environment is used, otherwise there
 * is nothing and the caller decides what that means (the judge stays heuristic; a worker exits with a reason). A panel that
 * silently did nothing because an environment variable outranked it would be worse than no panel at all.
 *
 * The key is the one value that must not travel. `describeEndpoint` is what the panel and the settings history are allowed
 * to see: a fact about the key, never the key.
 */
export interface LlmEndpoint {
  /** An OpenAI-compatible base such as `https://api.deepseek.com/v1`; empty means the OpenAI default. */
  baseUrl: string
  model: string
  apiKey: string
}

export interface LlmSettings { judge: LlmEndpoint; worker: LlmEndpoint }

/** What the panel may read: the endpoint without its secret. */
export interface LlmEndpointView { baseUrl: string; model: string; hasKey: boolean; keyHint: string }

/** What a caller actually calls: the same three facts `llmJudge` and `bin/worker-agent` already take. */
export interface ResolvedEndpoint { baseUrl: string; apiKey: string; model: string }

export const EMPTY_LLM: LlmSettings = {
  judge: { baseUrl: '', model: '', apiKey: '' },
  worker: { baseUrl: '', model: '', apiKey: '' },
}

/** Where a call goes when a setting names a key but no base URL: the provider the three variables default to. */
const OPENAI = 'https://api.openai.com/v1'

/** The endpoint as the panel and the history may see it. */
export const describeEndpoint = (endpoint: LlmEndpoint): LlmEndpointView => ({
  baseUrl: endpoint.baseUrl,
  model: endpoint.model,
  hasKey: endpoint.apiKey.length > 0,
  keyHint: endpoint.apiKey.length >= 8 ? `…${endpoint.apiKey.slice(-4)}` : '',
})

/** Both endpoints, with every key replaced by a fact about it. */
export const redactLlm = (llm: LlmSettings): { judge: LlmEndpointView; worker: LlmEndpointView } => ({
  judge: describeEndpoint(llm.judge),
  worker: describeEndpoint(llm.worker),
})

/**
 * Which endpoint a call should use, and where that answer came from — the "from" is what lets the panel say "the key in
 * the panel is in effect" instead of leaving a person guessing why their change did nothing.
 */
export const resolveEndpoint = (setting: LlmEndpoint, env: ResolvedEndpoint | undefined):
  { config: ResolvedEndpoint; from: 'panel' | 'env' } | undefined => {
  const apiKey = setting.apiKey.trim()
  const model = setting.model.trim()
  if (apiKey && model) {
    const baseUrl = (setting.baseUrl.trim() || env?.baseUrl || OPENAI).replace(/\/+$/, '')
    return { from: 'panel', config: { apiKey, model, baseUrl } }
  }
  return env ? { from: 'env', config: env } : undefined
}

/**
 * The environment a spawned worker reads, so the worker endpoint set in the panel reaches the agent process without the
 * agent knowing where the value came from. An empty field contributes nothing, which leaves the inherited value in place.
 */
export const workerEnv = (endpoint: LlmEndpoint): Record<string, string> => {
  const apiKey = endpoint.apiKey.trim()
  const model = endpoint.model.trim()
  const baseUrl = endpoint.baseUrl.trim()
  return {
    ...apiKey ? { SUPERAGENT_LLM_API_KEY: apiKey } : {},
    ...model ? { SUPERAGENT_LLM_MODEL: model } : {},
    ...baseUrl ? { SUPERAGENT_LLM_BASE_URL: baseUrl.replace(/\/+$/, '') } : {},
  }
}
