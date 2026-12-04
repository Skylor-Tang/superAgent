/**
 * The hook Source: an HTTP endpoint a script or another system posts events to, with its replies going to a sink URL.
 *
 * It exists to show that a Source is a protocol, not a special case: two functions, a scope and a Channel, and the rest of
 * the runtime — gate, Eval, Ticket, Executor, Outbox — works unchanged. Its replies are the one thing it cannot do
 * locally, so a missing sink makes them wait rather than disappear.
 */
import type { ScopeResult } from '../../core/ports.ts'
import type { SourceKind } from './kind.ts'
import { sourceFetch } from './network.ts'

export interface HookConfig { kind: 'hook'; sink: string; observeAll: boolean; threads: { id: string; name: string }[] }

/**
 * SAFETY: `validate` is the only writer of a stored hook configuration and it refuses anything that is not a
 * `HookConfig`, so every call site below may treat the stored object as one.
 */
const asConfig = (config: Record<string, unknown>): HookConfig => config as unknown as HookConfig

const validate = (raw: unknown): Record<string, unknown> => {
  const value = (raw ?? {}) as Partial<HookConfig>
  if (typeof value.sink !== 'string') throw new Error('hook.sink must be a URL string (it may be empty)')
  const threads = Array.isArray(value.threads) ? value.threads : [{ id: 'inbox', name: 'Inbox' }]
  for (const thread of threads) {
    if (typeof thread?.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(thread.id)) throw new Error('each thread needs a lowercase id')
  }
  return { kind: 'hook', sink: value.sink, observeAll: !!value.observeAll, threads: threads.map(t => ({ id: t.id, name: t.name ?? t.id })) }
}

export const hookSource: SourceKind = {
  id: 'hook',
  title: { zh: 'Webhook', en: 'Webhook' },
  description: {
    zh: '由脚本或外部系统 POST 事件进来；回复发往配置的 sink 地址。用来接入任意真实系统。',
    en: 'A script or another system posts events in; replies go to the configured sink. This is how any real system plugs in.',
  },
  fields: [
    { key: 'sink', label: { zh: '回复地址 (sink)', en: 'Reply sink' }, type: 'text', placeholder: 'http://127.0.0.1:9999/reply' },
    { key: 'observeAll', label: { zh: '接收全部消息', en: 'Receive all messages' }, type: 'switch',
      hint: { zh: '关闭时只接收点名智能体的消息', en: 'When off, only addressed messages are read' } },
    { key: 'threads', label: { zh: '线程', en: 'Threads' }, type: 'rows', advanced: true, rows: [
      { key: 'id', label: { zh: 'ID', en: 'Id' }, type: 'text' },
      { key: 'name', label: { zh: '名称', en: 'Name' }, type: 'text' },
    ] },
  ],
  defaults: () => ({
    enabled: false,
    config: { kind: 'hook', sink: '', observeAll: true, threads: [{ id: 'inbox', name: 'Inbox' }] },
  }),
  validate,
  scopes: config => asConfig(config).threads.map(thread => ({ id: thread.id, label: thread.name, observed: asConfig(config).observeAll })),
  scope(config, trigger): ScopeResult {
    const found = asConfig(config).threads.find(thread => thread.id === trigger.meta?.scope)
    if (!found) return { listened: false, reason: 'noSuchThread' }
    return { listened: true, observed: asConfig(config).observeAll, row: found.id }
  },
  async post(ctx, config, input) {
    const found = asConfig(config).threads.find(thread => thread.id === input.scope)
    if (!found) throw new Error(`Unknown thread ${input.scope}`)
    const at = ctx.now()
    // A caller may name the event so a retry is a duplicate; without one, the timestamp and a random suffix keep two
    // identical messages sent at different moments distinct.
    const key = input.id?.trim() || `${Date.parse(at)}-${Math.random().toString(36).slice(2, 8)}`
    const id = `${ctx.id}-${input.scope}-${key}`
    ctx.receive({
      id, source: ctx.id, threads: [{ source: ctx.id, id: found.id }],
      actor: { source: ctx.id, id: input.actor }, human: input.human,
      ...input.addressed ? { addressed: input.addressed } : {},
      at, text: input.text,
      channel: { source: ctx.id, thread: found.id, address: { thread: found.id } },
      meta: { scope: found.id, observed: asConfig(config).observeAll, thread: found.name, label: found.name },
    })
    return { triggerId: id }
  },
  async send(ctx, config, message) {
    const sink = asConfig(config).sink
    if (!sink) return 'waiting'
    try {
      const response = await sourceFetch(sink, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctx.signal,
        body: JSON.stringify({ id: message.id, thread: message.channel.thread, text: message.text, kind: message.kind, ticket: message.ticketId }),
      })
      if (response.status === 404 || response.status === 410) return 'gone'
      return response.ok ? 'sent' : 'waiting'
    } catch {
      // An unreachable sink is a passing failure: the Outbox retries with backoff and the receipt keeps the reason.
      return 'waiting'
    }
  },
}
