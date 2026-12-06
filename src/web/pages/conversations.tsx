/** A cross-project inbox: read every project's forum together, but open and write in the project that owns the room. */
import { useEffect, useMemo, useState } from 'react'
import type { PageProps } from '../page.ts'
import { api, setProject, useQuery } from '../api.ts'
import { useLocale } from '../locale.tsx'
import { ago, Btn, Card, CardHead, Chip, Empty, Icon, LoadError, fullTime } from '../ui.tsx'
import type { ConversationRoom } from '../types.ts'

const keyOf = (room: Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'>): string =>
  `${room.projectId}\u0000${room.sourceId}\u0000${room.room}`

export function ConversationsPage(_: PageProps) {
  const { t, pick } = useLocale()
  const [project, setProjectFilter] = useState('')
  const [selected, setSelected] = useState<Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'> | undefined>()
  // The room list follows the project filter; the message page follows the selected room. Keeping them separate means
  // selecting a room does not collapse the list to that one project.
  const list = useQuery(() => api.conversations({ ...project ? { project } : {}, limit: 100 }), [project], 4_000)
  const page = useQuery(() => selected
    ? api.conversations({ project: selected.projectId, source: selected.sourceId, room: selected.room, limit: 100 })
    : Promise.resolve(undefined), [selected?.projectId, selected?.sourceId, selected?.room], 4_000)

  useEffect(() => {
    // A project filter may leave the remembered room behind; clear it rather than asking for a room outside the filter.
    if (selected && project && selected.projectId !== project) setSelected(undefined)
  }, [project, selected])

  const data = list.data
  const rooms = useMemo(() => data?.rooms.filter(room => room.messages > 0) ?? [], [data])
  const currentRoom = useMemo(() => rooms.find(room => selected && keyOf(room) === keyOf(selected)), [rooms, selected])
  const messages = page.data?.messages ?? data?.messages ?? []
  const hasMessages = !!messages.length
  const error = list.error ?? page.error

  const open = (room: Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'>): void => {
    // The aggregate view is read-only. Opening a room selects its project, lands on that project's Source page and lets
    // its own conversation endpoint own every subsequent write.
    setProject(room.projectId)
    const query = new URLSearchParams({ room: room.room })
    window.location.hash = `#/source/${encodeURIComponent(room.sourceId)}?${query.toString()}`
    window.location.reload()
  }

  const selectRoom = (room: Pick<ConversationRoom, 'projectId' | 'sourceId' | 'room'>): void => {
    setSelected(room)
  }

  return (
    <>
      <div className="row spread wrap" style={{ marginBottom: 10 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <label className="field" style={{ margin: 0 }}>
            <span className="faint" style={{ fontSize: 11 }}>{t('cv.column.project')}</span>
            <select value={project} onChange={event => { setProjectFilter(event.target.value); setSelected(undefined) }}>
              <option value="">{t('cv.allProjects')}</option>
              {data?.projects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {selected ? (
            <Btn size="sm" variant="ghost" onClick={() => setSelected(undefined)}>{t('cv.allRooms')}</Btn>
          ) : null}
        </div>
        <span className="faint" style={{ fontSize: 11 }}>{t('cv.readOnly')}</span>
      </div>

      {!data ? (error ? <LoadError message={error} onRetry={list.reload} /> : <div className="loading">{t('cv.loading')}</div>) : null}

      {data ? (
        <div className="grid side-main">
          <Card>
            <CardHead title={t('cv.rooms')} hint={t('cv.rooms.hint', { count: rooms.length })} right={
              <Btn size="sm" variant="ghost" onClick={() => { list.reload(); page.reload() }}>{t('rt.refresh')}</Btn>
            } />
            <div className="card-body tight">
              {!rooms.length ? <Empty title={t('cv.empty.rooms')} /> : (
                <div className="list">
                  {rooms.map(room => {
                    const active = selected && keyOf(room) === keyOf(selected)
                    return (
                      <button type="button" key={keyOf(room)} className={`list-row ${active ? 'selected' : ''}`} onClick={() => selectRoom(room)}>
                        <span className="grow">
                          <span className="title">{pick(room.roomLabel)}</span>
                          <span className="sub">
                            <span className="cv-project">{room.projectName}</span>
                            <span> · {room.messages} </span>
                            {room.lastAt ? <span> · {ago(room.lastAt, t)}</span> : null}
                          </span>
                        </span>
                        <Icon name="chevron" size={14} className="faint" />
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </Card>

          <Card>
            <CardHead
              title={currentRoom ? pick(currentRoom.roomLabel) : t('cv.recent')}
              hint={currentRoom ? `${currentRoom.projectName} · ${currentRoom.sourceId}` : t('cv.recentHint')}
              right={currentRoom ? <Btn size="sm" variant="primary" onClick={() => open(currentRoom)}>{t('cv.open')}</Btn> : undefined}
            />
            <div className="card-body tight">
              {!hasMessages ? <Empty title={t('cv.empty.messages')} hint={t('cv.empty.messages.hint')} /> : (
                <div className="cv-messages">
                  {messages.map(message => (
                    <article className="cv-message" key={`${message.projectId}:${message.sourceId}:${message.id}`}>
                      <div className="cv-message-meta">
                        <Chip tone="line">{message.projectName}</Chip>
                        <span className="faint">{pick(message.roomLabel)}</span>
                        {message.topic ? <Chip tone="violet">{message.topic}</Chip> : null}
                        <span className="spacer" />
                        <span className="faint nowrap">{fullTime(message.at)}</span>
                      </div>
                      <div className="cv-message-head">
                        <b>{message.actorName ?? message.actor}</b>
                        {!message.human ? <Chip tone="amber">{t('cv.bot')}</Chip> : null}
                      </div>
                      <div className="cv-message-text">{message.text}</div>
                      {!currentRoom ? (
                        <button type="button" className="cv-open" onClick={() => open(message)}>
                          {t('cv.open')}<Icon name="chevron" size={12} />
                        </button>
                      ) : null}
                    </article>
                  ))}
                </div>
              )}
            </div>
          </Card>
        </div>
      ) : null}

      {error && data ? <div className="toast error" role="alert">{error}<Btn size="sm" variant="ghost" onClick={() => { list.reload(); page.reload() }}>{t('retry')}</Btn></div> : null}
    </>
  )
}
