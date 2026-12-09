/** 总览：先回答「现在有没有事需要我」，再给健康与最近变化。 */
import { useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageId, PageProps } from '../page.ts'
import { ago, Bars, Btn, Card, CardHead, Confirm, Dot, Empty, Icon, Intro, Load, LoadError, Metric, StageCell, StatusBadge, clockTime, useDomain } from '../ui.tsx'
import { useLocale } from '../locale.tsx'

const eventTarget = (data: unknown): { page: PageId; param: string } | undefined => {
  if (!data || typeof data !== 'object') return undefined
  const record = data as Record<string, unknown>
  if (typeof record.ticketId === 'string') return { page: 'execution', param: record.ticketId }
  if (typeof record.threadKey === 'string') return { page: 'trigger', param: record.threadKey }
  if (Array.isArray(record.threads) && typeof record.threads[0] === 'string') return { page: 'trigger', param: record.threads[0] }
  return undefined
}

const eventDetail = (data: unknown): string => {
  if (!data || typeof data !== 'object') return ''
  const record = data as Record<string, unknown>
  const pick = ['ticketId', 'triggerId', 'threadKey', 'decisionId', 'evalId', 'from']
    .map(key => record[key]).find(value => typeof value === 'string') as string | undefined
  const kind = record.kind ?? record.outcome ?? record.reason
  return [pick ? String(pick).slice(0, 10) : '', kind ? String(kind) : ''].filter(Boolean).join(' · ')
}

/** The date line above the greeting: weekday, day, and the minute the page was opened. */
function nowLine(lang: string): string {
  const now = new Date()
  const locale = lang === 'zh' ? 'zh-CN' : 'en-GB'
  const day = new Intl.DateTimeFormat(locale, { weekday: 'long' }).format(now)
  const date = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' }).format(now)
  const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hour12: false }).format(now)
  return `${day} · ${date} · ${time}`
}

