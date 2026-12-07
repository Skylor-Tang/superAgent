/** 执行：工单的阶段、授权与动作。一个工单的全部事实在这一页读得完。 */
import { useEffect, useState, type ReactNode } from 'react'
import { api, useQuery, useStoredChoice } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Confirm, Drawer, Empty, Icon, Load, LoadError, Metric, Prose, Segmented, StageCell,
  clockTime, copyText, fullTime, useDomain, type Domain } from '../ui.tsx'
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
      if (document.querySelector('.dialog') || document.querySelector('.search-pop') || document.querySelector('.drawer')) return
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
    const query = new URLSearchParams()
    const thread = ticket.origin.thread
    if (thread) {
      const id = thread.startsWith(`${ticket.origin.source}:`) ? thread.slice(ticket.origin.source.length + 1) : thread
      const [room, ...rest] = id.split('#')
      if (room) query.set('room', room)
      if (rest.length) query.set('topic', rest.join('#'))
    }
    go('source', ticket.origin.source, query)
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
      <div className="grid cols-4">
        <Metric k={t('ex.metric.person')} tone={counts.person ? 'attention' : undefined} active={filter === 'person'} v={open.data ? counts.person : '—'}
          f={t('ex.metric.person.foot')} onClick={() => chooseFilter('person')} />
        <Metric k={t('ex.metric.queued')} active={filter === 'pending'} v={open.data ? counts.queued : '—'} f={t('ex.metric.queued.foot')} onClick={() => chooseFilter('pending')} />
        <Metric k={t('ex.metric.working')} active={filter === 'working'} v={open.data ? counts.working : '—'} f={t('ex.metric.working.foot')} onClick={() => chooseFilter('working')} />
        <Metric k={t('ex.metric.ended')} active={filter === 'ended'} v={ended.data?.total ?? '—'} f={t('ex.metric.ended.foot')} onClick={() => chooseFilter('ended')} />
      </div>

      <Card>
        <div className="card-head" style={{ borderBottom: 0 }}>
          <h2>{t('ex.control')}</h2>
          <span className="hint">{t('ex.control.hint')}</span>
          <span className="spacer" />
          <span className="row" style={{ gap: 10 }}>
            <Load active={state?.workers.active ?? 0} max={state?.workers.max ?? 1} />
            <Btn size="sm" variant={paused ? 'primary' : 'danger'} onClick={() => void togglePause()}>
              <Icon name={paused ? 'play' : 'pause'} size={13} />{paused ? t('ex.resume') : t('ex.pause')}
            </Btn>
          </span>
        </div>
      </Card>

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
              <span className="faint" style={{ fontSize: 10.5 }} title={t('ex.keyboard')}>J/K</span>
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
                  <th style={{ width: 116 }}>{t('ex.col.stage')}</th>
                  <th style={{ width: 74 }}>{t('ex.col.mandate')}</th>
                  <th style={{ width: 150 }}>{t('ex.col.rules')}</th>
                  <th style={{ width: 170 }}>{t('ex.col.thread')}</th>
                  <th className="right" style={{ width: 72 }}>{t('ex.col.updated')}</th>
                </tr>
              </thead>
              <tbody>
                {tickets.data.items.map((ticket: TicketRow) => (
                  <tr key={ticket.id} className={`clickable ${selected === ticket.id ? 'selected' : ''}`} tabIndex={0}
                    onClick={() => { setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` }}
                    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` } }}>
                    <td>
                      <div className="primary truncate" style={{ maxWidth: 420 }}>{ticket.title}</div>
                      <div className="secondary">
                        <span className="mono">{ticket.id.slice(0, 8)}</span>
                        {ticket.ended ? ` · ${domain.outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome}` : ''}
                        {ticket.report ? ` · ${domain.reportLabel[ticket.report.state] ?? ticket.report.state}` : ''}
                      </div>
                    </td>
                    <td data-label={t('ex.col.stage')}><StageCell ticket={ticket} /></td>
                    <td data-label={t('ex.col.mandate')}><span className="chip line">{domain.strengthLabel(ticket.strength)}</span></td>
                    <td data-label={t('ex.col.rules')} className="secondary truncate" style={{ maxWidth: 150 }}>{ticket.rules.join(t('list.separator')) || '—'}</td>
                    <td data-label={t('ex.col.thread')}>
                      {ticket.thread ? (
                        <button className="chip line" style={{ border: 0, cursor: 'pointer' }} onClick={event => { event.stopPropagation(); go('trigger', ticket.thread!) }}>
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
                  <th className="right" style={{ width: 76 }}>{t('ex.col.endedAt')}</th>
                </tr>
              </thead>
              <tbody>
                {ended.data.items.slice(0, 8).map(ticket => (
                  <tr key={ticket.id} className="clickable" tabIndex={0} onClick={() => { setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` }}
                    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); setSelected(ticket.id); window.location.hash = `#/execution/${encodeURIComponent(ticket.id)}` } }}>
                    <td>
                      <div className="primary truncate" style={{ maxWidth: 420 }}>{ticket.title}</div>
                      <div className="secondary mono">{ticket.id.slice(0, 8)}{ticket.ended?.reason ? ` · ${ticket.ended.reason}` : ''}</div>
                    </td>
                    <td data-label={t('ex.col.result')}><Chip tone={ticket.ended?.outcome === 'completed' || ticket.ended?.outcome === 'merged' ? 'teal' : ticket.ended?.outcome === 'stopped' ? 'orange' : 'line'}>
                      {domain.outcomeLabel[ticket.ended?.outcome ?? ''] ?? ticket.ended?.outcome}
                    </Chip></td>
                    <td data-label={t('ex.col.endedBy')} className="secondary">{ticket.ended?.by === 'human' ? t('ex.by.human') : t('ex.by.executor')}</td>
                    <td data-label={t('ex.col.lastReport')} className="secondary">{ticket.report ? (domain.reportLabel[ticket.report.state] ?? ticket.report.state) : '—'}</td>
                    <td data-label={t('ex.col.endedAt')} className="right faint nowrap">{ago(ticket.ended?.at, t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Drawer
        open={!!detail.data}
        title={detail.data?.title ?? t('ex.drawer.title')}
        sub={detail.data ? <span className="row" style={{ gap: 8 }}><StageCell ticket={detail.data} />
          <span className="mono">{detail.data.id.slice(0, 10)}</span>
          <span>·</span><span>{domain.viaLabel[detail.data.via] ?? detail.data.via}</span></span> : undefined}
        onClose={() => {
          // A confirmation is rendered outside the drawer. Its clicks must not be mistaken for a click on the backdrop.
          if (confirmStop || confirmAccept || confirmAcceptAll) return
          setSelected(undefined)
          window.location.hash = '#/execution'
        }}
        actions={detail.data ? (
          <>
            <Btn size="sm" variant="ghost" onClick={() => { const id = detail.data?.id; if (id) void copy(id) }}
              title={t('common.copy')} ariaLabel={t('ex.copy.id')}>
              <Icon name="copy" size={12} />{t('ex.copy.id')}
            </Btn>
            {detail.data.origin.source ? (
              <Btn size="sm" variant="ghost" onClick={openSource}>
                <Icon name="globe" size={12} />{t('ex.viewSource')}
              </Btn>
            ) : null}
            {detail.data.origin.thread ? (
              <Btn size="sm" variant="ghost" onClick={() => { const thread = detail.data?.origin.thread; if (thread) go('trigger', thread) }}>
                <Icon name="link" size={12} />{t('ex.viewThread')}
              </Btn>
            ) : null}
            {detail.data.canRetry ? (
              <Btn size="sm" variant="primary" disabled={acting}
                onClick={() => { const id = detail.data?.id; if (id) void act(t('ex.retried'), () => api.retry(id)) }}>
                <Icon name="retry" size={12} />{t('ex.retry')}
              </Btn>
            ) : null}
            {detail.data.follows?.some(follow => !follow.closed) ? (
              <Btn size="sm" variant="primary" disabled={acting} onClick={() => { const follow = detail.data?.follows?.find(f => !f.closed); if (follow) { setAcceptTarget(follow.thread); setConfirmAccept(true) } }}>
                <Icon name="check" size={12} />{t('ex.accept')}
              </Btn>
            ) : null}
            {detail.data.mayRequestStatus ? (
              <Btn size="sm" disabled={acting} onClick={() => { const id = detail.data?.id; if (id) void act(t('ex.statusAsked'), () => api.status(id)) }}>
                {t('ex.requestStatus')}
              </Btn>
            ) : null}
            {!detail.data.ended ? (
              <Btn size="sm" variant="danger" disabled={acting} onClick={() => { const id = detail.data?.id; if (id) { setStopTarget(id); setConfirmStop(true) } }}>
                <Icon name="stop" size={12} />{t('ex.stop')}
              </Btn>
            ) : null}
          </>
        ) : undefined}
      >
        {detail.data ? <TicketDetailView ticket={detail.data} notify={notify} go={go}
          onChanged={() => { detail.reload(); tickets.reload(); open.reload(); ended.reload() }} /> : null}
      </Drawer>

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

/** One fact in a Ticket's story: when it happened, what it was, and what it said. */
interface Step { at: string; kind?: string; who: ReactNode; text?: string; extras?: ReactNode }

/**
 * A Ticket's story, from its Trigger to its end, in the order it happened.
 *
 * Every fact is one the store already holds: the Trigger it came from, the Decision that accepted it, each Assignment's
 * start and end and report, every Input with how far it got, and why the Ticket ended. Nothing here is inferred.
 */
function storyOf(ticket: TicketDetail, t: (key: MessageKey, vars?: Vars) => string, domain: Domain): Step[] {
  const story: Step[] = [{
    at: ticket.origin.at, kind: 'trigger',
    who: <>{t('ex.story.trigger')} · <b style={{ color: 'var(--fg-2)' }}>{ticket.origin.actor}</b>@{ticket.origin.source}
      {ticket.origin.thread ? ` · ${ticket.origin.thread}` : ''}</>,
    text: ticket.origin.text,
  }]
  if (ticket.decision) {
    const decision = ticket.decision
    story.push({
      at: decision.at, kind: decision.kind,
      who: <>{t('ex.story.decision')} · {domain.decisionLabel[decision.kind] ?? decision.kind}
        {decision.rules.length ? t('ex.story.matched', { rules: decision.rules.join(t('list.separator')) }) : ''}</>,
      text: domain.reasonText(decision),
    })
  }
  for (const assignment of ticket.assignments.slice().reverse()) {
    story.push({ at: assignment.createdAt, kind: 'assignment', who: t('ex.story.assignment') })
    if (assignment.startedAt) story.push({ at: assignment.startedAt, kind: 'assignment', who: t('ex.story.started') })
    if (assignment.report) {
      story.push({
        at: assignment.report.at, kind: `report-${assignment.report.state}`,
        who: t('ex.story.report', { state: domain.reportLabel[assignment.report.state] ?? assignment.report.state }),
        text: assignment.report.summary,
      })
    }
    if (assignment.endedAt) {
      story.push({ at: assignment.endedAt, kind: 'assignment', who: t('ex.story.turnEnded', { reason: assignment.endedReason ? ` · ${assignment.endedReason}` : '' }) })
    }
  }
  for (const input of ticket.inputs) {
    story.push({
      at: input.at, kind: 'input',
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
      who: t('ex.story.end', { outcome: domain.outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome, by: ticket.ended.by === 'human' ? t('ex.by.human') : t('ex.by.executor') }),
      text: ticket.ended.reason,
    })
  }
  return story.sort((a, b) => a.at.localeCompare(b.at))
}

function TicketDetailView({ ticket, notify, onChanged, go }: {
  ticket: TicketDetail; notify: (text: string, error?: boolean) => void; onChanged: () => void
  go: (page: 'eval', param: string) => void
}) {
  const { t } = useLocale()
  const domain = useDomain()
  const [note, setNote] = useState('')
  const [answerText, setAnswerText] = useState('')
  const [resultText, setResultText] = useState<string>()
  const [logText, setLogText] = useState<string>()
  useEffect(() => { setNote(''); setAnswerText(''); setResultText(undefined); setLogText(undefined) }, [ticket.id])
  const [confirmClose, setConfirmClose] = useState<string>()
  const report = ticket.assignments.find(assignment => assignment.report)?.report
  const story = storyOf(ticket, t, domain)
  const actSlot = async (thread: string) => {
    try { await api.closeThread(thread, 'closed'); notify(t('ex.threadClosed')); onChanged() } catch (error) { notify(String(error), true) }
  }
  const copy = async (value: string) => {
    try { await copyText(value); notify(t('common.copied')) } catch { notify(t('common.copyFailed'), true) }
  }

  return (
    <>
      {ticket.stage.stage === 'person' ? (
        <div className="tl-note warn">
          <b>{domain.stageLabel(ticket.stage)}</b>
          {' · '}
          {ticket.question ?? (ticket.report?.state === 'ready' ? ticket.report.summary : ticket.deliveryError ?? ticket.report?.summary ?? t('ex.waitingPerson'))}
        </div>
      ) : null}

      <div className="section-title"><h3>{t('ex.mandate.title')}</h3><span className="hint">{t('ex.mandate.hint')}</span></div>
      <div className="defs">
        <dt>{t('ex.mandate.via')}</dt><dd>{domain.viaLabel[ticket.mandate.basis.via] ?? ticket.mandate.basis.via}
          {ticket.mandate.basis.addressed ? ` · ${ticket.mandate.basis.addressed}` : ''}
          {ticket.mandate.basis.cell ? t('ex.mandate.cell', { cell: ticket.mandate.basis.cell }) : ''}
          {ticket.mandate.basis.row ? t('ex.mandate.row', { row: ticket.mandate.basis.row }) : ''}
        </dd>
        <dt>{t('ex.mandate.strength')}</dt><dd>{ticket.mandate.strength === 'explicit' ? t('ex.mandate.explicit') : t('ex.mandate.inferred')}</dd>
        <dt>{t('ex.mandate.scope')}</dt><dd><Prose>{ticket.mandate.scope}</Prose></dd>
        <dt>{t('ex.mandate.rules')}</dt><dd>{ticket.mandate.basis.rules?.length ? ticket.mandate.basis.rules.join(t('list.separator')) : '—'}</dd>
        <dt>{t('ex.mandate.policy')}</dt><dd className="mono">{ticket.mandate.policyVersion}</dd>
        <dt>{t('ex.mandate.actor')}</dt><dd>{ticket.mandate.actor.id} <span className="faint">@{ticket.mandate.actor.source}</span></dd>
        <dt>{t('ex.mandate.origin')}</dt><dd><Prose>{ticket.origin.text}</Prose></dd>
        {ticket.decision ? (
          <>
            <dt>{t('ex.mandate.decision')}</dt>
            <dd>
              <Chip tone={ticket.decision.kind === 'accept' ? 'teal' : 'line'}>{domain.decisionLabel[ticket.decision.kind]}</Chip>
              <span className="muted" style={{ marginLeft: 6 }}>{domain.reasonText(ticket.decision)}</span>
              <span style={{ marginLeft: 6 }}>
                <Btn size="sm" variant="ghost" onClick={() => go('eval', ticket.decision!.id)}>{t('common.viewDecision')}</Btn>
              </span>
            </dd>
          </>
        ) : null}
        {ticket.execution ? (
          <>
            <dt>{t('ex.mandate.dir')}</dt>
            <dd className="row" style={{ gap: 6 }}>
              <span className="mono" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{ticket.execution.directory}</span>
              <Btn size="sm" variant="ghost" onClick={() => void copy(ticket.execution!.directory)}
                title={t('ex.copy.dir')} ariaLabel={t('ex.copy.dir')}><Icon name="copy" size={12} /></Btn>
            </dd>
          </>
        ) : null}
      </div>

      {ticket.follows?.length ? (
        <>
          <div className="section-title"><h3>{t('ex.follows.title')}</h3><span className="hint">{t('ex.follows.hint')}</span></div>
          <div className="stack tight">
            {ticket.follows?.map(follow => (
              <div className="row spread rule" key={follow.thread} style={{ gap: 8 }}>
                <span className="mono" style={{ fontSize: 11.5 }}>{follow.thread}</span>
                <span className="row" style={{ gap: 6 }}>
                  {follow.own ? <Chip tone="line">{t('ex.follows.own')}</Chip> : null}
                  {follow.closed
                    ? <Chip tone="teal">{follow.closed.outcome === 'merged' ? t('ex.follows.merged') : t('ex.follows.closed')}</Chip>
                    : <>
                      <Chip tone="amber">{t('ex.follows.awaiting')}</Chip>
                      <Btn size="sm" onClick={() => setConfirmClose(follow.thread)}>{t('ex.follows.close')}</Btn>
                    </>}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : null}

      <div className="section-title"><h3>{t('ex.story.title')}</h3><span className="hint">{t('ex.story.hint')}</span></div>
      <div className="timeline">
        {story.length ? story.map((step, index) => (
          <div key={`${step.at}-${index}`} className={`tl-row ${step.kind ? `kind-${step.kind}` : ''}`}>
            <div className="tl-gutter">{clockTime(step.at)}</div>
            <div className="tl-line" />
            <div className="tl-body" style={{ paddingBottom: 10 }}>
              <div className="who">{step.who}</div>
              {step.text ? <div className="text">{step.text}</div> : null}
              {step.extras}
            </div>
          </div>
        )) : <Empty title={t('ex.story.empty')} />}
      </div>

      <div className="section-title"><h3>{t('ex.assign.title')}</h3><span className="hint">{t('ex.assign.hint')}</span></div>
      <div className="stack tight">
        {ticket.assignments.map(assignment => (
          <div key={assignment.id} className="rule" style={{ gap: 6 }}>
            <div className="head">
              <Chip tone={assignment.live ? 'teal' : 'line'}>{assignment.state === 'running' ? t('ex.assign.running') : assignment.state === 'pending' ? t('ex.assign.pending') : t('ex.assign.ended')}</Chip>
              <span className="mono faint" style={{ fontSize: 10.5 }}>{assignment.id.slice(0, 10)}</span>
              <span className="spacer" />
              {assignment.report ? <Chip tone={assignment.report.state === 'ready' ? 'teal' : assignment.report.state === 'failed' || assignment.report.state === 'blocked' ? 'orange' : 'line'}>
                {domain.reportLabel[assignment.report.state] ?? assignment.report.state}
              </Chip> : null}
            </div>
            {assignment.report ? <Prose>{assignment.report.summary}</Prose> : <span className="faint" style={{ fontSize: 11.5 }}>{t('ex.assign.noReport')}</span>}
            <div className="faint" style={{ fontSize: 10.5 }}>
              {t('ex.assign.created', { at: fullTime(assignment.createdAt) })}
              {assignment.startedAt ? t('ex.assign.started', { at: clockTime(assignment.startedAt) }) : ''}
              {assignment.endedAt ? t('ex.assign.endedAt', { at: clockTime(assignment.endedAt) }) + (assignment.endedReason ? t('ex.assign.reason', { reason: assignment.endedReason }) : '') : ''}
            </div>
          </div>
        ))}
        {!ticket.assignments.length ? <Empty title={t('ex.assign.empty')} /> : null}
      </div>

      {ticket.stage.stage === 'person' && ticket.stage.action === 'answer' ? (
        <>
          <div className="section-title"><h3>{t('ex.answer.title')}</h3><span className="hint">{t('ex.answer.hint')}</span></div>
          <div className="field">
            <textarea value={answerText} onChange={event => setAnswerText(event.target.value)}
              placeholder={t('ex.answer.placeholder')} />
            <div className="row">
              <Btn size="sm" variant="primary" disabled={!answerText.trim()} onClick={async () => {
                try {
                  await api.answer(ticket.id, answerText.trim())
                  setAnswerText('')
                  notify(t('ex.answer.sent'))
                  onChanged()
                } catch (error) { notify(String(error), true) }
              }}>{t('ex.answer.send')}</Btn>
            </div>
          </div>
        </>
      ) : null}

      {ticket.execution ? (
        <div>
          <div className="row wrap" style={{ gap: 6 }}>
            <Btn size="sm" variant="ghost" onClick={async () => {
              try { setResultText((await api.ticketResult(ticket.id)).text) }
              catch (error) { notify(String(error), true) }
            }}>{t('ex.result.view')}</Btn>
            {resultText ? (
              <Btn size="sm" variant="ghost" onClick={() => void copy(resultText)}>
                <Icon name="copy" size={12} />{t('ex.copy.result')}
              </Btn>
            ) : null}
            <Btn size="sm" variant="ghost" onClick={async () => {
              try { setLogText((await api.ticketLog(ticket.id)).text) }
              catch (error) { notify(String(error), true) }
            }}>{t('ex.log.view')}</Btn>
          </div>
          {resultText ? <><div className="row spread" style={{ marginTop: 8 }}><div className="artifact-name" style={{ marginTop: 0 }}>RESULT.md</div><a className="btn ghost sm" href={api.projectUrl(`/api/tickets/${encodeURIComponent(ticket.id)}/result?download=1`)} download>{t('ex.result.download')}</a></div><pre className="result-text">{resultText}</pre></> : null}
          {logText ? <><div className="row spread" style={{ marginTop: 8 }}><div className="artifact-name" style={{ marginTop: 0 }}>worker.log</div><a className="btn ghost sm" href={api.projectUrl(`/api/tickets/${encodeURIComponent(ticket.id)}/log?download=1`)} download>{t('ex.log.download')}</a></div><pre className="result-text">{logText}</pre></> : null}
        </div>
      ) : null}

      {ticket.stage.action !== 'answer' ? (
        <>
          <div className="section-title"><h3>{t('ex.note.title')}</h3><span className="hint">{t('ex.note.hint')}</span></div>
          <div className="field">
            <textarea value={note} onChange={event => setNote(event.target.value)} placeholder={t('ex.note.placeholder')} />
            <div className="row">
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
      <Confirm
        open={!!confirmClose}
        title={t('ex.follows.closeTitle')}
        body={t('ex.follows.closeBody')}
        confirmLabel={t('ex.follows.closeConfirm')}
        onCancel={() => setConfirmClose(undefined)}
        onConfirm={() => { const thread = confirmClose; setConfirmClose(undefined); if (thread) void actSlot(thread) }}
      />
    </>
  )
}

// inputLabel lives in ui.tsx with the rest of the domain glossary.

void Card
