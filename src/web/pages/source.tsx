/** 来源：每个来源的状态与计数，以及它自己的「话」——对话区，智能体的回复也写回这里。 */
import { useEffect, useRef, useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Dot, Empty, Icon, Segmented, ago as timeAgo, fullTime, text } from '../ui.tsx'
import type { ForumMessage } from '../types.ts'

export function SourcePage({ go, notify, param }: PageProps) {
  const sources = useQuery(() => api.sources(), [], 4_000)
  const [active, setActive] = useState<string | undefined>(param)
  const instance = sources.data?.instances.find(item => item.id === active) ?? sources.data?.instances[0]

  useEffect(() => {
    if (!active && sources.data?.instances[0]) setActive(sources.data.instances[0].id)
  }, [sources.data, active])

  const forum = instance?.kind === 'forum'

  return (
    <>
      <div className="grid cols-2">
        {sources.data?.instances.map(item => (
          <Card key={item.id}>
            <CardHead
              title={<span className="row" style={{ gap: 8 }}>{text(item.title)}<span className="chip line mono">{item.id}</span></span>}
              right={
                <span className="row" style={{ gap: 8 }}>
                  {item.problem ? <Chip tone="red">配置无效</Chip> : null}
                  <Chip tone={item.enabled ? 'teal' : 'line'}>{item.enabled ? '已启用' : '已停用'}</Chip>
                  <Btn size="sm" variant="ghost" onClick={() => go('settings')}>配置<Icon name="chevron" size={12} /></Btn>
                </span>
              }
            />
            <div className="card-body stack">
              <div className="muted" style={{ fontSize: 12 }}>{text(item.description)}</div>
              {item.problem ? <div className="tl-note err">{item.problem}</div> : null}
              <div className="grid cols-3" style={{ gap: 10 }}>
                <Stat label="24h 触发" value={item.counts.received} />
                <Stat label="被过滤" value={item.counts.filtered} />
                <Stat label="到达工单" value={item.counts.fannedOut} />
              </div>
              <div className="row spread">
                <span className="faint" style={{ fontSize: 11 }}>接收范围</span>
                <span className="row wrap" style={{ gap: 4 }}>
                  {item.scopes.map(scope => (
                    <span key={scope.id} className="chip" title={scope.observed ? '读取该范围内的全部消息' : '只读取点名智能体的消息'}>
                      {text(scope.label)}{scope.observed ? ' · 全部' : ' · 仅点名'}
                    </span>
                  ))}
                </span>
              </div>
              {item.health?.message ? (
                <div className="row" style={{ fontSize: 11.5 }}>
                  <Dot tone={item.health.state === 'error' ? 'error' : 'idle'} />
                  <span className="muted">{item.health.message}</span>
                </div>
              ) : null}
              <div className="row" style={{ gap: 6 }}>
                <Btn size="sm" onClick={() => { setActive(item.id); go('source') }}>查看来源</Btn>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {instance && forum ? <Conversation sourceId={instance.id} notify={notify} /> : null}

      {instance && !forum ? (
        <Card>
          <CardHead title="接入方式" hint="这个来源由外部系统写入，回复发往它的 sink" />
          <div className="card-body stack">
            <div className="muted" style={{ fontSize: 12 }}>
              POST <span className="mono">/api/sources/{instance.id}/posts</span>，body
              {' '}<span className="mono">{'{ room, actor, text, human, addressed? }'}</span>。
              也可以用面板右上角的面板动作发出同一条消息。
            </div>
            <div className="tl-note">
              配置了 sink 后，智能体的每条回复都会以 JSON POST 到该地址；sink 不可达时消息保留为待发送并按 5 秒起指数退避重试，不会丢失。
            </div>
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHead title="被丢弃的回复" hint="只有对话永远无法接收时才会丢弃，并保留原因" />
        <div className="card-body tight">
          {!sources.data?.dropped.length ? <Empty title="没有被丢弃的回复" /> : (
            <table className="rows">
              <thead><tr><th>内容</th><th>目标</th><th>原因</th><th className="right">时间</th></tr></thead>
              <tbody>
                {sources.data.dropped.map(receipt => (
                  <tr key={receipt.id}>
                    <td className="truncate" style={{ maxWidth: 360 }}>{receipt.text}</td>
                    <td className="secondary mono">{receipt.source}:{receipt.thread}</td>
                    <td><Chip tone="amber">{receipt.droppedReason ?? 'unknown'}</Chip></td>
                    <td className="right faint nowrap">{timeAgo(receipt.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div>
      <div className="faint" style={{ fontSize: 10.5, letterSpacing: '0.04em' }}>{label}</div>
      <div className="num" style={{ fontSize: 20, fontWeight: 600, lineHeight: 1.2 }}>{value}</div>
    </div>
  )
}

/**
 * The conversation a Source owns. Writing here is writing to the Source: the message becomes a Trigger, and the agent's
 * answer comes back through the same Channel, not through this component.
 */
function Conversation({ sourceId, notify }: { sourceId: string; notify: (text: string, error?: boolean) => void }) {
  const [room, setRoom] = useState<string>()
  const [topic, setTopic] = useState<string | undefined>()
  const [draft, setDraft] = useState('')
  const [actor, setActor] = useState('mei')
  const [asBot, setAsBot] = useState(false)
  const [mention, setMention] = useState(true)
  const [sending, setSending] = useState(false)
  const scopes = useQuery(() => api.sources(), [], 0)
  const instance = scopes.data?.instances.find(item => item.id === sourceId)
  const rooms = instance?.scopes ?? []
  const current = room ?? rooms[0]?.id
  const conversation = useQuery(
    () => current ? api.conversation(sourceId, current, topic) : Promise.resolve(undefined),
    [sourceId, current, topic], 2_500)

  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // The newest message is the one a person came to read; the list opens at the bottom, like a conversation does.
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [conversation.data?.messages.length, current, topic])

  const send = async () => {
    if (!draft.trim() || !current) return
    setSending(true)
    try {
      await api.post(sourceId, {
        room: current,
        ...topic ? { topic } : {},
        actor: asBot ? 'ci-bot' : actor,
        actorName: asBot ? 'ci-bot' : (actor === 'mei' ? 'Mei' : 'Lin'),
        text: draft.trim(),
        human: !asBot,
        ...mention ? { addressed: 'mention' as const } : {},
      })
      setDraft('')
      conversation.reload()
      notify('已投递，事件正在进入管线')
    } catch (error) {
      notify(error instanceof Error ? error.message : '发送失败', true)
    } finally {
      setSending(false)
    }
  }

  return (
    <Card>
      <CardHead
        title="对话区"
        hint="在这里说话＝向来源写入一条事件；智能体的回复由渠道写回同一个房间"
        right={
          <Segmented
            value={current ?? ''}
            options={rooms.map(scope => ({ value: scope.id, label: `${text(scope.label)}${scope.observed ? ' · 全部' : ''}` }))}
            onChange={value => setRoom(value)}
          />
        }
      />
      {conversation.data?.topics.length ? (
        <div className="card-body" style={{ paddingTop: 8, paddingBottom: 0 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="faint" style={{ fontSize: 11 }}>话题</span>
            <button className={`chip ${!topic ? 'teal' : 'line'}`} style={{ border: 0, cursor: 'pointer' }} onClick={() => setTopic(undefined)}>
              房间主话题
            </button>
            {conversation.data.topics.map(item => (
              <button key={item.topic} className={`chip ${topic === item.topic ? 'teal' : 'line'}`} style={{ border: 0, cursor: 'pointer' }}
                onClick={() => setTopic(item.topic)}>{item.topic} · {item.messages}</button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="conversation">
        <div className="messages" ref={list}>
          {!conversation.data?.messages.length ? (
            <Empty title="这个房间还没有消息" hint="发一条点名 @superagent 的请求，或在设置里切到 auto 模式" />
          ) : null}
          {conversation.data?.messages.map(message => (
            <Message key={message.id} message={message} />
          ))}
        </div>
        <div className="composer">
          <textarea
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder={mention ? '@superagent 请修复页脚标点的错别字' : '这个标题有错别字（未点名：只有「全部消息」的房间里才会被读取）'}
            onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send() }}
            aria-label="消息内容"
          />
          <div className="row wrap">
            <select value={actor} onChange={event => setActor(event.target.value)} style={{ width: 108 }} disabled={asBot} aria-label="发送者">
              <option value="mei">Mei（名单内）</option>
              <option value="lin">Lin（名单内）</option>
              <option value="stranger">陌生人</option>
            </select>
            <span className="chip line">
              <label className="switch sm" style={{ fontSize: 11.5 }}>
                <input type="checkbox" checked={asBot} onChange={event => setAsBot(event.target.checked)} />
                <span className="track" />
                以机器人身份
              </label>
            </span>
            <span className="chip line">
              <label className="switch sm" style={{ fontSize: 11.5 }}>
                <input type="checkbox" checked={mention} onChange={event => setMention(event.target.checked)} />
                <span className="track" />
                点名智能体
              </label>
            </span>
            <span className="topbar-spacer" />
            <span className="faint" style={{ fontSize: 11 }}>⌘↵ 发送</span>
            <Btn variant="primary" size="sm" onClick={() => void send()} disabled={sending || !draft.trim()}>
              <Icon name="send" size={13} />发送
            </Btn>
          </div>
        </div>
      </div>
    </Card>
  )
}

function Message({ message }: { message: ForumMessage }) {
  const agent = !message.human
  const initials = (message.actorName ?? message.actor).slice(0, 2).toUpperCase()
  return (
    <div className={`msg ${agent ? 'agent' : ''} ${message.human && message.actor !== 'superagent' ? 'mine' : ''}`}>
      <div className="avatar">{agent ? 'SA' : initials}</div>
      <div>
        <div className="meta">
          {message.actorName ?? message.actor}
          {message.addressed ? ' · 点名' : ''}
          {' · '}{fullTime(message.at)}
        </div>
        <div className="bubble">{message.text}</div>
      </div>
    </div>
  )
}

void ago
