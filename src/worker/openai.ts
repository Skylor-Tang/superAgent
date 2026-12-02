/**
 * The model behind the worker: one chat completion per step, through the official OpenAI SDK.
 *
 * Kept apart from the loop so the loop stays a loop. Everything that knows about the wire lives here: the shape of a tool
 * call, the auth header, the retry the SDK is allowed to do on its own. The SDK is pointed at whatever `baseUrl` the
 * setting names, so an OpenAI-compatible gateway is all this needs to talk to another provider.
 */
import OpenAI from 'openai'
import type { ChatCompletionAssistantMessageParam, ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions'
import { modelCallError } from '../app/model.ts'
import type { ModelReply, ToolCall, ToolSpec, WorkerMessage, WorkerModel } from './agent.ts'

/** Where to call and what to call it: the same three facts `llmConfigFromEnv` reads for the judge. */
export interface ModelConfig { baseUrl: string; apiKey: string; model: string }

/**
 * One model call may take this long, and may be retried once by the SDK.
 *
 * A worker's turn has no domain deadline of its own — the executor can stop it — so a transient reset mid-turn is worth one
 * retry rather than a failed Ticket. The turn's own step limit is what stops a loop, not the clock.
 */
const CALL_TIMEOUT_MS = 120_000
const CALL_RETRIES = 1

/** One transcript entry in the SDK's shape: an assistant turn carries its tool calls, a tool turn names the call it answers. */
const toWire = (message: WorkerMessage): ChatCompletionMessageParam => {
  if (message.role === 'tool') {
    return { role: 'tool', content: message.content ?? '', tool_call_id: message.toolCallId ?? '' }
  }
  if (message.role === 'assistant') {
    const wire: ChatCompletionAssistantMessageParam = { role: 'assistant', content: message.content }
    if (message.toolCalls?.length) {
      wire.tool_calls = message.toolCalls.map(call => ({
        id: call.id, type: 'function' as const,
        function: { name: call.name, arguments: call.arguments },
      }))
    }
    return wire
  }
  return { role: message.role, content: message.content ?? '' }
}

/** A model that talks to `config.baseUrl`'s `/chat/completions`, and reports a provider error as a readable failure. */
export const openAiModel = (config: ModelConfig): WorkerModel => {
  const client = new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseUrl,
    timeout: CALL_TIMEOUT_MS,
    maxRetries: CALL_RETRIES,
  })

  return async (messages: WorkerMessage[], tools: ToolSpec[]): Promise<ModelReply> => {
    try {
      const completion = await client.chat.completions.create({
        model: config.model,
        messages: messages.map(toWire),
        tools: tools.map((tool): ChatCompletionTool => ({ type: 'function', function: tool })),
        tool_choice: 'auto',
      })
      const message = completion.choices[0]?.message
      if (!message) throw new Error('模型没有返回任何消息')
      // A provider may return a call kind this worker has no tool for; dropping it is better than running an empty name.
      const toolCalls: ToolCall[] = (message.tool_calls ?? []).flatMap(call => call.type === 'function'
        ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }]
        : [])
      return { content: message.content ?? '', toolCalls }
    } catch (error) {
      throw modelCallError(error, 'worker 调用模型')
    }
  }
}