export function OverviewPage({ go, reload, state, projects, activeProject, switchProject, notify }: PageProps) {
  const { t, lang } = useLocale()
  const domain = useDomain()
  const overview = useQuery(() => api.overview(), [], 3_000)
  const router = useQuery(() => api.router(), [], 5_000)
  const data = overview.data
  const dateLine = nowLine(lang)
  const [accepting, setAccepting] = useState<string>()
  // The confirmation names the thread it was opened for, so a poll that reloads the list cannot make it accept another.
  const [reviewThread, setReviewThread] = useState<string>()

  const need = data?.needsPerson.length ?? 0
  const flow = data?.flow ?? { received: 0, filtered: 0, fannedOut: 0, decisions: 0, accepted: 0, ignored: 0, stopped: 0, unavailable: 0 }
  const problems = data?.problems.length ?? 0
  const open = data?.load.open ?? 0
  const hour = new Date().getHours()
  const greeting = t(hour < 12 ? 'ov.intro.morning' : hour < 18 ? 'ov.intro.afternoon' : 'ov.intro.evening')

  const accept = async (thread: string): Promise<void> => {
    setAccepting(thread)
    setReviewThread(undefined)
    try {
      await api.closeThread(thread, 'merged')
      notify(t('ex.accepted'))
      overview.reload()
      reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : t('ex.failed'), true)
    } finally {
      setAccepting(undefined)
    }
  }

  return (
    <>
      {projects && projects.projects.length > 1 ? (
        <Card>
          <CardHead title={t('ov.portfolio')} hint={t('ov.portfolio.hint')} />
          <div className="card-body">
            <div className="portfolio-grid">
              {projects.projects.map(project => (
                <button key={project.id} type="button"
                  className={`portfolio-card ${project.id === activeProject ? 'current' : ''}`}
                  aria-current={project.id === activeProject}
                  onClick={() => switchProject?.(project.id)}
                  disabled={project.id === activeProject}>
                  <span className="row spread">
                    <span className="title truncate">{project.name}</span>
                    {project.id === activeProject ? <span className="tag-mini teal">{t('ov.portfolio.current')}</span> : null}
                  </span>
                  <span className="sub mono truncate" title={project.root}>{project.root}</span>
                  <span className="portfolio-stats">
                    <span><b className="num">{project.needsPerson}</b>{t('ov.portfolio.needs')}</span>
                    <span><b className="num">{project.running}</b>{t('ov.portfolio.running')}</span>
                    <span><b className="num">{project.open}</b>{t('ov.portfolio.open')}</span>
                    <span className={project.problems || project.error ? 'problem' : ''}>
                      <b className="num">{project.error ? '!' : project.problems}</b>{t('ov.portfolio.problems')}
                    </span>
                  </span>
                  {project.error ? <span className="sub err">{project.error}</span> : null}
                </button>
              ))}
            </div>
          </div>
        </Card>
      ) : null}

      <Intro
        eyebrow={dateLine}
        title={need
          ? <>{greeting}<span className="stat-num">{need}</span>{t(need === 1 ? 'ov.intro.waiting.one' : 'ov.intro.waiting')}</>
          : t('ov.intro.clear')}
        body={need
          ? Math.max(0, open - need) === 0
            ? t(problems ? 'ov.intro.bodyOnlyProblems' : 'ov.intro.bodyOnly', { problems })
            : t(problems ? 'ov.intro.body' : 'ov.intro.bodyOk', { rest: Math.max(0, open - need), problems })
          : open === 0 ? t('ov.intro.bodyNothing') : t('ov.intro.bodyQuiet', { open })}
        actions={
          <>
            {need
              ? <Btn variant="primary" onClick={() => go('execution', 'person')}>{t('ov.action.process')}<span className="count">{need}</span></Btn>
              : <Btn variant="primary" onClick={() => go('source')}>{t('ov.start.sources')}</Btn>}
            <Btn variant="quiet" onClick={() => go('execution')}>{t('ov.action.all')} <span aria-hidden="true">→</span></Btn>
          </>
        }
      />

      {data && data.flow.received === 0 && data.load.open === 0 ? (
        <Card className="quickstart">
          <div className="card-body row wrap" style={{ justifyContent: 'space-between', gap: 16 }}>
            <div className="stack tight" style={{ maxWidth: 760 }}>
              <div className="section-label">{t('ov.start.title')}</div>
              <div className="muted" style={{ fontSize: 12.5 }}>{t('ov.start.body')}</div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <Btn size="sm" variant="primary" onClick={() => go('source')}>{t('ov.start.sources')}</Btn>
              <Btn size="sm" onClick={() => go('settings', 'eval')}>{t('ov.start.settings')}</Btn>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="overview-grid">
        <div className="primary-col">
          <article className={`attn-card ${need ? '' : 'quiet'}`}>
            <div className="attn-head">
              <span className="pulse-dot" aria-hidden="true" />
              <h3>{t('ov.needsYou')}</h3>
              <span className="attn-count">{need}</span>
              {need ? <span className="note">{t('ov.needsYou.note')}</span> : null}
            </div>
            {!data ? <div className="loading">{t('ov.loading')}</div> : null}
            {data && !need ? (
              <div className="attn-item">
                <div className="attn-main">
                  <h4>{t('ov.empty.needs')}</h4>
                </div>
                <div className="item-actions">
                  <Btn size="sm" onClick={() => go('execution')}>{t('ov.action.all')}</Btn>
                </div>
              </div>
            ) : null}
            {data?.needsPerson.map(ticket => {
              const reviewThread = ticket.stage.action === 'review' ? ticket.openFollows?.[0] : undefined
              return (
                <article className="attn-item" key={ticket.id}>
                  <div className="attn-main">
                    <div className="item-top">
                      <StageCell ticket={ticket} />
                      <span className="item-id">{ticket.id.slice(0, 10)}</span>
                      <span className="item-time">{ago(ticket.updatedAt, t)}</span>
                    </div>
                    <h4>{ticket.title}</h4>
                    <p>
                      {ticket.question
                        ?? (ticket.report?.state === 'ready' ? t('ov.awaitingReview', { summary: ticket.report.summary.slice(0, 120) }) : null)
                        ?? ticket.deliveryError
                        ?? ticket.report?.summary
                        ?? t('ov.waiting')}
                    </p>
                    <div className="item-meta">
                      {ticket.thread ? <span>{ticket.thread}</span> : ticket.source ? <span>{ticket.source}</span> : null}
                      <span>{domain.strengthLabel(ticket.strength)}</span>
                      {ticket.rules.length ? <span>{t('ov.item.rules', { rules: ticket.rules.join(t('list.separator')) })}</span> : null}
                    </div>
                  </div>
                  <div className="item-actions">
                    {reviewThread ? (
                      <Btn size="sm" variant="primary" disabled={accepting === reviewThread} onClick={() => setReviewThread(reviewThread)}>
                        {t('ex.accept')}
                      </Btn>
                    ) : null}
                    {ticket.stage.action === 'answer' ? (
                      <Btn size="sm" variant="primary" onClick={() => go('execution', ticket.id)}>{t('ov.action.answer')}</Btn>
                    ) : null}
                    <Btn size="sm" onClick={() => go('execution', ticket.id)}>{t('ov.action.case')}</Btn>
                  </div>
                </article>
              )
            })}
          </article>

          <Card>
            <CardHead title={t('ov.recentTickets')} hint={t('ov.recentTickets.hint')} right={
              <button type="button" className="text-link" onClick={() => go('execution')}>{t('ov.allTickets')} →</button>
            } />
            <div className="card-body tight scroll-x">
              {!data?.recentTickets.length ? <Empty title={t('ov.empty.tickets')} hint={t('ov.empty.tickets.hint')} /> : (
                <table className="rows responsive">
                  <thead>
                    <tr><th>{t('ov.column.ticket')}</th><th>{t('ov.column.stage')}</th><th>{t('ov.column.mandate')}</th><th className="right">{t('ov.column.updated')}</th></tr>
                  </thead>
                  <tbody>
                    {data.recentTickets.map(ticket => (
                      <tr key={ticket.id} className="clickable" tabIndex={0} onClick={() => go('execution', ticket.id)}
                        onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); go('execution', ticket.id) } }}>
                        <td>
                          <div className="row-title truncate" style={{ maxWidth: 360 }}>{ticket.title}</div>
                          <div className="row-sub">{ticket.id.slice(0, 10)} · {ticket.rules.join(t('list.separator')) || '—'}</div>
                        </td>
                        <td data-label={t('ov.column.stage')}><StageCell ticket={ticket} /></td>
                        <td data-label={t('ov.column.mandate')}><span className="muted">{domain.strengthLabel(ticket.strength)}</span></td>
                        <td data-label={t('ov.column.updated')} className="right faint nowrap">{ago(ticket.updatedAt, t)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </Card>
        </div>

        <aside className="pulse-col">
          <div className="pulse-card">
            <h3>{t('ov.load.title')}</h3>
            <div className="load-figure">
              <b>{data?.load.active ?? 0}</b>
              <span>{t('ov.load.of', { max: data?.load.max ?? 0 })}</span>
            </div>
            <Load active={data?.load.active ?? 0} max={data?.load.max ?? 1} />
            <p className="faint" style={{ fontSize: 11, margin: '12px 0 0' }}>
              {t('ov.load.foot', { queued: data?.load.queued ?? 0, idle: data?.load.idle ?? 0 })}
            </p>
          </div>

          <div className="pulse-card">
            <h3>{t('ov.last24')}</h3>
            <Bars rows={[
              { label: t('ov.bar.triggers'), value: flow.received },
              { label: t('ov.bar.filtered'), value: flow.filtered, tone: 'grey' },
              { label: t('ov.bar.fanned'), value: flow.fannedOut, tone: 'grey' },
              { label: t('ov.bar.judged'), value: flow.decisions },
              { label: t('ov.bar.accepted'), value: flow.accepted, tone: 'signal' },
              { label: t('ov.bar.ignored'), value: flow.ignored, tone: 'grey' },
              { label: t('ov.bar.unavailable'), value: flow.unavailable, tone: 'red' },
            ]} />
            <p className="faint" style={{ fontSize: 10.5, margin: '12px 0 0' }}>{t('ov.last24.hint')}</p>
          </div>

          <div className="pulse-card">
            <h3>{t('ov.recentActions')}</h3>
            {!state?.events.length ? <Empty title={t('ov.empty.events')} hint={t('ov.empty.events.hint')} /> : (
              <div className="activity">
                {state.events.slice(0, 7).map((event, index) => {
                  const target = eventTarget(event.data)
                  const tone = event.type === 'decision.recorded' || event.type === 'assignment.started' || event.type === 'ticket.created'
                    ? 'teal' : event.type === 'ticket.ended' ? 'signal' : ''
                  const body = (
                    <>
                      <span className={`act-dot ${tone}`} aria-hidden="true" />
                      <div className="act-body">
                        <b>{domain.eventLabel[event.type] ?? event.type}</b>
                        <span>{eventDetail(event.data)}</span>
                      </div>
                      <span className="act-time">{clockTime(event.at)}</span>
                    </>
                  )
                  return target ? (
                    <button key={`${event.at}-${index}`} type="button" className="act-row"
                      onClick={() => go(target.page, target.param)} style={{ border: 0, background: 'transparent', textAlign: 'left', width: '100%' }}>
                      {body}
                    </button>
                  ) : <div key={`${event.at}-${index}`} className="act-row">{body}</div>
                })}
              </div>
            )}
          </div>

          <div className="pulse-card">
            <h3>{t('rt.traffic')}</h3>
            <div className="router-stats">
              {([
                ['received', t('rt.received')], ['stored', t('rt.stored')], ['errors', t('rt.errors')],
              ] as const).map(([key, text]) => (
                <div className={`router-stat ${key === 'errors' && (router.data?.counters.errors ?? 0) ? 'problem' : ''}`} key={key}>
                  <span className="k">{text}</span><b className="v">{router.data?.counters[key] ?? 0}</b>
                </div>
              ))}
            </div>
            <p className="faint" style={{ fontSize: 10.5, margin: '12px 0 0' }}>
              {t('rt.last')}: {router.data?.counters.lastAt ? ago(router.data.counters.lastAt, t) : '—'}
            </p>
          </div>

          {data?.failing.length ? (
            <div className="pulse-card">
              <h3>{t('ov.retrying')}</h3>
              <div className="stack tight">
                {data.failing.map(receipt => (
                  <div key={receipt.id} className="row spread" style={{ fontSize: 11.5, gap: 8 }}>
                    <span className="truncate muted">{receipt.thread} · {receipt.text.slice(0, 30)}</span>
                    <StatusBadge tone="red">{t('ov.failed', { count: receipt.failures })}</StatusBadge>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </aside>
      </div>

      {data?.problems.length ? (
        <Card>
          <CardHead title={t('ov.problems')} hint={t('ov.problems.hint')}
            right={<Btn size="sm" variant="ghost" onClick={() => go('settings', 'health')}>{t('st.group.health')}<Icon name="chevron" size={12} /></Btn>} />
          <div className="card-body tight">
            {data.problems.map(problem => (
              <div key={problem.id} className="row" style={{ padding: '11px 18px', borderBottom: '1px solid var(--line-soft)', gap: 10 }}>
                <Dot tone="error" />
                <span className="grow" style={{ flex: 1, minWidth: 0 }}>
                  <span className="mono" style={{ display: 'block', fontSize: 12 }}>{problem.id}</span>
                  <span className="muted" style={{ fontSize: 11.5 }}>{problem.message}</span>
                </span>
                <span className="faint nowrap" style={{ fontSize: 11 }}>{problem.owner}</span>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      <div className="row spread faint" style={{ fontSize: 11 }}>
        <span>{t('ov.refreshNote')}</span>
        <Btn size="sm" variant="ghost" onClick={() => { overview.reload(); reload() }}>{t('ov.refresh')}</Btn>
      </div>
      {overview.error ? <LoadError message={overview.error} onRetry={overview.reload} /> : null}
      <Confirm
        open={!!reviewThread}
        title={t('ex.accept.title')}
        body={t('ex.accept.body')}
        confirmLabel={t('ex.accept.confirm')}
        onCancel={() => setReviewThread(undefined)}
        onConfirm={() => { const thread = reviewThread; if (thread) void accept(thread) }}
      />
    </>
  )
}
