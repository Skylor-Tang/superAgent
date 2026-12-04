/**
 * One cheap round trip to an OpenAI-compatible endpoint.
 *
 * The settings page can prove that the endpoint, model and key it just saved actually answer, instead of leaving a person
 * to discover a typo when the first real Trigger arrives. It is deliberately a separate module: the judge and worker keep
 * their own call shapes, and this probe never becomes part of an assessment.
 */
import OpenAI from 'openai'
import type { ResolvedEndpoint } from './llm.ts'

export interface ProbeResult { latencyMs: number }

export async function probeEndpoint(config: ResolvedEndpoint, timeoutMs = 12_000): Promise<ProbeResult> {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    timeout: timeoutMs,
    maxRetries: 0,
  })
  const started = Date.now()
  const completion = await client.chat.completions.create({
    model: config.model,
    temperature: 0,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'Reply with exactly OK.' }],
  })
  if (!completion.choices.length) throw new Error('The provider returned no completion')
  return { latencyMs: Date.now() - started }
}
