/** A cross-project inbox: read every project's rooms together, but open and write in the project that owns the room. */
import { useEffect, useMemo, useState } from 'react'
import type { PageProps } from '../page.ts'
import { api, setProject, useQuery } from '../api.ts'
import { useLocale } from '../locale.tsx'
import { ago, Btn, Card, CardHead, Empty, Icon, Intro, LoadError, fullTime, clockTime } from '../ui.tsx'
import type { ConversationMessage, ConversationRoom } from '../types.ts'

const keyOf = (room: Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'>): string =>
  `${room.projectId}\u0000${room.sourceId}\u0000${room.room}`

export function ConversationsPage(_: PageProps) {
  const { t, pick } = useLocale()
  const [projectFilter, setProjectFilter] = useState('')
  const [selected, setSelected] = useState<Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'> | undefined>()
  // The room list follows the project filter; the message page follows the selected room. Keeping them separate means
  // selecting a room does not collapse the list to that one project.
  const list = useQuery(() => api.conversations({ ...projectFilter ? { project: projectFilter } : {}, limit: 100 }), [projectFilter], 4_000)
  const page = useQuery(() => selected
    ? api.conversations({ project: selected.projectId, source: selected.sourceId, room: selected.room, limit: 100 })
    : Promise.resolve(undefined), [selected?.projectId, selected?.sourceId, selected?.room], 4_000)

  useEffect(() => {
    // A project filter may leave the remembered room behind; clear it rather than asking for a room outside the filter.
    if (selected && projectFilter && selected.projectId !== projectFilter) setSelected(undefined)
  }, [projectFilter, selected])

  const data = list.data
  const rooms = useMemo(() => data?.rooms.filter(room => room.messages > 0) ?? [], [data])
  const currentRoom = useMemo(() => rooms.find(room => selected && keyOf(room) === keyOf(selected)), [rooms, selected])
  const messages = page.data?.messages ?? data?.messages ?? []
  const hasMessages = !!messages.length
  const error = list.error ?? page.error

  /** The rooms, grouped by project, so the aggregate view still says which project each room belongs to. */
  const groups = useMemo(() => {
    const byProject = new Map<string, ConversationRoom[]>()
    for (const room of rooms) {
      const list = byProject.get(room.projectName) ?? []
      list.push(room)
      byProject.set(room.projectName, list)
    }
    return [...byProject.entries()]
  }, [rooms])

  const open = (room: Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'>): void => {
    // The aggregate view is read-only. Opening a room selects its project, lands on that project's Source page and lets
    // its own conversation endpoint own every subsequent write.
    setProject(room.projectId)
    const query = new URLSearchParams({ room: room.room })
    window.location.hash = `#/source/${encodeURIComponent(room.sourceId)}?${query.toString()}`
    window.location.reload()
  }

  const projectCount = data?.projects.filter(project => rooms.some(room => room.projectId === project.id)).length ?? 0

  return (
    <>
      <Intro
        eyebrow={t('cv.intro.eyebrow')}
        title={t('cv.intro.title')}
        body={t('cv.intro.body')}
        actions={<span className="chip"><span className="mini-dot teal" aria-hidden="true" />{t('cv.summary', { rooms: rooms.length, projects: projectCount })}</span>}
      />

      {!data ? (error ? <LoadError message={error} onRetry={list.reload} /> : <div className="loading">{t('cv.loading')}</div>) : null}

      {data ? (
        <div className="conv-layout">
          <Card>
            <CardHead title={t('cv.rooms')} hint={t('cv.rooms.hint', { count: rooms.length })} right={
              <label className="field" style={{ margin: 0 }}>
                <span className="sr">{t('cv.column.project')}</span>
                <select value={projectFilter} onChange={event => { setProjectFilter(event.target.value); setSelected(undefined) }}
                  aria-label={t('cv.column.project')} style={{ width: 132 }}>
                  <option value="">{t('cv.allProjects')}</option>
                  {data.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            } />
            <div className="conv-rooms">
              {!rooms.length ? <Empty title={t('cv.empty.rooms')} /> : groups.map(([project, items]) => (
                <div key={project}>
                  <div className="conv-group-title">{project}</div>
                  {items.map(room => (
                    <button type="button" key={keyOf(room)} className="conv-room"
                      aria-current={selected && keyOf(room) === keyOf(selected) ? 'true' : undefined}
                      onClick={() => setSelected(room)}>
                      <span className="r-mark" aria-hidden="true" />
                      <span className="r-text">
                        <span className="r-name">{pick(room.roomLabel)}</span>
                        <span className="r-sub">{room.sourceId}/{room.room} · {t('cv.messages', { count: room.messages })} · {ago(room.lastAt, t)}</span>
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
            {selected ? (
              <div className="card-foot">
                <button type="button" className="text-link" onClick={() => setSelected(undefined)}>{t('cv.allRooms')}</button>
              </div>
            ) : null}
          </Card>

          <Card>
            <div className="conv-stream-head">
              <h3>{currentRoom ? pick(currentRoom.roomLabel) : t('cv.recent')}</h3>
              {currentRoom ? <span className="chip">{currentRoom.projectName}</span> : null}
              <span className="hint">{currentRoom ? `${currentRoom.sourceId} · ${t('cv.readOnlyShort')}` : t('cv.recentHint')}</span>
              <span className="spacer" />
              {currentRoom ? <Btn size="sm" onClick={() => open(currentRoom)}><Icon name="arrowUpRight" size={12} />{t('cv.open')}</Btn> : null}
            </div>
            <div className="conv-messages">
              {!hasMessages ? <Empty title={t('cv.empty.messages')} hint={t('cv.empty.messages.hint')} /> : messages.map(message => (
                <MessageRow key={`${message.projectId}:${message.sourceId}:${message.id}`} message={message}
                  onOpen={currentRoom ? undefined : () => open(message)} />
              ))}
            </div>
            <div className="conv-readonly">
              <Icon name="shield" size={14} />
              <span>{t('cv.readOnly')}</span>
            </div>
          </Card>
        </div>
      ) : null}

      {error && data ? <div className="toast error" role="alert">{error}<Btn size="sm" variant="ghost" onClick={() => { list.reload(); page.reload() }}>{t('retry')}</Btn></div> : null}
    </>
  )
}

function MessageRow({ message, onOpen }: { message: ConversationMessage; onOpen?: () => void }) {
  const { t, pick } = useLocale()
  const agent = !message.human
  const initials = (message.actorName ?? message.actor).slice(0, 2)
  return (
    <article className="msg-row">
      <span className={`msg-avatar ${agent ? 'agent' : ''}`} aria-hidden="true">{agent ? 'SA' : initials}</span>
      <div style={{ minWidth: 0 }}>
        <div className="msg-head">
          <b>{message.actorName ?? message.actor}</b>
          <time title={fullTime(message.at)}>{clockTime(message.at)}</time>
          <span className="faint" style={{ fontSize: 10.5 }}>{message.projectName} · {pick(message.roomLabel)}</span>
        </div>
        <div className="msg-text">{message.text}</div>
        {(message.addressed || message.topic || agent || onOpen) ? (
          <div className="msg-tags">
            {message.addressed ? <span className="tag-mini signal">{t('cv.tag.addressed')}</span> : null}
            {message.topic ? <span className="tag-mini violet">{message.topic}</span> : null}
            {agent ? <span className="tag-mini amber">{t('cv.bot')}</span> : null}
            {onOpen ? <button type="button" className="tag-mini" style={{ border: 0, cursor: 'pointer' }} onClick={onOpen}>{t('cv.open')}</button> : null}
          </div>
        ) : null}
      </div>
    </article>
  )
}
