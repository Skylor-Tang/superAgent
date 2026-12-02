/**
 * The forum Source: the product's own conversation, and the surface where a person writes to the agent.
 *
 * It is a real Source, not a simulation. A room is the receiving scope (the admission table's row); a topic inside a room
 * is a Thread, which is how one room can hold several independent conversations. A message a person posts becomes a
 * Trigger and goes through the same gate and the same Eval as any other Source; the agent's answer appears in the room
 * because the Channel wrote it there, not because the panel guessed.
 *
 * `reviewRoom` is the analogue of a pull request: when a Ticket reports a result, its worker opens a topic there and the
 * Ticket follows it. The Ticket then stays open (awaiting review) until that topic is closed.
 */
import { key } from '../../core/ids.ts'
import type { ChannelRef, Trigger } from '../../core/model.ts'
import type { ScopeResult } from '../../core/ports.ts'
import type { SourceKind } from './kind.ts'
import type { SourceContext } from './context.ts'

export interface ForumRoom { id: string; name: string; observesAll: boolean }
export interface ForumConfig { kind: 'forum'; agent: string; rooms: ForumRoom[]; reviewRoom: string }

/** A Thread's id: the room, or `room#topic` when the conversation is a topic inside it. */
export const forumThreadId = (room: string, topic?: string): string => topic ? `${room}#${topic}` : room
/** Split a Thread id back into its room and its topic. */
export const forumThreadParts = (id: string): { room: string; topic?: string } => {
  const [room, ...rest] = id.split('#')
  return { room: room!, ...rest.length ? { topic: rest.join('#') } : {} }
}

const validate = (raw: unknown): Record<string, unknown> => {
  const value = raw as Partial<ForumConfig> | undefined
  if (!value || typeof value !== 'object') throw new Error('forum configuration must be an object')
  const rooms = Array.isArray(value.rooms) ? value.rooms : []
  if (!rooms.length) throw new Error('forum needs at least one room')
  for (const room of rooms) {
    if (typeof room?.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(room.id)) throw new Error('each room needs a lowercase id')
    if (typeof room.name !== 'string' || !room.name.trim()) throw new Error(`room ${room.id} needs a name`)
  }
  return {
    kind: 'forum',
    agent: typeof value.agent === 'string' && value.agent ? value.agent : 'superagent',
    reviewRoom: typeof value.reviewRoom === 'string' ? value.reviewRoom : '',
    rooms: rooms.map(room => ({ id: room.id, name: room.name, observesAll: !!room.observesAll })),
  }
}

/**
 * SAFETY: `validate` is the only writer of a stored forum configuration and it refuses anything that is not a
 * `ForumConfig`, so every call site below may treat the stored object as one.
 */
const asConfig = (config: Record<string, unknown>): ForumConfig => config as unknown as ForumConfig

const room = (config: Record<string, unknown>, id: unknown): ForumRoom | undefined =>
  asConfig(config).rooms.find(item => item.id === id)

/** Post one message into a room (or a topic of it) as the Source's own write. */
const write = (ctx: SourceContext, config: Record<string, unknown>, input: {
  id: string; room: string; topic?: string; actor: string; actorName?: string; human: boolean
  text: string; addressed?: 'mention' | 'direct'; kind: 'message' | 'reply'
}): void => {
  ctx.store.forumAppend({
    id: input.id, source: ctx.id, room: input.room, at: ctx.now(), actor: input.actor,
    ...input.actorName ? { actorName: input.actorName } : {}, human: input.human, text: input.text,
    ...input.addressed ? { addressed: input.addressed } : {}, kind: input.kind, ...input.topic ? { topic: input.topic } : {},
  })
  void config
}

/** One immutable event from a message in a room. */
const triggerOf = (ctx: SourceContext, config: Record<string, unknown>, input: {
  id: string; room: ForumRoom; topic?: string; label?: string; actor: string; human: boolean; text: string
  addressed?: 'mention' | 'direct'
}): Trigger => {
  const thread = forumThreadId(input.room.id, input.topic)
  return {
    id: input.id, source: ctx.id, threads: [{ source: ctx.id, id: thread }],
    actor: { source: ctx.id, id: input.actor }, human: input.human,
    ...input.addressed ? { addressed: input.addressed } : {},
    at: ctx.now(), text: input.text,
    channel: { source: ctx.id, thread, address: { room: input.room.id, ...input.topic ? { topic: input.topic } : {} } } satisfies ChannelRef,
    meta: {
      scope: input.room.id, observed: input.room.observesAll, room: input.room.name,
      ...input.actor === asConfig(config).agent && !input.human ? { own: true } : {},
      agent: asConfig(config).agent,
      ...input.topic ? { topic: input.topic, label: input.label ?? `${input.room.name} · ${input.topic}` } : { label: input.label ?? input.room.name },
    },
  }
}

