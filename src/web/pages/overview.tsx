/** 总览：先回答「现在有没有事需要我」，再给健康与最近变化。 */
import { api, useQuery } from '../api.ts'
import type { PageId, PageProps } from '../page.ts'
import { ago, Bars, Btn, Card, CardHead, Dot, Empty, Icon, Load, LoadError, Metric, StageCell, clockTime, useDomain, ago as timeAgo } from '../ui.tsx'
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

export function OverviewPage({ go, reload, state, projects, activeProject, switchProject }: PageProps) {
  const { t } = useLocale()
  const domain = useDomain()
  const overview = useQuery(() => api.overview(), [], 3_000)
  const router = useQuery(() => api.router(), [], 5_000)
  const data = overview.data

  const need = data?.needsPerson.length ?? 0
  const flow = data?.flow ?? { received: 0, filtered: 0, fannedOut: 0, decisions: 0, accepted: 0, ignored: 0, stopped: 0, unavailable: 0 }

  return (
    <>
      {projects && projects.projects.length > 1 ? (
        <Card className="portfolio">
          <CardHead title={t('ov.portfolio')} hint={t('ov.portfolio.hint')} />
          <div className="card-body">
            <div className="portfolio-grid">
              {projects.projects.map(project => (
                <button key={project.id} type="button"
                  className={`portfolio-card ${project.id === activeProject ? 'current' : ''}`}
                  onClick={() => switchProject?.(project.id)}
                  disabled={project.id === activeProject}>
                  <span className="row spread">
                    <span className="title truncate">{project.name}</span>
                    {project.id === activeProject ? <span className="chip teal">{t('ov.portfolio.current')}</span> : null}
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
      <div className="grid cols-4">
        <Metric
          k={t('ov.needsPerson')} tone={need ? 'attention' : undefined} active={need > 0}
          v={need}
          f={need
            ? t('ov.needsPerson.footer', {
              answer: data?.byAction.answer ?? 0, review: data?.byAction.review ?? 0, blocked: (data?.byAction.blocked ?? 0) + (data?.byAction.failed ?? 0),
            })
            : t('ov.needsPerson.empty')}
          onClick={() => go('execution', 'person')}
        />
        <Metric
          k={t('ov.running')} v={data ? data.load.active : '—'}
          f={data
            ? t('ov.running.footer', {
              active: data.load.active, max: data.load.max, queued: data.load.queued, idle: data.load.idle,
            })
            : ''}
          onClick={() => go('execution')}
        />
        <Metric
          k={t('ov.flow')} v={flow.received}
          f={t('ov.flow.footer', { filtered: flow.filtered, fanned: flow.fannedOut, decisions: flow.decisions })}
          onClick={() => go('trigger')}
        />
        <Metric
          k={t('ov.problems')} tone={(data?.problems.length ?? 0) ? 'problem' : undefined}
          v={data?.problems.length ?? 0}
          f={data?.problems.length ? t('ov.problems.footer') : t('ov.problems.ok')}
          onClick={() => go('settings', 'health')}
        />
      </div>

      {data && data.flow.received === 0 && data.load.open === 0 ? (
        <Card className="quickstart">
          <div className="card-body row wrap" style={{ justifyContent: 'space-between' }}>
            <div className="stack tight">
              <div className="section-title"><h3>{t('ov.start.title')}</h3></div>
              <div className="muted" style={{ fontSize: 12.5, maxWidth: 760 }}>{t('ov.start.body')}</div>
            </div>
            <div className="row" style={{ gap: 8 }}>
              <Btn size="sm" variant="primary" onClick={() => go('source')}>{t('ov.start.sources')}</Btn>
              <Btn size="sm" onClick={() => go('settings', 'eval')}>{t('ov.start.settings')}</Btn>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="grid main-side">
        <div className="stack">
        <Card>
          <CardHead
            title={t('ov.needsYou')}
            hint={need ? t('ov.needsYou.hint') : undefined}
            right={<span className="faint" style={{ fontSize: 11 }}>{t('ov.needsYou.count', { count: need })}</span>}
          />
          <div className="card-body tight">
            {!data ? <div className="loading">{t('ov.loading')}</div> : null}
            {data && !need ? (
              <Empty title={t('ov.empty.needs')} hint={t('ov.empty.needs.hint')} />
            ) : null}
            {data ? (
              <div className="list">
                {data.needsPerson.map(ticket => (
                  <button key={ticket.id} className="list-row needs-row" onClick={() => go('execution', ticket.id)}>
                    <span style={{ paddingTop: 6 }}><StageCell ticket={ticket} /></span>
                    <span className="grow">
                      <span className="title">{ticket.title}</span>
                      <span className="sub">
                        {ticket.question
                          ?? (ticket.report?.state === 'ready'
                            ? t('ov.awaitingReview', { summary: ticket.report.summary.slice(0, 80) }) : null)
                          ?? ticket.deliveryError
                          ?? ticket.report?.summary
                          ?? t('ov.waiting')}
                      </span>
                    </span>
                    <span className="faint nowrap" style={{ fontSize: 11, paddingTop: 4 }}>{ago(ticket.updatedAt, t)}</span>
                    <Icon name="chevron" size={14} className="faint" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </Card>

        <Card>
          <CardHead title={t('ov.recentTickets')} right={<Btn size="sm" variant="ghost" onClick={() => go('execution')}>{t('ov.allTickets')}<Icon name="chevron" size={13} /></Btn>} />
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
                        <div className="primary truncate" style={{ maxWidth: 300 }}>{ticket.title}</div>
                        <div className="secondary mono">{ticket.id.slice(0, 10)} · {ticket.rules.join(t('list.separator')) || '—'}</div>
                      </td>
                      <td data-label={t('ov.column.stage')}><StageCell ticket={ticket} /></td>
                      <td data-label={t('ov.column.mandate')}><span className="chip line">{domain.strengthLabel(ticket.strength)}</span></td>
                      <td data-label={t('ov.column.updated')} className="right faint nowrap">{timeAgo(ticket.updatedAt, t)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
        </div>

        <div className="stack">
          <Card>
            <CardHead title={t('ov.last24')} hint={t('ov.last24.hint')} />
            <div className="card-body">
              <Bars rows={[
                { label: t('ov.bar.triggers'), value: flow.received },
                { label: t('ov.bar.filtered'), value: flow.filtered, tone: 'grey' },
                { label: t('ov.bar.fanned'), value: flow.fannedOut, tone: 'grey' },
                { label: t('ov.bar.judged'), value: flow.decisions },
                { label: t('ov.bar.accepted'), value: flow.accepted, tone: 'orange' },
                { label: t('ov.bar.ignored'), value: flow.ignored, tone: 'grey' },
                { label: t('ov.bar.unavailable'), value: flow.unavailable, tone: 'red' },
              ]} />
            </div>
          </Card>

          <Card>
            <CardHead title={t('st.group.router')} hint={t('st.group.router.hint')}
              right={<Btn size="sm" variant="ghost" onClick={() => go('settings', 'router')}>{t('rt.routes')}<Icon name="chevron" size={12} /></Btn>} />
            <div className="card-body">
              <div className="router-stats" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                {([
                  ['received', t('rt.received')], ['stored', t('rt.stored')], ['errors', t('rt.errors')],
                ] as const).map(([key, text]) => (
                  <div className={`router-stat ${key === 'errors' && (router.data?.counters.errors ?? 0) ? 'problem' : ''}`} key={key}>
                    <span className="k">{text}</span><b className="v num">{router.data?.counters[key] ?? 0}</b>
                  </div>
                ))}
              </div>
              <div className="faint" style={{ fontSize: 11, marginTop: 8 }}>
                {t('rt.last')}: {router.data?.counters.lastAt ? timeAgo(router.data.counters.lastAt, t) : '—'}
              </div>
            </div>
          </Card>

          <Card>
            <CardHead title={t('ov.recentActions')} hint={t('ov.recentActions.hint')} right={
              <span className="faint num" style={{ fontSize: 11 }}>
                {Math.min(7, state?.events.length ?? 0)} / {state?.events.length ?? 0}
              </span>
            } />
            <div className="card-body tight">
              {!state?.events.length ? <Empty title={t('ov.empty.events')} hint={t('ov.empty.events.hint')} /> : (
                <div className="list">
                  {state.events.slice(0, 7).map((event, index) => {
                    const target = eventTarget(event.data)
                    return (
                      <div key={`${event.at}-${index}`} className={`list-row ${target ? '' : 'static'}`} style={{ padding: '7px 14px' }}
                        {...target ? {
                          role: 'button', tabIndex: 0,
                          onClick: () => go(target.page, target.param),
                          onKeyDown: (eventKey: React.KeyboardEvent) => {
                            if (eventKey.key === 'Enter' || eventKey.key === ' ') { eventKey.preventDefault(); go(target.page, target.param) }
                          },
                        } : {}}>
                        <span className="faint mono nowrap" style={{ fontSize: 10.5, paddingTop: 2 }}>{clockTime(event.at)}</span>
                        <span className="grow">
                          <span className="title" style={{ fontSize: 12 }}>{domain.eventLabel[event.type] ?? event.type}</span>
                          <span className="sub mono" style={{ fontSize: 10.5, WebkitLineClamp: 1 }}>{eventDetail(event.data)}</span>
                        </span>
                        {target ? <Icon name="chevron" size={13} className="faint" /> : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="card-foot">
              <div className="row spread">
                <span className="row" style={{ gap: 8 }}>
                  <Load active={data?.load.active ?? 0} max={data?.load.max ?? 1} />
                  <span className="faint" style={{ fontSize: 11 }}>{t('ov.workerSlots')}</span>
                </span>
                <span className="faint" style={{ fontSize: 11 }}>
                  {t('ov.openIdle', { open: data?.load.open ?? 0, idle: data?.load.idle ?? 0 })}
                </span>
              </div>
              {data?.failing.length ? (
                <div className="stack tight" style={{ marginTop: 8 }}>
                  <div className="section-title"><h3>{t('ov.retrying')}</h3></div>
                  {data.failing.map(receipt => (
                    <div key={receipt.id} className="row spread" style={{ fontSize: 11.5 }}>
                      <span className="truncate muted">{receipt.thread} · {receipt.text.slice(0, 30)}</span>
                      <span className="chip red">{t('ov.failed', { count: receipt.failures })}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </Card>

        </div>
      </div>

      {data?.problems.length ? (
        <Card>
          <CardHead title={t('ov.problems')} hint={t('ov.problems.hint')}
            right={<Btn size="sm" variant="ghost" onClick={() => go('settings', 'health')}>{t('st.group.health')}<Icon name="chevron" size={12} /></Btn>} />
          <div className="card-body tight">
            <div className="list">
              {data.problems.map(problem => (
                <div key={problem.id} className="list-row static">
                  <span style={{ paddingTop: 5 }}><Dot tone="error" /></span>
                  <span className="grow">
                    <span className="title mono">{problem.id}</span>
                    <span className="sub">{problem.message}</span>
                  </span>
                  <span className="faint nowrap" style={{ fontSize: 11 }}>{problem.owner}</span>
                </div>
              ))}
            </div>
          </div>
        </Card>
      ) : null}

      <div className="row spread faint" style={{ fontSize: 11 }}>
        <span>{t('ov.refreshNote')}</span>
        <Btn size="sm" variant="ghost" onClick={() => { overview.reload(); reload() }}>{t('ov.refresh')}</Btn>
      </div>
      {overview.error ? <LoadError message={overview.error} onRetry={overview.reload} /> : null}
    </>
  )
}
