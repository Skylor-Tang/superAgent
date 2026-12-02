/** 来源：每个来源的状态与计数，以及它自己的「话」——对话区，智能体的回复也写回这里。 */
import { useEffect, useRef, useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Dot, Empty, Icon, Segmented, ago as timeAgo, fullTime } from '../ui.tsx'
import type { ForumMessage } from '../types.ts'
import { useLocale } from '../locale.tsx'

export function SourcePage({ go, notify, param }: PageProps) {
  const { t, pick } = useLocale()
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
              title={<span className="row" style={{ gap: 8 }}>{pick(item.title)}<span className="chip line mono">{item.id}</span></span>}
              right={
                <span className="row" style={{ gap: 8 }}>
                  {item.problem ? <Chip tone="red">{t('src.invalidConfig')}</Chip> : null}
                  <Chip tone={item.enabled ? 'teal' : 'line'}>{item.enabled ? t('src.enabled') : t('src.disabled')}</Chip>
                  <Btn size="sm" variant="ghost" onClick={() => go('settings')}>{t('src.configure')}<Icon name="chevron" size={12} /></Btn>
                </span>
              }
            />
            <div className="card-body stack">
              <div className="muted" style={{ fontSize: 12 }}>{pick(item.description)}</div>
              {item.problem ? <div className="tl-note err">{item.problem}</div> : null}
              <div className="grid cols-3" style={{ gap: 10 }}>
                <Stat label={t('src.stat.received')} value={item.counts.received} />
                <Stat label={t('src.stat.filtered')} value={item.counts.filtered} />
                <Stat label={t('src.stat.fanned')} value={item.counts.fannedOut} />
              </div>
              <div className="row spread">
                <span className="faint" style={{ fontSize: 11 }}>{t('src.receivingScope')}</span>
                <span className="row wrap" style={{ gap: 4 }}>
                  {item.scopes.map(scope => (
                    <span key={scope.id} className="chip" title={scope.observed ? t('src.scope.observedHint') : t('src.scope.mentionHint')}>
                      {pick(scope.label)}{scope.observed ? t('src.scope.all') : t('src.scope.mentionOnly')}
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
                <Btn size="sm" onClick={() => { setActive(item.id); go('source') }}>{t('src.viewSource')}</Btn>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {instance && forum ? <Conversation sourceId={instance.id} notify={notify} /> : null}

      {instance && !forum ? (
        <Card>
          <CardHead title={t('src.hook.title')} hint={t('src.hook.hint')} />
          <div className="card-body stack">
            <div className="muted" style={{ fontSize: 12 }}>
              POST <span className="mono">/api/sources/{instance.id}/posts</span>
              <div style={{ marginTop: 4 }}>{t('src.hook.body')}</div>
            </div>
            <div className="tl-note">
              {t('src.hook.sink')}
            </div>
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHead title={t('src.dropped.title')} hint={t('src.dropped.hint')} />
        <div className="card-body tight">
          {!sources.data?.dropped.length ? <Empty title={t('src.dropped.empty')} /> : (
            <table className="rows">
              <thead><tr><th>{t('src.dropped.col.text')}</th><th>{t('src.dropped.col.target')}</th><th>{t('src.dropped.col.reason')}</th><th className="right">{t('src.dropped.col.at')}</th></tr></thead>
              <tbody>
                {sources.data.dropped.map(receipt => (
                  <tr key={receipt.id}>
                    <td className="truncate" style={{ maxWidth: 360 }}>{receipt.text}</td>
                    <td className="secondary mono">{receipt.source}:{receipt.thread}</td>
                    <td><Chip tone="amber">{receipt.droppedReason ?? 'unknown'}</Chip></td>
                    <td className="right faint nowrap">{timeAgo(receipt.at, t)}</td>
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
  const { t, pick } = useLocale()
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
      notify(t('src.posted'))
    } catch (error) {
      notify(error instanceof Error ? error.message : t('src.postFailed'), true)
    } finally {
      setSending(false)
    }
  }

  return (
    <Card>
      <CardHead
        title={t('src.forum.title')}
        hint={t('src.forum.hint')}
        right={
          <Segmented
            value={current ?? ''}
            options={rooms.map(scope => ({ value: scope.id, label: `${pick(scope.label)}${scope.observed ? t('src.scope.all') : ''}` }))}
            onChange={value => setRoom(value)}
          />
        }
      />
      {conversation.data?.topics.length ? (
        <div className="card-body" style={{ paddingTop: 8, paddingBottom: 0 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="faint" style={{ fontSize: 11 }}>{t('src.topic')}</span>
            <button className={`chip ${!topic ? 'teal' : 'line'}`} style={{ border: 0, cursor: 'pointer' }} onClick={() => setTopic(undefined)}>
              {t('src.topic.main')}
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
            <Empty title={t('src.empty.messages')} hint={t('src.empty.messages.hint')} />
          ) : null}
          {conversation.data?.messages.map(message => (
            <Message key={message.id} message={message} />
          ))}
        </div>
        <div className="composer">
          <textarea
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder={mention ? t('src.placeholder.mention') : t('src.placeholder.plain')}
            onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send() }}
            aria-label={t('src.aria.content')}
          />
          <div className="row wrap">
            <select value={actor} onChange={event => setActor(event.target.value)} style={{ width: 108 }} disabled={asBot} aria-label={t('src.aria.sender')}>
              <option value="mei">{t('src.sender.mei')}</option>
              <option value="lin">{t('src.sender.lin')}</option>
              <option value="stranger">{t('src.sender.stranger')}</option>
            </select>
            <span className="chip line">
              <label className="switch sm" style={{ fontSize: 11.5 }}>
                <input type="checkbox" checked={asBot} onChange={event => setAsBot(event.target.checked)} />
                <span className="track" />
                {t('src.asBot')}
              </label>
            </span>
            <span className="chip line">
              <label className="switch sm" style={{ fontSize: 11.5 }}>
                <input type="checkbox" checked={mention} onChange={event => setMention(event.target.checked)} />
                <span className="track" />
                {t('src.mentionAgent')}
              </label>
            </span>
            <span className="topbar-spacer" />
            <span className="faint" style={{ fontSize: 11 }}>{t('src.sendHint')}</span>
            <Btn variant="primary" size="sm" onClick={() => void send()} disabled={sending || !draft.trim()}>
              <Icon name="send" size={13} />{t('src.send')}
            </Btn>
          </div>
        </div>
      </div>
    </Card>
  )
}

function Message({ message }: { message: ForumMessage }) {
  const { t, pick } = useLocale()
  const agent = !message.human
  const initials = (message.actorName ?? message.actor).slice(0, 2).toUpperCase()
  return (
    <div className={`msg ${agent ? 'agent' : ''} ${message.human && message.actor !== 'superagent' ? 'mine' : ''}`}>
      <div className="avatar">{agent ? 'SA' : initials}</div>
      <div>
        <div className="meta">
          {message.actorName ?? message.actor}
          {message.addressed ? t('src.suffix.addressed') : ''}
          {' · '}{fullTime(message.at)}
        </div>
        <div className="bubble">{message.text}</div>
      </div>
    </div>
  )
}

void ago