/**
 * The forum Source. `observesAll` decides whether an unaddressed message in that room can become a candidate at all: it is
 * Source configuration, deliberately separate from the Policy that decides what a candidate means.
 */
export const forumSource: SourceKind = {
  id: 'forum',
  title: { zh: '论坛 / 对话区', en: 'Forum' },
  description: {
    zh: '产品内建的对话来源。房间里的人可以直接对智能体说话，智能体的回复也写回同一个房间；一个房间里的「话题」是一条独立线程。',
    en: 'The product\'s own conversation. A person writes in a room, and the agent answers there; a topic inside a room is its own thread.',
  },
  fields: [
    { key: 'agent', label: { zh: '智能体账号', en: 'Agent account' }, type: 'text', hint: { zh: '回复以此账号发出', en: 'Replies are posted as this account' } },
    {
      key: 'rooms', label: { zh: '房间', en: 'Rooms' }, type: 'rows',
      hint: { zh: '「全部消息」打开时，未点名智能体的消息也会被读取', en: 'With "all messages" on, unaddressed messages are read too' },
      rows: [
        { key: 'id', label: { zh: 'ID', en: 'Id' }, type: 'text', placeholder: 'general' },
        { key: 'name', label: { zh: '名称', en: 'Name' }, type: 'text', placeholder: '综合讨论' },
        { key: 'observesAll', label: { zh: '全部消息', en: 'All messages' }, type: 'switch' },
      ],
    },
    {
      key: 'reviewRoom', label: { zh: '验收房间', en: 'Review room' }, type: 'text', advanced: true,
      placeholder: 'review',
      hint: { zh: '结果在这里开一个话题，工单跟随它直到被验收（相当于 PR）', en: 'A result opens a topic here and the Ticket follows it until it is accepted (like a pull request)' },
    },
  ],
  defaults: () => ({
    enabled: true,
    config: {
      kind: 'forum', agent: 'superagent', reviewRoom: 'review',
      rooms: [
        { id: 'general', name: '综合讨论', observesAll: true },
        { id: 'support', name: '用户支持', observesAll: false },
        { id: 'design', name: '设计评审', observesAll: true },
        { id: 'review', name: '验收', observesAll: false },
      ],
    },
  }),
  validate,
  scopes: config => asConfig(config).rooms.map(room => ({ id: room.id, label: room.name, observed: room.observesAll })),
  scope(config, trigger): ScopeResult {
    // A Source drops the agent's own messages before the domain sees them: an agent that answers itself is a loop.
    if (trigger.meta?.own === true) return { listened: false, reason: 'ownMessage' }
    const found = room(config, trigger.meta?.scope)
    if (!found) return { listened: false, reason: 'noSuchRoom' }
    return { listened: true, observed: found.observesAll, row: found.id }
  },
  async post(ctx, config, input) {
    const found = room(config, input.scope)
    if (!found) throw new Error(`Unknown room ${input.scope}`)
    const at = ctx.now()
    const thread = forumThreadId(found.id, input.topic)
    const id = key('forum', ctx.id, thread, input.actor, at, input.text)
    write(ctx, config, {
      id, room: found.id, ...input.topic ? { topic: input.topic } : {}, actor: input.actor,
      ...input.actorName ? { actorName: input.actorName } : {}, human: input.human, text: input.text, kind: 'message',
      ...input.addressed ? { addressed: input.addressed } : {},
    })
    ctx.receive(triggerOf(ctx, config, {
      id, room: found, ...input.topic ? { topic: input.topic } : {}, ...input.label ? { label: input.label } : {},
      actor: input.actor, human: input.human, text: input.text, ...input.addressed ? { addressed: input.addressed } : {},
    }))
    return { triggerId: id }
  },
  async send(ctx, config, message): Promise<'sent' | 'gone' | 'waiting'> {
    const { room: roomId, topic } = forumThreadParts(message.channel.thread)
    const found = room(config, message.channel.address.room ?? roomId)
    if (!found) return 'gone'
    const agent = asConfig(config).agent
    write(ctx, config, {
      id: message.id, room: found.id, ...message.channel.address.topic ? { topic: message.channel.address.topic } : {},
      actor: agent, actorName: agent, human: false, text: message.text, kind: 'reply',
    })
    void topic
    return 'sent'
  },
  /**
   * Close one of its Threads: the analogue of merging a pull request. The Source records the close and tells the Engine,
   * which is how a Ticket that followed the Thread ends with that outcome.
   */
  close(ctx, config, thread, outcome) {
    const at = ctx.now()
    ctx.store.kvSetJson(`forum:closed:${thread}`, { at, outcome })
    ctx.engine.threadClosed({ source: ctx.id, id: thread }, outcome, at)
    void config
  },
  closed(ctx, thread) {
    return ctx.store.kvGetJson<{ at: string; outcome: 'merged' | 'closed' }>(`forum:closed:${thread}`)
  },
}
