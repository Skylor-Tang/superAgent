/**
 * The model behind the worker: one chat-completions call per step, against any OpenAI-compatible endpoint.
 *
 * Kept apart from the loop so the loop stays a loop. Everything provider-specific lives here: the wire shape of a tool
 * call, and the auth header. If another provider needs a different shape, it gets its own file and the loop is unchanged.
 */
import type { ModelReply, ToolCall, ToolSpec, WorkerMessage, WorkerModel } from './agent.ts'

/** Where to call and what to call it: the same three facts `llmConfigFromEnv` reads for the judge. */
export interface ModelConfig { baseUrl: string; apiKey: string; model: string }

interface WireToolCall { id?: string; function?: { name?: string; arguments?: string } }

interface WireMessage {
  role: string
  content: string | null
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}

/** One transcript entry in the provider's shape: assistant turns carry their tool calls, tool turns name the call they answer. */
const toWire = (message: WorkerMessage): WireMessage => ({
  role: message.role,
  content: message.content,
  ...message.toolCalls?.length
    ? { tool_calls: message.toolCalls.map(call => ({ id: call.id, type: 'function' as const, function: { name: call.name, arguments: call.arguments } })) }
    : {},
  ...message.toolCallId ? { tool_call_id: message.toolCallId } : {},
})

interface CompletionBody { choices?: { message?: { content?: unknown; tool_calls?: WireToolCall[] } }[]; error?: { message?: string } }

/** A model that talks to `config.baseUrl`'s `/chat/completions`, and reports a provider error as a plain failure. */
export const openAiModel = (config: ModelConfig): WorkerModel => async (messages: WorkerMessage[], tools: ToolSpec[]): Promise<ModelReply> => {
  const endpoint = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
    body: JSON.stringify({
      model: config.model,
      messages: messages.map(toWire),
      tools: tools.map(tool => ({ type: 'function', function: tool })),
      tool_choice: 'auto',
    }),
  })
  const body = await response.json().catch(() => ({})) as CompletionBody
  if (!response.ok) {
    throw new Error(`模型调用失败（${response.status}）：${body.error?.message ?? endpoint}`)
  }
  const message = body.choices?.[0]?.message
  if (!message) throw new Error('模型没有返回任何消息')
  const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((call, index) => ({
    id: call.id ?? `call-${index}`,
    name: call.function?.name ?? '',
    arguments: call.function?.arguments ?? '{}',
  }))
  return { content: typeof message.content === 'string' ? message.content : '', toolCalls }
}
