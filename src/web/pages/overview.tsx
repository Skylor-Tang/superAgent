/** 总览：先回答「现在有没有事需要我」，再给健康与最近变化。 */
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Bars, Btn, Card, CardHead, Dot, Empty, Icon, Load, Metric, StageCell, clockTime, eventLabel, strengthLabel, ago as timeAgo } from '../ui.tsx'
import { useLocale } from '../locale.tsx'

const eventDetail = (data: unknown): string => {
  if (!data || typeof data !== 'object') return ''
  const record = data as Record<string, unknown>
  const pick = ['ticketId', 'triggerId', 'threadKey', 'decisionId', 'evalId', 'from']
    .map(key => record[key]).find(value => typeof value === 'string') as string | undefined
  const kind = record.kind ?? record.outcome ?? record.reason
  return [pick ? String(pick).slice(0, 10) : '', kind ? String(kind) : ''].filter(Boolean).join(' · ')
}

export function OverviewPage({ go, reload, state }: PageProps) {
  const { t } = useLocale()
  const overview = useQuery(() => api.overview(), [], 3_000)
  const data = overview.data

  const need = data?.needsPerson.length ?? 0
  const flow = data?.flow ?? { received: 0, filtered: 0, fannedOut: 0, decisions: 0, accepted: 0, ignored: 0, stopped: 0, unavailable: 0 }

  return (
    <>
      <div className="grid cols-4">
        <Metric
          k={t('ov.needsPerson')} tone={need ? 'attention' : undefined} active={need > 0}
          v={need}
          f={need
            ? t('ov.needsPerson.footer', {
              answer: data!.byAction.answer, review: data!.byAction.review, blocked: data!.byAction.blocked + data!.byAction.failed,
            })
            : t('ov.needsPerson.empty')}
          onClick={() => go('execution', 'person')}
        />
        <Metric
          k={t('ov.running')} v={data ? `${data.load.working + data.load.idle}` : '—'}
          f={data
            ? t('ov.running.footer', {
              active: data.load.active, max: data.load.max, queued: data.load.working, idle: data.load.idle,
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
          onClick={() => go('settings')}
        />
      </div>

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
                  <button key={ticket.id} className="list-row" onClick={() => go('execution', ticket.id)}>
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
              <table className="rows">
                <thead>
                  <tr><th>{t('ov.column.ticket')}</th><th>{t('ov.column.stage')}</th><th>{t('ov.column.mandate')}</th><th className="right">{t('ov.column.updated')}</th></tr>
                </thead>
                <tbody>
                  {data.recentTickets.map(ticket => (
                    <tr key={ticket.id} className="clickable" onClick={() => go('execution', ticket.id)}>
                      <td>
                        <div className="primary truncate" style={{ maxWidth: 300 }}>{ticket.title}</div>
                        <div className="secondary mono">{ticket.id.slice(0, 10)} · {ticket.rules.join(t('list.separator')) || '—'}</div>
                      </td>
                      <td><StageCell ticket={ticket} /></td>
                      <td><span className="chip line">{strengthLabel(ticket.strength)}</span></td>
                      <td className="right faint nowrap">{timeAgo(ticket.updatedAt, t)}</td>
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
            <CardHead title={t('ov.recentActions')} hint={t('ov.recentActions.hint')} right={
              <span className="faint num" style={{ fontSize: 11 }}>
                {Math.min(7, state?.events.length ?? 0)} / {state?.events.length ?? 0}
              </span>
            } />
            <div className="card-body tight">
              {!state?.events.length ? <Empty title={t('ov.empty.events')} hint={t('ov.empty.events.hint')} /> : (
                <div className="list">
                  {state.events.slice(0, 7).map((event, index) => (
                    <div key={`${event.at}-${index}`} className="list-row static" style={{ padding: '7px 14px' }}>
                      <span className="faint mono nowrap" style={{ fontSize: 10.5, paddingTop: 2 }}>{clockTime(event.at)}</span>
                      <span className="grow">
                        <span className="title" style={{ fontSize: 12 }}>{eventLabel[event.type] ?? event.type}</span>
                        <span className="sub mono" style={{ fontSize: 10.5, WebkitLineClamp: 1 }}>{eventDetail(event.data)}</span>
                      </span>
                    </div>
                  ))}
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
          <CardHead title={t('ov.problems')} hint={t('ov.problems.hint')} />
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
      {overview.error ? <div className="empty">{overview.error}</div> : null}
    </>
  )
}
