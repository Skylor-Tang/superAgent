/** 执行：工单的阶段、授权与动作。一个工单的全部事实在案卷里读得完，列表只负责识别与进入。 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api, useQuery, useStoredChoice } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Confirm, Empty, Icon, Intro, Load, LoadError, Metric, Prose, Segmented, Sheet, StageCell,
  StatusBadge, clockTime, copyText, fullTime, useDomain, type Domain } from '../ui.tsx'
import type { TicketDetail, TicketRow } from '../types.ts'
import { useLocale, type Vars } from '../locale.tsx'
import type { MessageKey } from '../locales/zh.ts'

const FILTERS = [
  { value: 'open', label: 'ex.filter.open' },
  { value: 'person', label: 'ex.filter.person' },
  { value: 'pending', label: 'ex.filter.pending' },
  { value: 'working', label: 'ex.filter.working' },
  { value: 'waiting', label: 'ex.filter.waiting' },
  { value: 'ended', label: 'ex.filter.ended' },
] as const

type Filter = (typeof FILTERS)[number]['value']
type Tab = 'overview' | 'timeline' | 'artifacts'

const filterOf = (value: string | undefined): Filter | undefined => FILTERS.find(item => item.value === value)?.value

export function ExecutionPage({ param, go, notify, state, query }: PageProps) {
  const { t } = useLocale()
  const domain = useDomain()
  const preferredFilter = filterOf(query?.get('filter') ?? undefined) ?? filterOf(param)
  const [filter, setFilter] = useStoredChoice<Filter>(
    'superagent.execution.filter', 'open', FILTERS.map(item => item.value), preferredFilter,
  )
  const [paused, setPaused] = useState<boolean | undefined>(state?.paused)
  const [acting, setActing] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [confirmAccept, setConfirmAccept] = useState(false)
  const [confirmAcceptAll, setConfirmAcceptAll] = useState(false)
  // The confirmation owns the id/thread it was opened for. The drawer can reload or close underneath it without making
  // the confirmed action read a second time from a payload that is no longer there.
  const [stopTarget, setStopTarget] = useState<string>()
  const [acceptTarget, setAcceptTarget] = useState<string>()
  const [limit, setLimit] = useState(100)
  const tickets = useQuery(() => api.tickets(filter, limit), [filter, limit], 3_000)
  const open = useQuery(() => api.tickets('open', 1000), [], 3_000)
  const ended = useQuery(() => api.tickets('ended', 20), [], 5_000)
  const count = (predicate: (row: TicketRow) => boolean) => open.data?.items.filter(predicate).length ?? 0
  const counts = {
    person: count(row => row.stage.stage === 'person'),
    queued: count(row => row.stage.stage === 'working' && row.stage.action === 'queued'),
    working: count(row => row.stage.stage === 'working' && row.stage.action !== 'queued'),
    idle: count(row => row.stage.stage === 'idle'),
  }
  const reviewThreads = [...new Set((open.data?.items ?? []).flatMap(row =>
    row.stage.stage === 'person' && row.stage.action === 'review' ? row.openFollows ?? [] : []))]
  const [selected, setSelected] = useState<string | undefined>(() => param && !filterOf(param) ? param : undefined)

  useEffect(() => {
    const next = filterOf(param)
    if (next) { setFilter(next); setSelected(undefined) }
    else if (param) setSelected(param)
    else setSelected(undefined)
  }, [param])
  useEffect(() => { if (state) setPaused(state.paused) }, [state?.paused])
  useEffect(() => { setLimit(100) }, [filter])

  // A supervisor's queue is read with hands on the keyboard: J/K moves to the next/previous ticket and opens it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key !== 'j' && event.key !== 'k') return
      // A confirmation or search popup is modal: moving the queue underneath it would change what it is about.
      if (document.querySelector('.dialog') || document.querySelector('.search-pop') || document.querySelector('.case')) return
      const target = event.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT' || target?.isContentEditable) return
      const items = tickets.data?.items ?? []
      if (!items.length) return
      event.preventDefault()
      const current = items.findIndex(item => item.id === selected)
      const next = event.key === 'j' ? Math.min(items.length - 1, current + 1) : Math.max(0, current - 1)
      const ticket = items[next]!
      setSelected(ticket.id)
      window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}`
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tickets.data, selected])

  const detail = useQuery(() => selected ? api.ticket(selected) : Promise.resolve(undefined), [selected], 2_500)
  // Changing the selected ticket invalidates any dialog that belonged to the previous one. While a dialog is open the
  // drawer refuses to close on outside clicks, so this effect is not triggered by clicking the dialog itself.
  useEffect(() => {
    setConfirmStop(false)
    setConfirmAccept(false)
    setConfirmAcceptAll(false)
    setStopTarget(undefined)
    setAcceptTarget(undefined)
  }, [selected])

  const act = async (label: string, run: () => Promise<unknown>) => {
    if (acting) return
    setActing(true)
    try {
      await run()
      notify(label)
      detail.reload()
      tickets.reload()
      open.reload()
      ended.reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('ex.failed'), true)
    } finally {
      setActing(false)
    }
  }

  const copy = async (value: string) => {
    try { await copyText(value); notify(t('common.copied')) } catch { notify(t('common.copyFailed'), true) }
  }

  const acceptAll = async () => {
    setConfirmAcceptAll(false)
    const threads = reviewThreads
    if (!threads.length) return
    setActing(true)
    try {
      const results = await Promise.allSettled(threads.map(thread => api.closeThread(thread, 'merged')))
      const failed = results.filter(result => result.status === 'rejected').length
      notify(failed
        ? t('ex.acceptAll.partial', { failed, total: threads.length })
        : t('ex.acceptAll.done', { count: threads.length }), failed > 0)
      detail.reload()
      tickets.reload()
      open.reload()
      ended.reload()
    } finally {
      setActing(false)
    }
  }

  const chooseFilter = (value: Filter) => {
    setFilter(value)
    setSelected(undefined)
    const next = new URLSearchParams(query ?? undefined)
    next.set('filter', value)
    go('execution', undefined, next)
  }

  /** Open the Source page with the ticket's own room and topic, not just the Source's first conversation. */
  const openSource = () => {
    const ticket = detail.data
    if (!ticket?.origin.source) return
    const search = new URLSearchParams()
    const thread = ticket.origin.thread
    if (thread) {
      const id = thread.startsWith(`${ticket.origin.source}:`) ? thread.slice(ticket.origin.source.length + 1) : thread
      const [room, ...rest] = id.split('#')
      if (room) search.set('room', room)
      if (rest.length) search.set('topic', rest.join('#'))
    }
    go('source', ticket.origin.source, search)
  }

  const togglePause = async () => {
    const next = !(paused ?? false)
    try {
      await api.pause(next)
      setPaused(next)
      notify(next ? t('ex.paused') : t('ex.resumed'))
    } catch (error) {
      notify(error instanceof Error ? error.message : t('ex.failed'), true)
    }
  }

  return (
    <>
      <Intro
        eyebrow={t('ex.intro.eyebrow')}
        title={t('ex.intro.title')}
        body={t('ex.intro.body')}
        actions={(
          <>
            <span className="chip">
              <span className="mini-dot teal" aria-hidden="true" />
              {t('ex.workerSlots', { active: state?.workers.active ?? 0, max: state?.workers.max ?? 0 })}
            </span>
            <Btn variant={paused ? 'primary' : 'ghost-danger'} onClick={() => void togglePause()}>
              <Icon name={paused ? 'play' : 'pause'} size={13} />{paused ? t('ex.resume') : t('ex.pause')}
            </Btn>
          </>
        )}
      />

      <div className="metrics">
        <Metric k={t('ex.metric.person')} tone={counts.person ? 'attention' : undefined} dot="signal" active={filter === 'person'} v={open.data ? counts.person : '—'}
          f={t('ex.metric.person.foot')} onClick={() => chooseFilter('person')} />
        <Metric k={t('ex.metric.queued')} active={filter === 'pending'} v={open.data ? counts.queued : '—'} f={t('ex.metric.queued.foot')} onClick={() => chooseFilter('pending')} />
        <Metric k={t('ex.metric.working')} active={filter === 'working'} v={open.data ? counts.working : '—'} f={t('ex.metric.working.foot')} onClick={() => chooseFilter('working')} />
        <Metric k={t('ex.metric.ended')} active={filter === 'ended'} v={ended.data?.total ?? '—'} f={t('ex.metric.ended.foot')} onClick={() => chooseFilter('ended')} />
      </div>

      <Card>
        <CardHead
          title={t('ex.tickets')}
          hint={t('ex.tickets.hint')}
          right={
            <span className="row" style={{ gap: 8 }}>
              {reviewThreads.length > 1 ? (
                <Btn size="sm" variant="primary" disabled={acting} onClick={() => setConfirmAcceptAll(true)}>
                  <Icon name="check" size={12} />{t('ex.acceptAll', { count: reviewThreads.length })}
                </Btn>
              ) : null}
              <span className="faint mono" style={{ fontSize: 10 }} title={t('ex.keyboard')}>J/K</span>
              <Segmented
                value={filter}
                options={FILTERS.map(item => ({ value: item.value, label: t(item.label) }))}
                onChange={chooseFilter}
              />
            </span>
          }
        />
        <div className="card-body tight scroll-x">
          {tickets.error ? <LoadError message={tickets.error} onRetry={tickets.reload} /> : tickets.loading && !tickets.data ? <div className="loading">{t('ex.loading')}</div> : !tickets.data?.items.length ? (
            <Empty title={t('ex.empty.tickets')} hint={t('ex.empty.tickets.hint')}
              action={<Btn size="sm" onClick={() => go('source')}>{t('ov.start.sources')}</Btn>} />
          ) : (
            <table className="rows responsive">
              <thead>
                <tr>
                  <th>{t('ex.col.ticket')}</th>
                  <th style={{ width: 124 }}>{t('ex.col.stage')}</th>
                  <th style={{ width: 68 }}>{t('ex.col.mandate')}</th>
                  <th style={{ width: 130 }}>{t('ex.col.rules')}</th>
                  <th style={{ width: 170 }}>{t('ex.col.thread')}</th>
                  <th className="right" style={{ width: 80 }}>{t('ex.col.updated')}</th>
                </tr>
              </thead>
              <tbody>
                {tickets.data.items.map((ticket: TicketRow) => (
                  <tr key={ticket.id} className={`clickable ${selected === ticket.id ? 'selected' : ''}`} tabIndex={0}
                    onClick={() => { setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` }}
                    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` } }}>
                    <td>
                      <div className="row-title truncate" style={{ maxWidth: 420 }}>{ticket.title}</div>
                      <div className="row-sub">
                        {ticket.id.slice(0, 8)}
                        {ticket.ended ? ` · ${domain.outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome}` : ''}
                        {ticket.report ? ` · ${domain.reportLabel[ticket.report.state] ?? ticket.report.state}` : ''}
                      </div>
                    </td>
                    <td data-label={t('ex.col.stage')}><StageCell ticket={ticket} /></td>
                    <td data-label={t('ex.col.mandate')}><span className="muted">{domain.strengthLabel(ticket.strength)}</span></td>
                    <td data-label={t('ex.col.rules')} className="truncate" style={{ maxWidth: 130 }}>
                      {ticket.rules.length ? <span className="eval-rule">{ticket.rules.join(t('list.separator'))}</span> : <span className="faint">—</span>}
                    </td>
                    <td data-label={t('ex.col.thread')}>
                      {ticket.thread ? (
                        <button type="button" className="thread-link" onClick={event => { event.stopPropagation(); go('trigger', ticket.thread!) }}>
                          {ticket.thread}
                        </button>
                      ) : <span className="faint">—</span>}
                    </td>
                    <td data-label={t('ex.col.updated')} className="right faint nowrap">{ago(ticket.updatedAt, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {tickets.data && tickets.data.total > tickets.data.items.length && limit < 1000 ? (
          <div className="card-foot row spread">
            <span>{t('list.showing', { shown: tickets.data.items.length, total: tickets.data.total })}</span>
            <Btn size="sm" variant="ghost" onClick={() => setLimit(value => Math.min(1000, value + 100))}>{t('list.loadMore')}</Btn>
          </div>
        ) : null}
      </Card>

      <Card>
        <CardHead title={t('ex.ended.recent')} hint={t('ex.ended.hint')} right={
          <span className="faint" style={{ fontSize: 11 }}>{t('tg.count', { count: ended.data?.total ?? 0 })}</span>
        } />
        <div className="card-body tight scroll-x">
          {ended.error ? <LoadError message={ended.error} onRetry={ended.reload} /> : ended.loading && !ended.data ? <div className="loading">{t('ex.loading')}</div> : !ended.data?.items.length ? <Empty title={t('ex.ended.empty')} /> : (
            <table className="rows responsive">
              <thead>
                <tr>
                  <th>{t('ex.col.ticket')}</th>
                  <th style={{ width: 96 }}>{t('ex.col.result')}</th>
                  <th style={{ width: 96 }}>{t('ex.col.endedBy')}</th>
                  <th style={{ width: 120 }}>{t('ex.col.lastReport')}</th>
                  <th className="right" style={{ width: 80 }}>{t('ex.col.endedAt')}</th>
                </tr>
              </thead>
              <tbody>
                {ended.data.items.slice(0, 8).map(ticket => (
                  <tr key={ticket.id} className="clickable" tabIndex={0} onClick={() => { setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` }}
                    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` } }}>
                    <td>
                      <div className="row-title truncate" style={{ maxWidth: 420 }}>{ticket.title}</div>
                      <div className="row-sub">{ticket.id.slice(0, 8)}{ticket.ended?.reason ? ` · ${ticket.ended.reason}` : ''}</div>
                    </td>
                    <td data-label={t('ex.col.result')}>
                      <StatusBadge tone={ticket.ended?.outcome === 'completed' || ticket.ended?.outcome === 'merged' ? 'teal' : ticket.ended?.outcome === 'stopped' ? 'signal' : 'neutral'}>
                        {domain.outcomeLabel[ticket.ended?.outcome ?? ''] ?? ticket.ended?.outcome}
                      </StatusBadge>
                    </td>
                    <td data-label={t('ex.col.endedBy')} className="muted">{ticket.ended?.by === 'human' ? t('ex.by.human') : t('ex.by.executor')}</td>
                    <td data-label={t('ex.col.lastReport')} className="muted">{ticket.report ? (domain.reportLabel[ticket.report.state] ?? ticket.report.state) : '—'}</td>
                    <td data-label={t('ex.col.endedAt')} className="right faint nowrap">{ago(ticket.ended?.at, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Sheet
        open={!!detail.data}
        label={detail.data?.title ?? t('ex.case.label')}
        onClose={() => {
          // A confirmation is rendered outside the drawer. Its clicks must not be mistaken for a click on the backdrop.
          if (confirmStop || confirmAccept || confirmAcceptAll) return
          setSelected(undefined)
          window.location.hash = '#/execution'
        }}
      >
        {detail.data ? (
          <CaseFile
            ticket={detail.data}
            domain={domain}
            acting={acting}
            notify={notify}
            go={go}
            onChanged={() => { detail.reload(); tickets.reload(); open.reload(); ended.reload() }}
            onCopy={value => void copy(value)}
            onOpenSource={detail.data.origin.source ? openSource : undefined}
            onAccept={() => {
              const follow = detail.data?.follows?.find(item => !item.closed)
              if (!follow) return
              setAcceptTarget(follow.thread)
              setConfirmAccept(true)
            }}
            onStop={() => { const id = detail.data?.id; if (id) { setStopTarget(id); setConfirmStop(true) } }}
            onRetry={() => { const id = detail.data?.id; if (id) void act(t('ex.retried'), () => api.retry(id)) }}
            onStatus={() => { const id = detail.data?.id; if (id) void act(t('ex.statusAsked'), () => api.status(id)) }}
            onCloseThread={thread => { void (async () => {
              try { await api.closeThread(thread, 'closed'); notify(t('ex.threadClosed')); detail.reload() } catch (error) { notify(String(error), true) }
            })() }}
            onCloseCase={() => { setSelected(undefined); window.location.hash = '#/execution' }}
          />
        ) : null}
      </Sheet>

      <Confirm
        open={confirmStop}
        danger
        title={t('ex.stop.title')}
        body={t('ex.stop.body')}
        confirmLabel={t('ex.stop.confirm')}
        onCancel={() => { setConfirmStop(false); setStopTarget(undefined) }}
        onConfirm={() => {
          setConfirmStop(false)
          const id = stopTarget
          setStopTarget(undefined)
          if (!id) { notify(t('ex.failed'), true); return }
          void act(t('ex.stopped'), () => api.stop(id, t('ex.stopped')))
        }}
      />
      <Confirm
        open={confirmAccept}
        title={t('ex.accept.title')}
        body={t('ex.accept.body')}
        confirmLabel={t('ex.accept.confirm')}
        onCancel={() => { setConfirmAccept(false); setAcceptTarget(undefined) }}
        onConfirm={() => {
          setConfirmAccept(false)
          const thread = acceptTarget
          setAcceptTarget(undefined)
          if (!thread) { notify(t('ex.failed'), true); return }
          void act(t('ex.accepted'), () => api.closeThread(thread, 'merged'))
        }}
      />
      <Confirm
        open={confirmAcceptAll}
        title={t('ex.acceptAll.title')}
        body={t('ex.acceptAll.body', { count: reviewThreads.length })}
        confirmLabel={t('ex.acceptAll.confirm')}
        onCancel={() => setConfirmAcceptAll(false)}
        onConfirm={() => void acceptAll()}
      />
    </>
  )
}

/* ---------------------------------------------------------------- 案卷 */

/** One fact in a Ticket's story: when it happened, what it was, and what it said. */
interface Step { at: string; kind?: string; tone: 'ok' | 'hot' | 'plain'; who: ReactNode; text?: string; extras?: ReactNode }

/**
 * A Ticket's story, from its Trigger to its end, in the order it happened.
 *
 * Every fact is one the store already holds: the Trigger it came from, the Decision that accepted it, each Assignment's
 * start and end and report, every Input with how far it got, and why the Ticket ended. Nothing here is inferred.
 */
function storyOf(ticket: TicketDetail, t: (key: MessageKey, vars?: Vars) => string, domain: Domain): Step[] {
  const story: Step[] = [{
    at: ticket.origin.at, kind: 'trigger', tone: 'ok',
    who: <>{t('ex.story.trigger')} · <b style={{ color: 'var(--ink-800)' }}>{ticket.origin.actor}</b>@{ticket.origin.source}
      {ticket.origin.thread ? ` · ${ticket.origin.thread}` : ''}</>,
    text: ticket.origin.text,
  }]
  if (ticket.decision) {
    const decision = ticket.decision
    story.push({
      at: decision.at, kind: decision.kind, tone: decision.kind === 'accept' ? 'ok' : 'hot',
      who: <>{t('ex.story.decision')} · {domain.decisionLabel[decision.kind] ?? decision.kind}
        {decision.rules.length ? t('ex.story.matched', { rules: decision.rules.join(t('list.separator')) }) : ''}</>,
      text: domain.reasonText(decision),
    })
  }
  for (const assignment of ticket.assignments.slice().reverse()) {
    story.push({ at: assignment.createdAt, kind: 'assignment', tone: 'plain', who: t('ex.story.assignment') })
    if (assignment.startedAt) story.push({ at: assignment.startedAt, kind: 'assignment', tone: 'plain', who: t('ex.story.started') })
    if (assignment.report) {
      story.push({
        at: assignment.report.at, kind: `report-${assignment.report.state}`,
        tone: assignment.report.state === 'ready' ? 'ok' : assignment.report.state === 'failed' || assignment.report.state === 'blocked' ? 'hot' : 'plain',
        who: t('ex.story.report', { state: domain.reportLabel[assignment.report.state] ?? assignment.report.state }),
        text: assignment.report.summary,
      })
    }
    if (assignment.endedAt) {
      story.push({ at: assignment.endedAt, kind: 'assignment', tone: 'plain', who: t('ex.story.turnEnded', { reason: assignment.endedReason ? ` · ${assignment.endedReason}` : '' }) })
    }
  }
  for (const input of ticket.inputs) {
    story.push({
      at: input.at, kind: 'input', tone: 'plain',
      who: <>{t('ex.story.input', { kind: domain.inputLabel(input.kind) })}{input.human ? t('tg.suffix.person') : ''}{input.context ? t('ex.story.marker.context') : ''}
        {input.undelivered ? t('ex.story.marker.undelivered') : ''}{input.readAt === null ? t('ex.story.marker.deliveredUnread') : ''}{input.readAt ? t('ex.story.marker.read') : ''}</>,
      text: input.text,
      extras: (
        <>
          {input.note ? <div className="tl-note">{t('ex.story.routeNote', { note: input.note })}</div> : null}
          {input.kind === 'policy-changed' ? (
            <div className="tl-note warn">
              {t('ex.story.policyFromTo', { from: (input.from ?? '').slice(0, 6), to: (input.to ?? '').slice(0, 6) })}
              {input.effect?.rules?.length ? t('ex.story.policyRules', { rules: input.effect.rules.map(rule => t('ex.story.policyRule', { name: rule.name, change: rule.change === 'disabled' ? t('ex.rule.disabled') : t('ex.rule.changed') })).join(t('list.separator')) }) : ''}
              {input.effect?.proactive === false ? t('ex.story.proactiveOff') : ''}
              {input.effect?.requesterAllowed === false ? t('ex.story.requesterOff') : ''}
            </div>
          ) : null}
        </>
      ),
    })
  }
  if (ticket.ended) {
    story.push({
      at: ticket.ended.at, kind: `end-${ticket.ended.outcome}`,
      tone: ticket.ended.outcome === 'stopped' ? 'hot' : 'ok',
      who: t('ex.story.end', { outcome: domain.outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome, by: ticket.ended.by === 'human' ? t('ex.by.human') : t('ex.by.executor') }),
      text: ticket.ended.reason,
    })
  }
  return story.sort((a, b) => a.at.localeCompare(b.at))
}

/** The five stops a ticket makes, with the one it is standing on marked current. */
function flowOf(ticket: TicketDetail, t: (key: MessageKey, vars?: Vars) => string, domain: Domain): { label: string; state: 'done' | 'current' | 'todo' }[] {
  const assignments = ticket.assignments.length
  const started = ticket.assignments.some(item => !!item.startedAt)
  const report = ticket.assignments.find(item => item.report)?.report
  const last = ticket.ended
    ? { label: t('ex.flow.ended', { outcome: domain.outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome }), state: 'done' as const }
    : ticket.stage.action === 'review' ? { label: t('ex.flow.review'), state: 'current' as const }
      : ticket.stage.action === 'answer' ? { label: t('ex.flow.answer'), state: 'current' as const }
        : ticket.stage.stage === 'working' ? { label: t('ex.flow.working'), state: 'current' as const }
          : { label: t('ex.flow.review'), state: 'todo' as const }
  return [
    { label: t('ex.flow.trigger'), state: 'done' },
    { label: ticket.decision ? t('ex.flow.decision', { kind: domain.decisionLabel[ticket.decision.kind] ?? ticket.decision.kind }) : t('ex.flow.decision.todo'),
      state: ticket.decision ? 'done' : 'todo' },
    { label: t('ex.flow.assign', { count: assignments }), state: started ? 'done' : ticket.stage.stage === 'working' || ticket.stage.action === 'queued' ? 'current' : 'todo' },
    { label: t('ex.flow.report'), state: report ? 'done' : 'todo' },
    last,
  ]
}

function CaseFile({ ticket, domain, acting, notify, go, onChanged, onCopy, onOpenSource, onAccept, onStop, onRetry, onStatus, onCloseThread, onCloseCase }: {
  ticket: TicketDetail
  domain: Domain
  acting: boolean
  notify: (text: string, error?: boolean) => void
  go: PageProps['go']
  onChanged: () => void
  onCopy: (value: string) => void
  onOpenSource?: () => void
  onAccept: () => void
  onStop: () => void
  onRetry: () => void
  onStatus: () => void
  onCloseThread: (thread: string) => void
  onCloseCase: () => void
}) {
  const { t } = useLocale()
  const [tab, setTab] = useState<Tab>('overview')
  const [note, setNote] = useState('')
  const [answerText, setAnswerText] = useState('')
  const [resultText, setResultText] = useState<string>()
  const [logText, setLogText] = useState<string>()
  const [focusAnswer, setFocusAnswer] = useState(false)
  const answerRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    setNote(''); setAnswerText(''); setResultText(undefined); setLogText(undefined); setTab('overview')
  }, [ticket.id])

  useEffect(() => {
    if (!focusAnswer) return
    answerRef.current?.focus()
    setFocusAnswer(false)
  }, [focusAnswer, tab])

  const story = storyOf(ticket, t, domain)
  const flow = flowOf(ticket, t, domain)
  const report = ticket.assignments.find(assignment => assignment.report)?.report
  const waiting = ticket.stage.stage === 'person'
  const waitingText = ticket.question
    ?? (ticket.report?.state === 'ready' ? ticket.report.summary : ticket.deliveryError ?? ticket.report?.summary ?? t('ex.waitingPerson'))
  const openFollow = ticket.follows?.find(item => !item.closed)

  const sendAnswer = async (): Promise<void> => {
    try {
      await api.answer(ticket.id, answerText.trim())
      setAnswerText('')
      notify(t('ex.answer.sent'))
      onChanged()
    } catch (error) { notify(String(error), true) }
  }

  return (
    <>
      <div className="case-head">
        <div className="case-top">
          <span className="eyebrow">{t('ex.case.eyebrow', { id: ticket.id.slice(0, 10) })}</span>
          <button type="button" className="icon-btn" onClick={onCloseCase} aria-label={t('common.close')} title={t('common.close')}>
            <Icon name="close" size={14} />
          </button>
        </div>
        <h2>{ticket.title}</h2>
        <div className="case-status">
          <StageCell ticket={ticket} />
          {ticket.origin.source ? <span>{ticket.origin.source}{ticket.origin.thread ? ` / ${ticket.origin.thread}` : ''}</span> : null}
          <span aria-hidden="true">·</span>
          <span>{t('ex.case.updated', { time: ago(ticket.updatedAt, t) })}</span>
          <span aria-hidden="true">·</span>
          <span className="mono">{ticket.id.slice(0, 10)}</span>
        </div>
        <div className="case-actions">
          {openFollow ? (
            <Btn size="sm" variant="primary" disabled={acting} onClick={onAccept}>
              <Icon name="check" size={13} />{t('ex.accept')}
            </Btn>
          ) : null}
          {ticket.stage.action === 'answer' ? (
            <Btn size="sm" variant="primary" onClick={() => { setTab('overview'); setFocusAnswer(true) }}>{t('ex.answer.action')}</Btn>
          ) : null}
          {openFollow ? <Btn size="sm" onClick={() => go('trigger', openFollow.thread)}><Icon name="link" size={13} />{t('ex.viewThread')}</Btn> : null}
          {onOpenSource ? <Btn size="sm" onClick={onOpenSource}><Icon name="globe" size={13} />{t('ex.viewSource')}</Btn> : null}
          <Btn size="sm" onClick={() => onCopy(ticket.id)}><Icon name="copy" size={13} />{t('ex.copy.id')}</Btn>
          {ticket.canRetry ? <Btn size="sm" disabled={acting} onClick={onRetry}><Icon name="retry" size={13} />{t('ex.retry')}</Btn> : null}
          {ticket.mayRequestStatus && !ticket.ended ? <Btn size="sm" disabled={acting} onClick={onStatus}>{t('ex.requestStatus')}</Btn> : null}
          {!ticket.ended ? <Btn size="sm" variant="ghost-danger" disabled={acting} onClick={onStop}><Icon name="stop" size={13} />{t('ex.stop')}</Btn> : null}
        </div>
      </div>

      <div className="flow" role="group" aria-label={t('ex.flow.label')}>
        {flow.map((step, index) => (
          <div className={`flow-step ${step.state}`} key={`${index}-${step.label}`}>
            <span className="flow-node">{step.state === 'done' ? <Icon name="check" size={9} /> : null}</span>
            <span title={step.label}>{step.label}</span>
          </div>
        ))}
      </div>

      <div className="case-tabs" role="tablist" aria-label={t('ex.case.tabs')}>
        {(['overview', 'timeline', 'artifacts'] as const).map(id => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} aria-controls={`case-panel-${id}`}
            onClick={() => setTab(id)}>{t(`ex.case.tab.${id}` as MessageKey)}</button>
        ))}
      </div>

      <div className="case-body">
        <div className="case-panel" id="case-panel-overview" role="tabpanel" hidden={tab !== 'overview'}>
          {waiting ? (
            <div className="tl-note warn" style={{ marginTop: 0, marginBottom: 20 }}>
              <b>{domain.stageLabel(ticket.stage)}</b>{' · '}{waitingText}
            </div>
          ) : null}

          <p className="section-label">{t('ex.mandate.title')} · Mandate</p>
          <div className="mandate">
            <div className="m-top">
              <Icon name="shield" size={14} />
              <b>{t(ticket.mandate.strength === 'explicit' ? 'ex.mandate.badge.explicit' : 'ex.mandate.badge.inferred')}</b>
              <span className="faint mono" style={{ fontSize: 10.5 }}>{t('ex.mandate.policyShort', { policy: ticket.mandate.policyVersion.slice(0, 8) })}</span>
            </div>
            <div className="m-scope">{ticket.mandate.scope}</div>
          </div>

          <p className="section-label">{t('ex.section.facts')}</p>
          <dl className="defs">
            <dt>{t('ex.mandate.actor')}</dt><dd>{ticket.mandate.actor.id} <span className="faint">@{ticket.mandate.actor.source}</span></dd>
            <dt>{t('ex.mandate.via')}</dt><dd>{domain.viaLabel[ticket.mandate.basis.via] ?? ticket.mandate.basis.via}
              {ticket.mandate.basis.addressed ? ` · ${ticket.mandate.basis.addressed}` : ''}
              {ticket.mandate.basis.cell ? t('ex.mandate.cell', { cell: ticket.mandate.basis.cell }) : ''}
              {ticket.mandate.basis.row ? t('ex.mandate.row', { row: ticket.mandate.basis.row }) : ''}
            </dd>
            <dt>{t('ex.mandate.strength')}</dt><dd>{ticket.mandate.strength === 'explicit' ? t('ex.mandate.explicit') : t('ex.mandate.inferred')}</dd>
            <dt>{t('ex.mandate.rules')}</dt><dd>{ticket.mandate.basis.rules?.length ? ticket.mandate.basis.rules.join(t('list.separator')) : '—'}</dd>
            <dt>{t('ex.mandate.policy')}</dt><dd className="mono">{ticket.mandate.policyVersion}</dd>
            <dt>{t('ex.mandate.origin')}</dt><dd><Prose>{ticket.origin.text}</Prose></dd>
            {ticket.execution ? (
              <>
                <dt>{t('ex.mandate.dir')}</dt>
                <dd className="row" style={{ gap: 6 }}>
                  <span className="mono" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{ticket.execution.directory}</span>
                  <Btn size="sm" variant="ghost" onClick={() => onCopy(ticket.execution!.directory)}
                    title={t('ex.copy.dir')} ariaLabel={t('ex.copy.dir')}><Icon name="copy" size={12} /></Btn>
                </dd>
              </>
            ) : null}
            {ticket.decision ? (
              <>
                <dt>{t('ex.mandate.decision')}</dt>
                <dd>
                  <span className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    <StatusBadge tone={ticket.decision.kind === 'accept' ? 'teal' : 'neutral'}>{domain.decisionLabel[ticket.decision.kind]}</StatusBadge>
                    <span className="muted" style={{ fontSize: 12 }}>{domain.reasonText(ticket.decision)}</span>
                    <Btn size="sm" variant="ghost" onClick={() => go('eval', ticket.decision!.id)}>{t('common.viewDecision')}</Btn>
                  </span>
                </dd>
              </>
            ) : null}
          </dl>

          {ticket.follows?.length ? (
            <>
              <p className="section-label">{t('ex.follows.title')}</p>
              <div className="stack tight" style={{ marginBottom: 26 }}>
                {ticket.follows.map(follow => (
                  <div className="row spread rule" key={follow.thread} style={{ gap: 8 }}>
                    <span className="mono" style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{follow.thread}</span>
                    <span className="row" style={{ gap: 6 }}>
                      {follow.own ? <StatusBadge tone="neutral">{t('ex.follows.own')}</StatusBadge> : null}
                      {follow.closed
                        ? <StatusBadge tone="teal">{follow.closed.outcome === 'merged' ? t('ex.follows.merged') : t('ex.follows.closed')}</StatusBadge>
                        : <>
                          <StatusBadge tone="amber" icon="clock">{t('ex.follows.awaiting')}</StatusBadge>
                          <Btn size="sm" onClick={() => onCloseThread(follow.thread)}>{t('ex.follows.close')}</Btn>
                        </>}
                    </span>
                  </div>
                ))}
              </div>
            </>
          ) : null}

          <p className="section-label">{t('ex.section.report')}</p>
          {ticket.assignments.length ? (
            <div className="stack" style={{ marginBottom: 26 }}>
              {ticket.assignments.slice().reverse().map(assignment => (
                <div className="rule" key={assignment.id}>
                  <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                    <StatusBadge tone={assignment.live ? 'teal' : 'neutral'}>
                      {assignment.state === 'running' ? t('ex.assign.running') : assignment.state === 'pending' ? t('ex.assign.pending') : t('ex.assign.ended')}
                    </StatusBadge>
                    <span className="mono faint" style={{ fontSize: 10.5 }}>{assignment.id.slice(0, 10)}</span>
                    {assignment.report ? (
                      <StatusBadge tone={assignment.report.state === 'ready' ? 'teal' : assignment.report.state === 'failed' || assignment.report.state === 'blocked' ? 'signal' : 'neutral'}>
                        {domain.reportLabel[assignment.report.state] ?? assignment.report.state}
                      </StatusBadge>
                    ) : null}
                  </div>
                  {assignment.report
                    ? <Prose>{assignment.report.summary}</Prose>
                    : <span className="faint" style={{ fontSize: 11.5 }}>{t('ex.assign.noReport')}</span>}
                  <div className="faint" style={{ fontSize: 10.5 }}>
                    {t('ex.assign.created', { at: fullTime(assignment.createdAt) })}
                    {assignment.startedAt ? t('ex.assign.started', { at: clockTime(assignment.startedAt) }) : ''}
                    {assignment.endedAt ? t('ex.assign.endedAt', { at: clockTime(assignment.endedAt) }) + (assignment.endedReason ? t('ex.assign.reason', { reason: assignment.endedReason }) : '') : ''}
                  </div>
                </div>
              ))}
            </div>
          ) : <Empty title={t('ex.assign.empty')} />}

          {ticket.stage.action === 'answer' ? (
            <>
              <p className="section-label">{t('ex.answer.title')}</p>
              <div className="field" style={{ marginBottom: 22 }}>
                <label htmlFor="case-answer">{t('ex.answer.hint')}</label>
                <textarea id="case-answer" ref={answerRef} value={answerText} onChange={event => setAnswerText(event.target.value)}
                  placeholder={t('ex.answer.placeholder')} />
                <div className="row">
                  <Btn size="sm" variant="primary" disabled={!answerText.trim()} onClick={() => void sendAnswer()}>{t('ex.answer.send')}</Btn>
                </div>
              </div>
            </>
          ) : null}

          {ticket.stage.action !== 'answer' ? (
            <>
              <p className="section-label">{t('ex.note.title')}</p>
              <div className="field">
                <label htmlFor="case-note">{t('ex.note.hint')}</label>
                <textarea id="case-note" value={note} onChange={event => setNote(event.target.value)} placeholder={t('ex.note.placeholder')} />
                <div className="row wrap">
                  <Btn size="sm" disabled={!note.trim() || !!ticket.ended} onClick={async () => {
                    try { await api.note(ticket.id, note.trim()); setNote(''); notify(t('ex.note.sent')); onChanged() } catch (error) { notify(String(error), true) }
                  }}>{t('ex.note.send')}</Btn>
                  {report?.state === 'ready' ? (
                    <Btn size="sm" onClick={async () => {
                      try { await api.reply(ticket.id, `${t('ex.result.prefix')}${report.summary}`); notify(t('ex.result.replied')) } catch (error) { notify(String(error), true) }
                    }}>{t('ex.result.reply')}</Btn>
                  ) : null}
                </div>
              </div>
            </>
          ) : null}
        </div>

        <div className="case-panel" id="case-panel-timeline" role="tabpanel" hidden={tab !== 'timeline'}>
          <p className="section-label">{t('ex.story.title')}</p>
          <div className="timeline">
            {story.length ? story.map((step, index) => (
              <div key={`${step.at}-${index}`} className={`tl-row ${step.tone === 'plain' ? '' : step.tone}`}>
                <div className="tl-time">{clockTime(step.at)}</div>
                <div className="tl-rail"><span className="tl-dot" /></div>
                <div className="tl-content">
                  <b>{step.who}</b>
                  {step.text ? <p>{step.text}</p> : null}
                  {step.extras}
                </div>
              </div>
            )) : <Empty title={t('ex.story.empty')} />}
          </div>
        </div>

        <div className="case-panel" id="case-panel-artifacts" role="tabpanel" hidden={tab !== 'artifacts'}>
          <p className="section-label">{t('ex.artifacts.title')}</p>
          {!ticket.execution ? <Empty title={t('ex.artifacts.empty')} hint={t('ex.artifacts.empty.hint')} /> : (
            <>
              <div className="artifact">
                <div className="artifact-head">
                  <b>RESULT.md</b>
                  <span className="row" style={{ gap: 10 }}>
                    <button type="button" className="text-link" onClick={async () => {
                      try { setResultText((await api.ticketResult(ticket.id)).text) } catch (error) { notify(String(error), true) }
                    }}>{t('ex.artifact.open')}</button>
                    <a className="text-link" href={api.projectUrl(`/api/tickets/${encodeURIComponent(ticket.id)}/result?download=1`)} download>{t('ex.artifact.download')}</a>
                  </span>
                </div>
                {resultText === undefined
                  ? <div className="empty" style={{ padding: 14 }}>{t('ex.artifact.hint')}</div>
                  : <pre>{resultText || t('ex.artifact.emptyFile')}</pre>}
              </div>
              <div className="artifact">
                <div className="artifact-head">
                  <b>worker.log</b>
                  <span className="row" style={{ gap: 10 }}>
                    <button type="button" className="text-link" onClick={async () => {
                      try { setLogText((await api.ticketLog(ticket.id)).text) } catch (error) { notify(String(error), true) }
                    }}>{t('ex.artifact.open')}</button>
                    <a className="text-link" href={api.projectUrl(`/api/tickets/${encodeURIComponent(ticket.id)}/log?download=1`)} download>{t('ex.artifact.download')}</a>
                  </span>
                </div>
                {logText === undefined
                  ? <div className="empty" style={{ padding: 14 }}>{t('ex.artifact.hint')}</div>
                  : <pre>{logText || t('ex.artifact.emptyFile')}</pre>}
              </div>
            </>
          )}
        </div>
      </div>
    </>
  )
}
