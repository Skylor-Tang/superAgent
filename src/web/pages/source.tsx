/** 来源：每个来源的状态与计数，以及它自己的「话」——对话区，智能体的回复也写回这里。 */
import { useEffect, useRef, useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Dot, Empty, Icon, LoadError, Segmented, ago as timeAgo, fullTime } from '../ui.tsx'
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

  return (
    <>
      {sources.error ? <Card><LoadError message={sources.error} onRetry={sources.reload} /></Card> : null}
      {sources.loading && !sources.data ? <Card><div className="loading">{t('src.loading')}</div></Card> : null}
      {sources.data?.instances.length ? (
        <div className="source-switch">
          <Segmented
            value={instance?.id ?? ''}
            options={sources.data.instances.map(item => ({ value: item.id, label: pick(item.title) }))}
            onChange={id => go('source', id)}
          />
        </div>
      ) : null}
      <div className="grid cols-3">
        {sources.data?.instances.map(item => (
          <Card key={item.id} className={`source-card ${instance?.id === item.id ? 'active' : ''}`}>
            <CardHead
              title={<span className="row" style={{ gap: 8 }}>{pick(item.title)}<span className="chip line mono">{item.id}</span></span>}
              right={
                <span className="row" style={{ gap: 8 }}>
                  {item.problem ? <Chip tone="red">{t('src.invalidConfig')}</Chip> : null}
                  <Chip tone={item.enabled ? 'teal' : 'line'}>{item.enabled ? t('src.enabled') : t('src.disabled')}</Chip>
                  <Btn size="sm" variant="ghost" onClick={() => go('settings', `sources:${item.id}`)}>{t('src.configure')}<Icon name="chevron" size={12} /></Btn>
                </span>
              }
            />
            <div className="card-body stack">
              <div className="muted" style={{ fontSize: 12 }}>{pick(item.description)}</div>
              {item.problem ? <div className="tl-note err">{item.problem}</div> : null}
              <div className="stat-row">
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
                <Btn size="sm" disabled={instance?.id === item.id}
                  onClick={() => go('source', item.id)}>
                  {instance?.id === item.id ? t('src.viewing') : t('src.viewSource')}
                </Btn>
              </div>
            </div>
          </Card>
        ))}
      </div>

      {instance && forum ? (
        <Conversation sourceId={instance.id} enabled={instance.enabled} notify={notify}
          initialRoom={query?.get('room') ?? undefined} initialTopic={query?.get('topic') ?? undefined}
          onSelect={(room, topic) => {
            const next = new URLSearchParams({ room })
            if (topic) next.set('topic', topic)
            go('source', instance.id, next)
          }} />
      ) : null}

      {instance && !forum ? (
        <Card>
          <CardHead
            title={t(instance.kind === 'github' ? 'src.github.title' : 'src.hook.title')}
            hint={t(instance.kind === 'github' ? 'src.github.hint' : 'src.hook.hint')}
          />
          <div className="card-body stack">
            <div className="muted" style={{ fontSize: 12 }}>
              <span className="mono">POST /api/sources/{instance.id}/{instance.kind === 'github' ? 'events' : 'posts'}</span>
              <div style={{ marginTop: 4 }}>
                {t(instance.kind === 'github' ? 'src.github.body' : 'src.hook.body', { id: instance.id })}
              </div>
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
                    <td data-label={t('src.dropped.col.target')} className="secondary mono">{receipt.source}:{receipt.thread}</td>
                    <td data-label={t('st.health.failures')}>{receipt.failures ? <Chip tone="red">{t('src.outbox.failed', { count: receipt.failures })}</Chip> : <Chip tone="line">{t('src.outbox.pending')}</Chip>}</td>
                    <td data-label={t('st.health.message')} className="secondary truncate" style={{ maxWidth: 260 }}>{receipt.lastError ?? '—'}</td>
                    <td data-label={t('src.dropped.col.at')} className="right faint nowrap">{timeAgo(receipt.at, t)}</td>
                    <td><Btn size="sm" variant="ghost" onClick={async () => {
                      try { const result = await api.retryReceipt(receipt.id); notify(result.retried ? t('src.outbox.retrying') : t('src.outbox.empty')); sources.reload() }
                      catch (error) { notify(String(error), true) }
                    }}>{t('src.outbox.retry')}</Btn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card>
        <CardHead title={t('src.dropped.title')} hint={t('src.dropped.hint')} />
        <div className="card-body tight">
          {!sources.data?.dropped.length ? <Empty title={t('src.dropped.empty')} /> : (
            <table className="rows responsive">
              <thead><tr><th>{t('src.dropped.col.text')}</th><th>{t('src.dropped.col.target')}</th><th>{t('src.dropped.col.reason')}</th><th className="right">{t('src.dropped.col.at')}</th></tr></thead>
              <tbody>
                {sources.data.dropped.map(receipt => (
                  <tr key={receipt.id}>
                    <td data-label={t('src.dropped.col.text')} className="truncate" style={{ maxWidth: 360 }}>{receipt.text}</td>
                    <td data-label={t('src.dropped.col.target')} className="secondary mono">{receipt.source}:{receipt.thread}</td>
                    <td data-label={t('src.dropped.col.reason')}><Chip tone="amber">{receipt.droppedReason ?? 'unknown'}</Chip></td>
                    <td data-label={t('src.dropped.col.at')} className="right faint nowrap">{timeAgo(receipt.at, t)}</td>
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
function Conversation({ sourceId, enabled, notify, initialRoom, initialTopic, onSelect }: {
  sourceId: string; enabled: boolean; notify: (text: string, error?: boolean) => void
  initialRoom?: string; initialTopic?: string; onSelect: (room: string, topic?: string) => void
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
        right={
          <Segmented
            value={current ?? ''}
            options={rooms.map(scope => ({ value: scope.id, label: `${pick(scope.label)}${scope.observed ? t('src.scope.all') : ''}` }))}
            onChange={value => { setRoom(value); setTopic(undefined); setNewTopic(''); onSelect(value) }}
          />
        }
      />
      {conversation.data?.topics.length ? (
        <div className="card-body" style={{ paddingTop: 8, paddingBottom: 0 }}>
          <div className="row wrap" style={{ gap: 6 }}>
            <span className="faint" style={{ fontSize: 11 }}>{t('src.topic')}</span>
            <button className={`chip ${!topic ? 'teal' : 'line'}`} style={{ border: 0, cursor: 'pointer' }}
              onClick={() => { setTopic(undefined); setNewTopic(''); if (current) onSelect(current) }}>
              {t('src.topic.main')}
            </button>
            {conversation.data.topics.map(item => (
              <button key={item.topic} className={`chip ${topic === item.topic ? 'teal' : 'line'}`} style={{ border: 0, cursor: 'pointer' }}
                onClick={() => { setTopic(item.topic); setNewTopic(''); if (current) onSelect(current, item.topic) }}>{item.topic} · {item.messages}</button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="conversation">
        <div className="messages" ref={list} onScroll={() => {
          const node = list.current
          if (node) nearBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
        }}>
          {conversation.error ? <LoadError message={conversation.error} onRetry={conversation.reload} /> : conversation.loading && !conversation.data ? (
            <div className="loading">{t('src.loadingMessages')}</div>
          ) : !messages.length ? (
            <Empty title={t('src.empty.messages')} hint={t('src.empty.messages.hint')} />
          ) : null}
          {canLoadOlder ? (
            <div className="row" style={{ justifyContent: 'center', paddingBottom: 4 }}>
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
          <textarea
            value={draft}
            onChange={event => setDraft(event.target.value)}
            placeholder={enabled ? (mention ? t('src.placeholder.mention') : t('src.placeholder.plain')) : t('src.disabledHint')}
            onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send() }}
            aria-label={t('src.aria.content')}
            disabled={!enabled}
          />
          {!enabled ? <div className="tl-note warn">{t('src.disabledHint')}</div> : null}
          <div className="row wrap">
            <input value={newTopic} onChange={event => setNewTopic(event.target.value)}
              placeholder={t('src.topic.placeholder')} aria-label={t('src.topic.aria')}
              title={t('src.topic.hint')} style={{ width: 156 }} disabled={!enabled} />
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
            <Btn variant="primary" size="sm" onClick={() => void send()} disabled={!enabled || sending || !draft.trim()}>
              <Icon name="send" size={13} />{t('src.send')}
            </Btn>
          </div>
        </div>
      </div>
    </Card>
  )
}

function Message({ message, self, agentName }: { message: ForumMessage; self: string; agentName: string }) {
  const { t } = useLocale()
  const agent = message.actor === agentName
  const initials = (message.actorName ?? message.actor).slice(0, 2).toUpperCase()
  return (
    <div className={`msg ${agent ? 'agent' : ''} ${message.actor === self ? 'mine' : ''}`}>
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
