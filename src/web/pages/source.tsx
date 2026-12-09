/** 来源：每个来源的状态与计数，以及它自己的「话」——对话区，智能体的回复也写回这里。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Empty, Icon, Intro, LoadError, StatusBadge, fullTime, clockTime } from '../ui.tsx'
import type { ForumMessage } from '../types.ts'
import { useLocale } from '../locale.tsx'

export function SourcePage({ go, notify, param, query }: PageProps) {
  const { t, pick } = useLocale()
  const sources = useQuery(() => api.sources(), [], 4_000)
  const [active, setActive] = useState<string | undefined>(param)
  const instance = sources.data?.instances.find(item => item.id === (param ?? active)) ?? sources.data?.instances[0]

  useEffect(() => { if (param) setActive(param) }, [param])
  useEffect(() => {
    if (!active && sources.data?.instances[0]) setActive(sources.data.instances[0].id)
  }, [sources.data, active])

  const forum = instance?.kind === 'forum'
  const outbox = sources.data?.outbox.filter(receipt => !instance || receipt.source === instance.id) ?? []

  return (
    <>
      <Intro
        eyebrow={t('src.intro.eyebrow')}
        title={t('src.intro.title')}
        body={t('src.intro.body')}
        actions={sources.data ? <span className="chip">{t('src.summary', { count: sources.data.instances.length })}</span> : undefined}
      />

      {sources.error ? <Card><LoadError message={sources.error} onRetry={sources.reload} /></Card> : null}
      {sources.loading && !sources.data ? <Card><div className="loading">{t('src.loading')}</div></Card> : null}

      {sources.data?.instances.length ? (
        <div className="source-cards">
          {sources.data.instances.map(item => (
            <button type="button" key={item.id} className={`source-card ${instance?.id === item.id ? 'on' : ''}`}
              aria-current={instance?.id === item.id ? 'true' : undefined}
              onClick={() => { setActive(item.id); go('source', item.id) }}>
              <span className="source-top">
                <b>{pick(item.title)}</b>
                <code>{item.id}</code>
                {item.problem ? <StatusBadge tone="red">{t('src.invalidConfig')}</StatusBadge>
                  : <StatusBadge tone={item.enabled ? 'teal' : 'neutral'}>{item.enabled ? t('src.enabled') : t('src.disabled')}</StatusBadge>}
              </span>
              <span className="source-desc">{pick(item.description)}</span>
              <span className="source-stats">
                <span>{t('src.stat.received')}<b>{item.counts.received}</b></span>
                <span>{t('src.stat.filtered')}<b>{item.counts.filtered}</b></span>
                <span>{t('src.stat.fanned')}<b>{item.counts.fannedOut}</b></span>
              </span>
              <span className="source-scope">
                {t('src.receivingScope')} · {item.scopes.length
                  ? item.scopes.map(scope => `${pick(scope.label)}:${scope.observed ? t('src.scope.observed') : t('src.scope.mention')}`).join(' / ')
                  : t('src.scope.none')}
              </span>
              {item.problem ? <span className="tl-note err" style={{ marginTop: 10 }}>{item.problem}</span> : null}
              {item.health?.message ? (
                <span className="row" style={{ gap: 6, marginTop: 10, fontSize: 11.5 }}>
                  <span className={`mini-dot ${item.health.state === 'error' ? 'red' : 'teal'}`} aria-hidden="true" />
                  <span className="muted">{item.health.message}</span>
                </span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {instance && forum ? (
        <Conversation sourceId={instance.id} enabled={instance.enabled} notify={notify}
          initialRoom={query?.get('room') ?? undefined} initialTopic={query?.get('topic') ?? undefined}
          onConfigure={() => go('settings', `sources:${instance.id}`)}
          onSelect={(room, topic) => {
            const next = new URLSearchParams({ room })
            if (topic) next.set('topic', topic)
            go('source', instance.id, next)
          }}
          footer={(
            <div className="outbox">
              <span className={`mini-dot ${outbox.length ? 'amber' : 'teal'}`} aria-hidden="true" />
              <span>{t('src.outbox.bar', { count: outbox.length })}</span>
              <span aria-hidden="true">·</span>
              <span className="faint">{t('src.dropped.hint')}</span>
            </div>
          )} />
      ) : null}

      {instance && !forum ? (
        <Card>
          <CardHead
            title={t(instance.kind === 'github' ? 'src.github.title' : 'src.hook.title')}
            hint={t(instance.kind === 'github' ? 'src.github.hint' : 'src.hook.hint')}
            right={<button type="button" className="text-link" onClick={() => go('settings', `sources:${instance.id}`)}>{t('src.configure')} →</button>}
          />
          <div className="card-body stack">
            <div className="router-endpoint">
              <code className="mono truncate" title={`POST /api/sources/${instance.id}/${instance.kind === 'github' ? 'events' : 'posts'}`}>
                POST /api/sources/{instance.id}/{instance.kind === 'github' ? 'events' : 'posts'}
              </code>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              {t(instance.kind === 'github' ? 'src.github.body' : 'src.hook.body', { id: instance.id })}
            </div>
            <div className="tl-note">
              {t(instance.kind === 'github' ? 'src.github.token' : 'src.hook.sink')}
            </div>
          </div>
        </Card>
      ) : null}

      <Card>
        <CardHead title={t('src.outbox.title')} hint={t('src.outbox.hint')} right={
          <span className="faint" style={{ fontSize: 11 }}>{t('tg.count', { count: sources.data?.outbox.length ?? 0 })}</span>
        } />
        <div className="card-body tight scroll-x">
          {!sources.data?.outbox.length ? <Empty title={t('src.outbox.empty')} /> : (
            <table className="rows responsive">
              <thead><tr><th>{t('src.dropped.col.text')}</th><th>{t('src.dropped.col.target')}</th><th>{t('st.health.failures')}</th><th>{t('st.health.message')}</th><th className="right">{t('src.dropped.col.at')}</th><th /></tr></thead>
              <tbody>
                {sources.data.outbox.map(receipt => (
                  <tr key={receipt.id}>
                    <td data-label={t('src.dropped.col.text')} className="truncate" style={{ maxWidth: 360 }}>{receipt.text}</td>
                    <td data-label={t('src.dropped.col.target')} className="muted mono">{receipt.source}:{receipt.thread}</td>
                    <td data-label={t('st.health.failures')}>
                      {receipt.failures
                        ? <StatusBadge tone="red">{t('src.outbox.failed', { count: receipt.failures })}</StatusBadge>
                        : <StatusBadge tone="neutral" icon="clock">{t('src.outbox.pending')}</StatusBadge>}
                    </td>
                    <td data-label={t('st.health.message')} className="muted truncate" style={{ maxWidth: 260 }}>{receipt.lastError ?? '—'}</td>
                    <td data-label={t('src.dropped.col.at')} className="right faint nowrap">{ago(receipt.at, t)}</td>
                    <td>
                      <Btn size="sm" variant="ghost" onClick={async () => {
                        try { const result = await api.retryReceipt(receipt.id); notify(result.retried ? t('src.outbox.retrying') : t('src.outbox.empty')); sources.reload() }
                        catch (error) { notify(String(error), true) }
                      }}>{t('src.outbox.retry')}</Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card>
        <CardHead title={t('src.dropped.title')} hint={t('src.dropped.hint')} />
        <div className="card-body tight scroll-x">
          {!sources.data?.dropped.length ? <Empty title={t('src.dropped.empty')} /> : (
            <table className="rows responsive">
              <thead><tr><th>{t('src.dropped.col.text')}</th><th>{t('src.dropped.col.target')}</th><th>{t('src.dropped.col.reason')}</th><th className="right">{t('src.dropped.col.at')}</th></tr></thead>
              <tbody>
                {sources.data.dropped.map(receipt => (
                  <tr key={receipt.id}>
                    <td data-label={t('src.dropped.col.text')} className="truncate" style={{ maxWidth: 360 }}>{receipt.text}</td>
                    <td data-label={t('src.dropped.col.target')} className="muted mono">{receipt.source}:{receipt.thread}</td>
                    <td data-label={t('src.dropped.col.reason')}><StatusBadge tone="amber">{receipt.droppedReason ?? 'unknown'}</StatusBadge></td>
                    <td data-label={t('src.dropped.col.at')} className="right faint nowrap">{ago(receipt.at, t)}</td>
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

/**
 * The conversation a Source owns. Writing here is writing to the Source: the message becomes a Trigger, and the agent's
 * answer comes back through the same Channel, not through this component.
 */
function Conversation({ sourceId, enabled, notify, initialRoom, initialTopic, onSelect, onConfigure, footer }: {
  sourceId: string; enabled: boolean; notify: (text: string, error?: boolean) => void
  initialRoom?: string; initialTopic?: string; onSelect: (room: string, topic?: string) => void
  onConfigure: () => void
  footer?: ReactNode
}) {
  const { t, pick } = useLocale()
  const [room, setRoom] = useState<string | undefined>(initialRoom)
  const [topic, setTopic] = useState<string | undefined>(initialTopic)
  const [newTopic, setNewTopic] = useState('')
  const [draft, setDraft] = useState('')
  const [actor, setActor] = useState('mei')
  const [asBot, setAsBot] = useState(false)
  const [mention, setMention] = useState(true)
  const [sending, setSending] = useState(false)
  const scopes = useQuery(() => api.sources(), [], 0)
  const instance = scopes.data?.instances.find(item => item.id === sourceId)
  const rooms = instance?.scopes ?? []
  const agentName = String(instance?.config.agent ?? 'superagent')
  const current = rooms.some(item => item.id === room) ? room : rooms[0]?.id
  const roomKey = `${sourceId}\0${current ?? ''}\0${topic ?? ''}`
  const conversation = useQuery(
    () => current
      ? api.conversation(sourceId, current, topic).then(data => ({ ...data, roomKey }))
      : Promise.resolve(undefined),
    [sourceId, current, topic], 2_500)
  const [archive, setArchive] = useState<ForumMessage[]>([])
  const [hasMore, setHasMore] = useState<boolean | undefined>()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const roomKeyRef = useRef(roomKey)
  roomKeyRef.current = roomKey
  // Keep everything this room has shown, not only the newest page: a poll that drops the oldest messages must not create
  // a hole between a loaded history page and the current page.
  const messages = archive.length ? archive : conversation.data?.messages ?? []
  const canLoadOlder = hasMore ?? conversation.data?.hasMore ?? false
  useEffect(() => { setArchive([]); setHasMore(undefined) }, [roomKey])
  useEffect(() => {
    const data = conversation.data
    if (!data || data.roomKey !== roomKey) return
    setArchive(current => {
      const byId = new Map(current.map(message => [message.id, message]))
      let changed = false
      for (const message of data.messages) {
        if (!byId.has(message.id)) changed = true
        byId.set(message.id, message)
      }
      if (!changed) return current
      return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    })
  }, [conversation.data, roomKey])
  const loadOlder = async (): Promise<void> => {
    const oldest = messages[0]
    if (!current || !oldest || loadingOlder) return
    setLoadingOlder(true)
    const key = roomKey
    try {
      const page = await api.conversation(sourceId, current, topic, `${oldest.at}|${oldest.id}`)
      if (roomKeyRef.current !== key) return
      setArchive(current => {
        const byId = new Map(current.map(message => [message.id, message]))
        for (const message of page.messages) byId.set(message.id, message)
        return [...byId.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
      })
      setHasMore(page.hasMore)
    } catch (error) { notify(String(error), true) }
    finally { setLoadingOlder(false) }
  }

  // A link from a Ticket names a room and topic; when it changes, follow it without remounting the Source page.
  useEffect(() => {
    setRoom(initialRoom)
    setTopic(initialTopic)
    setNewTopic('')
  }, [initialRoom, initialTopic, sourceId])

  const list = useRef<HTMLDivElement>(null)
  const nearBottom = useRef(true)
  // A room or topic starts at its newest message; later messages only follow when the reader is already at the bottom,
  // so reading history is not interrupted by a poll. The newest id, not the page length, detects a new message once a
  // full page is already showing.
  const newest = conversation.data?.messages.at(-1)?.id
  useEffect(() => { nearBottom.current = true }, [current, topic])
  useEffect(() => {
    const node = list.current
    if (node && nearBottom.current) node.scrollTop = node.scrollHeight
  }, [newest, current, topic])

  const send = async () => {
    if (!enabled || !draft.trim() || !current) return
    setSending(true)
    const outgoingTopic = newTopic.trim() || topic
    try {
      await api.post(sourceId, {
        room: current,
        ...outgoingTopic ? { topic: outgoingTopic } : {},
        actor: asBot ? 'ci-bot' : actor,
        actorName: asBot ? 'ci-bot' : ({ mei: 'Mei', lin: 'Lin', stranger: 'Stranger' }[actor] ?? actor),
        text: draft.trim(),
        human: !asBot,
        ...mention ? { addressed: 'mention' as const } : {},
      })
      setDraft('')
      setNewTopic('')
      if (outgoingTopic) setTopic(outgoingTopic)
      if (current) onSelect(current, outgoingTopic || undefined)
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
        right={<button type="button" className="text-link" onClick={onConfigure}>{t('src.configure')} →</button>}
      />
      <div className="room-tabs" role="tablist" aria-label={t('src.forum.title')}>
        {rooms.map(scope => (
          <button key={scope.id} type="button" role="tab" className="room-tab" aria-pressed={current === scope.id}
            onClick={() => { setRoom(scope.id); setTopic(undefined); setNewTopic(''); onSelect(scope.id) }}>
            {pick(scope.label)} · {scope.observed ? t('src.scope.observed') : t('src.scope.mention')}
          </button>
        ))}
      </div>
      {conversation.data?.topics.length ? (
        <div className="room-tabs" style={{ borderBottom: '1px solid var(--line-soft)' }}>
          <span className="eyebrow" style={{ alignSelf: 'center' }}>{t('src.topic')}</span>
          <button type="button" className="room-tab" aria-pressed={!topic}
            onClick={() => { setTopic(undefined); setNewTopic(''); if (current) onSelect(current) }}>
            {t('src.topic.main')}
          </button>
          {conversation.data.topics.map(item => (
            <button key={item.topic} type="button" className="room-tab" aria-pressed={topic === item.topic}
              onClick={() => { setTopic(item.topic); setNewTopic(''); if (current) onSelect(current, item.topic) }}>
              {item.topic} · {item.messages}
            </button>
          ))}
        </div>
      ) : null}
      <div className="conversation">
        <div className="bubbles" ref={list} onScroll={() => {
          const node = list.current
          if (node) nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
        }}>
          {conversation.error ? <LoadError message={conversation.error} onRetry={conversation.reload} /> : conversation.loading && !conversation.data ? (
            <div className="loading">{t('src.loadingMessages')}</div>
          ) : !messages.length ? (
            <Empty title={t('src.empty.messages')} hint={t('src.empty.messages.hint')} />
          ) : null}
          {canLoadOlder ? (
            <div className="row" style={{ justifyContent: 'center' }}>
              <Btn size="sm" variant="ghost" disabled={loadingOlder} onClick={() => void loadOlder()}>
                {loadingOlder ? t('src.loadingOlder') : t('src.loadOlder')}
              </Btn>
            </div>
          ) : null}
          {messages.map(message => (
            <Message key={message.id} message={message} self={asBot ? 'ci-bot' : actor} agentName={agentName} />
          ))}
        </div>
        <div className="composer">
          <label className="sr" htmlFor="src-draft">{t('src.aria.content')}</label>
          <textarea
            id="src-draft"
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder={enabled ? (mention ? t('src.placeholder.mention') : t('src.placeholder.plain')) : t('src.disabledHint')}
            onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send() }}
            aria-label={t('src.aria.content')}
            disabled={!enabled}
          />
          {!enabled ? <div className="tl-note warn">{t('src.disabledHint')}</div> : null}
          <div className="composer-row">
            <input className="field" value={newTopic} onChange={event => setNewTopic(event.target.value)}
              placeholder={t('src.topic.placeholder')} aria-label={t('src.topic.aria')}
              title={t('src.topic.hint')} style={{ width: 156 }} disabled={!enabled} />
            <select value={actor} onChange={event => setActor(event.target.value)} style={{ width: 128 }} disabled={asBot} aria-label={t('src.aria.sender')}>
              <option value="mei">{t('src.sender.mei')}</option>
              <option value="lin">{t('src.sender.lin')}</option>
              <option value="stranger">{t('src.sender.stranger')}</option>
            </select>
            <label className="switch"><input type="checkbox" checked={asBot} onChange={event => setAsBot(event.target.checked)} /><span className="track" />{t('src.asBot')}</label>
            <label className="switch"><input type="checkbox" checked={mention} onChange={event => setMention(event.target.checked)} /><span className="track" />{t('src.mentionAgent')}</label>
            <span className="spacer" />
            <span className="faint" style={{ fontSize: 11 }}>{t('src.sendHint')}</span>
            <Btn variant="primary" size="sm" onClick={() => void send()} disabled={!enabled || sending || !draft.trim()}>
              <Icon name="send" size={13} />{t('src.send')}
            </Btn>
          </div>
        </div>
      </div>
      {footer}
    </Card>
  )
}

function Message({ message, self, agentName }: { message: ForumMessage; self: string; agentName: string }) {
  const { t } = useLocale()
  const agent = message.actor === agentName
  const initials = (message.actorName ?? message.actor).slice(0, 2)
  return (
    <div className={`bubble-row ${agent ? 'agent' : ''} ${message.actor === self ? 'mine' : ''}`}>
      <span className="b-av" aria-hidden="true">{agent ? 'SA' : initials}</span>
      <div style={{ minWidth: 0 }}>
        <div className="b-meta">
          {message.actorName ?? message.actor}
          {message.addressed ? t('src.suffix.addressed') : ''}
          {' · '}
          <span title={fullTime(message.at)}>{clockTime(message.at)}</span>
        </div>
        <div className="b-text">{message.text}</div>
      </div>
    </div>
  )
}
