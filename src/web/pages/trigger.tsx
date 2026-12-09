/** 触发：线程里的事件、去向与订阅。这是「这条消息最后去哪了」的地方。 */
import { Fragment, useEffect, useRef, useState } from 'react'
import { api, useQuery, useStoredChoice } from '../api.ts'
import type { PageProps } from '../page.ts'
import { Btn, Card, CardHead, Confirm, Empty, Icon, Intro, LoadError, Metric, Segmented, StatusBadge, clockTime, copyText, fullTime, useDomain } from '../ui.tsx'
import { useLocale } from '../locale.tsx'
import type { DecisionRow, TriggerRow } from '../types.ts'

const FILTERS = ['new', 'subscribed', 'evaluating', 'all'] as const
type Filter = (typeof FILTERS)[number]

const kindTone = (kind: string): 'teal' | 'signal' | 'amber' | 'red' | 'neutral' =>
  kind === 'accept' ? 'teal' : kind === 'stop' ? 'signal' : kind === 'unavailable' ? 'red' : 'neutral'

export function TriggerPage({ param, go, notify, query }: PageProps) {
  const { t } = useLocale()
  const domain = useDomain()
  const queryFilter = FILTERS.find(value => value === query?.get('filter'))
  const [filter, setFilter] = useStoredChoice<Filter>('superagent.trigger.filter', 'new', FILTERS, queryFilter)
  const [limit, setLimit] = useState(100)
  const threads = useQuery(() => api.threads(filter, limit), [filter, limit], 4_000)
  const overview = useQuery(() => api.overview(), [], 5_000)
  useEffect(() => { setLimit(100) }, [filter])
  const [selected, setSelected] = useState<string | undefined>(param)
  const [confirmUnsubscribe, setConfirmUnsubscribe] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [archive, setArchive] = useState<TriggerRow[]>([])
  const [hasMore, setHasMore] = useState<boolean | undefined>()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const selectedRef = useRef(selected)
  selectedRef.current = selected

  useEffect(() => {
    setSelected(param)
    setExpanded(new Set())
    if (param && window.matchMedia('(max-width: 1080px)').matches) {
      window.setTimeout(() => document.getElementById('thread-detail')?.scrollIntoView({ block: 'start' }), 0)
    }
  }, [param])
  useEffect(() => {
    if (!selected && threads.data?.items[0]) setSelected(threads.data.items[0].key)
  }, [threads.data, selected])

  const copy = async (value: string) => {
    try { await copyText(value); notify(t('common.copied')) } catch { notify(t('common.copyFailed'), true) }
  }

  const chooseFilter = (value: Filter) => {
    setFilter(value)
    const next = new URLSearchParams(query ?? undefined)
    next.set('filter', value)
    go('trigger', selected, next)
  }

  const detail = useQuery(
    () => selected ? api.thread(selected) : Promise.resolve(undefined), [selected], 3_000)
  const merge = (current: TriggerRow[], incoming: TriggerRow[]): TriggerRow[] => {
    const byId = new Map(current.map(trigger => [trigger.id, trigger]))
    let changed = false
    for (const trigger of incoming) {
      if (!byId.has(trigger.id)) changed = true
      byId.set(trigger.id, trigger)
    }
    if (!changed) return current
    return [...byId.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  }
  const triggers = archive.length ? archive : detail.data?.triggers ?? []
  const canLoadOlder = hasMore ?? detail.data?.hasMore ?? false
  useEffect(() => { setArchive([]); setHasMore(undefined) }, [selected])
  useEffect(() => {
    const data = detail.data
    if (!data || data.key !== selected) return
    setArchive(current => merge(current, data.triggers))
  }, [detail.data, selected])
  const loadOlder = async (): Promise<void> => {
    const oldest = triggers.at(-1)
    if (!selected || !oldest || loadingOlder) return
    setLoadingOlder(true)
    const key = selected
    try {
      const page = await api.thread(key, `${oldest.at}|${oldest.id}`)
      if (selectedRef.current !== key) return
      setArchive(current => merge(current, page.triggers))
      setHasMore(page.hasMore)
    } catch (error) { notify(String(error), true) }
    finally { setLoadingOlder(false) }
  }

  const toggle = (id: string) => setExpanded(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const flow = overview.data?.flow ?? { received: 0, filtered: 0, fannedOut: 0, decisions: 0, accepted: 0, ignored: 0, stopped: 0, unavailable: 0 }
  /** The event's destination: the reason a message did or did not start work. */
  const routeOf = (trigger: TriggerRow, decision: DecisionRow | undefined) => {
    if (trigger.filtered) {
      return <div className="route-flow"><span>{t('tg.route.gate')}</span><span className="route-arrow">→</span><StatusBadge tone="neutral">{t('tg.route.ignored')}</StatusBadge></div>
    }
    if (trigger.fanout.length) {
      return trigger.owned
        ? <span className="fanout-chip">{t('tg.route.fanout', { id: trigger.fanout[0]!.slice(0, 8) })}</span>
        : <StatusBadge tone="amber">{t('tg.route.fanoutMulti', { count: trigger.fanout.length })}</StatusBadge>
    }
    if (decision) {
      return <div className="route-flow"><span>{t('tg.route.judge')}</span><span className="route-arrow">→</span>
        <StatusBadge tone={kindTone(decision.kind)}>{domain.decisionLabel[decision.kind]}</StatusBadge></div>
    }
    if (trigger.evalId) return <StatusBadge tone="amber" icon="clock">{t('tg.route.judging')}</StatusBadge>
    return <StatusBadge tone="neutral">{t('tg.route.queued')}</StatusBadge>
  }

  return (
    <>
      <Intro
        eyebrow={t('tg.intro.eyebrow')}
        title={t('tg.intro.title')}
        body={t('tg.intro.body')}
      />

      <div className="metrics">
        <Metric k={t('ov.bar.triggers')} v={flow.received} f={t('ov.last24')} onClick={() => go('trigger')} />
        <Metric k={t('ov.bar.filtered')} v={flow.filtered} f={t('tg.metric.filtered')} />
        <Metric k={t('tg.metric.fanout')} v={flow.fannedOut} f={t('tg.metric.fanoutFoot')} />
        <Metric k={t('ov.bar.judged')} v={flow.decisions} f={t('tg.metric.judgedFoot')} />
      </div>

      <div className="conv-layout">
        <Card>
          <CardHead title={t('tg.threads')} hint={t('tg.threads.hint')} right={<span className="faint num" style={{ fontSize: 11 }}>{threads.data?.total ?? 0}</span>} />
          <div className="card-body" style={{ paddingBottom: 10 }}>
            <Segmented
              value={filter}
              options={[
                { value: 'new', label: t('tg.filter.new'), n: threads.data?.items.length },
                { value: 'subscribed', label: t('tg.filter.subscribed') },
                { value: 'evaluating', label: t('tg.filter.evaluating') },
                { value: 'all', label: t('tg.filter.all') },
              ]}
              onChange={chooseFilter}
            />
          </div>
          <div className="card-body tight" style={{ maxHeight: '62vh', overflow: 'auto' }}>
            {threads.error ? <LoadError message={threads.error} onRetry={threads.reload} /> : !threads.data?.items.length ? <Empty title={t('tg.empty.threads')} hint={t('tg.empty.threads.hint')}
              action={<Btn size="sm" onClick={() => go('source')}>{t('ov.start.sources')}</Btn>} /> : null}
            <div className="conv-rooms">
              {threads.data?.items.map(thread => (
                <button key={thread.key} type="button" className="conv-room"
                  aria-current={selected === thread.key ? 'true' : undefined}
                  onClick={() => {
                    setSelected(thread.key)
                    window.location.hash = `#/trigger/${encodeURIComponent(thread.key)}?filter=${filter}`
                    if (window.matchMedia('(max-width: 1080px)').matches) window.setTimeout(() => document.getElementById('thread-detail')?.scrollIntoView({ block: 'start' }), 0)
                  }}>
                  <span className={`r-mark ${thread.evaluating ? 'hot' : ''}`} aria-hidden="true" />
                  <span className="r-text">
                    <span className="r-name">{thread.label}</span>
                    <span className="r-sub mono">{thread.key}</span>
                  </span>
                  {thread.subscriptions ? <span className="tag-mini teal">{thread.subscriptions}</span> : null}
                </button>
              ))}
            </div>
            {threads.data && threads.data.total > threads.data.items.length && limit < 1000 ? (
              <div className="card-foot row spread">
                <span>{t('list.showing', { shown: threads.data.items.length, total: threads.data.total })}</span>
                <Btn size="sm" variant="ghost" onClick={() => setLimit(value => Math.min(1000, value + 100))}>{t('list.loadMore')}</Btn>
              </div>
            ) : null}
          </div>
        </Card>

        <Card id="thread-detail">
          {detail.error ? <LoadError message={detail.error} onRetry={detail.reload} /> : !detail.data ? (
            <div className="loading">{t('tg.selectThread')}</div>
          ) : (
            <>
              <CardHead
                title={detail.data.label}
                hint={
                  <span className="row" style={{ gap: 6 }}>
                    <span className="mono">{detail.data.key}</span>
                    <Btn size="sm" variant="ghost" onClick={() => { const key = detail.data?.key; if (key) void copy(key) }}
                      title={t('common.copy')} ariaLabel={t('common.copy')}><Icon name="copy" size={12} /></Btn>
                  </span>
                }
                right={
                  <span className="row" style={{ gap: 6 }}>
                    {detail.data.evaluating ? <StatusBadge tone="amber" icon="clock">{t('tg.evaluating', { strength: detail.data.evaluating.strength })}</StatusBadge> : null}
                    {detail.data.pending.length ? <StatusBadge tone="neutral">{t('tg.pending', { count: detail.data.pending.length })}</StatusBadge> : null}
                    {detail.data.subscriptions.length
                      ? <Btn size="sm" variant="ghost-danger" onClick={() => setConfirmUnsubscribe(true)}>{t('tg.unsubscribe')}</Btn>
                      : null}
                  </span>
                }
              />
              <div className="card-body" style={{ paddingBottom: 0 }}>
                {detail.data.subscriptions.length ? (
                  <div className="row wrap" style={{ gap: 6 }}>
                    <span className="eyebrow">{t('tg.subscribedTickets')}</span>
                    {detail.data.subscriptions.map(ticketId => (
                      <button key={ticketId} type="button" className="text-link mono" onClick={() => go('execution', ticketId)}>{ticketId.slice(0, 8)}</button>
                    ))}
                    {detail.data.context.length ? <span className="tag-mini">{t('tg.contextCount', { count: detail.data.context.length })}</span> : null}
                  </div>
                ) : <div className="faint" style={{ fontSize: 11.5 }}>{t('tg.noSubscribers')}</div>}
              </div>
              <div className="card-body tight scroll-x" style={{ marginTop: 12 }}>
                {!triggers.length ? <Empty title={t('tg.empty.triggers')} /> : (
                  <table className="rows responsive">
                    <thead>
                      <tr>
                        <th>{t('tg.col.event')}</th>
                        <th style={{ width: 150 }}>{t('tg.col.thread')}</th>
                        <th style={{ width: 190 }}>{t('tg.col.route')}</th>
                        <th className="right" style={{ width: 90 }}>{t('tg.col.at')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {canLoadOlder ? (
                        <tr>
                          <td colSpan={4} className="right">
                            <Btn size="sm" variant="ghost" disabled={loadingOlder} onClick={() => void loadOlder()}>
                              {loadingOlder ? t('tg.loadingOlder') : t('tg.loadOlder')}
                            </Btn>
                          </td>
                        </tr>
                      ) : null}
                      {triggers.map(trigger => {
                        const decision = detail.data?.decisions.find(item => item.triggerIds.includes(trigger.id))
                        const open = expanded.has(trigger.id)
                        return (
                          <Fragment key={trigger.id}>
                            <tr className="clickable" tabIndex={0} aria-expanded={open} onClick={() => toggle(trigger.id)}
                              onKeyDown={event => {
                                if (event.target !== event.currentTarget) return
                                if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(trigger.id) }
                              }}>
                              <td>
                                <div className="row-title" style={{ lineHeight: 1.5 }}>{trigger.text}</div>
                                <div className="row-sub">
                                  {trigger.actor} · {trigger.human ? t('tg.tag.person') : t('tg.tag.bot')}
                                  {trigger.addressed ? ` · ${t('tg.tag.addressed', { how: trigger.addressed })}` : ''}
                                  {trigger.id ? ` · ${trigger.id.slice(0, 8)}` : ''}
                                </div>
                              </td>
                              <td data-label={t('tg.col.thread')} className="mono faint truncate" title={trigger.threadKey}>{trigger.threadKey}</td>
                              <td data-label={t('tg.col.route')}>{routeOf(trigger, decision)}</td>
                              <td data-label={t('tg.col.at')} className="right faint nowrap" title={fullTime(trigger.at)}>{clockTime(trigger.at)}</td>
                            </tr>
                            {open ? (
                              <tr className="trigger-detail">
                                <td colSpan={4}><TriggerDetail trigger={trigger} decision={decision} notify={notify} go={go} onRequeued={detail.reload} /></td>
                              </tr>
                            ) : null}
                          </Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>
              <div className="card-foot">
                {t('tg.metaNote', { meta: Object.entries(detail.data.meta).slice(0, 3).map(([key, value]) => `${key}=${String(value)}`).join(' · ') })}
              </div>
            </>
          )}
        </Card>
      </div>

      {detail.data?.decisions.length ? (
        <Card>
          <CardHead title={t('tg.decisionHistory')} hint={t('tg.count', { count: detail.data.decisions.length })} />
          <div className="card-body tight scroll-x">
            <table className="rows responsive">
              <thead>
                <tr><th style={{ width: 84 }}>{t('ev.col.time')}</th><th style={{ width: 110 }}>{t('ev.col.result')}</th><th>{t('ev.col.reason')}</th><th style={{ width: 90 }}>{t('ev.col.strength')}</th></tr>
              </thead>
              <tbody>
                {detail.data.decisions.slice().reverse().map(decision => (
                  <tr key={decision.id} className="clickable" onClick={() => go('eval', decision.id)}>
                    <td data-label={t('ev.col.time')} className="mono faint nowrap">{clockTime(decision.at)}</td>
                    <td data-label={t('ev.col.result')}><StatusBadge tone={kindTone(decision.kind)}>{domain.decisionLabel[decision.kind]}</StatusBadge></td>
                    <td data-label={t('ev.col.reason')} className="muted">{domain.reasonText(decision)}</td>
                    <td data-label={t('ev.col.strength')} className="faint">{domain.strengthLabel(decision.strength)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <Confirm
        open={confirmUnsubscribe}
        danger
        title={t('tg.unsubscribe.title')}
        body={t('tg.unsubscribe.body')}
        confirmLabel={t('tg.unsubscribe.confirm')}
        onCancel={() => setConfirmUnsubscribe(false)}
        onConfirm={async () => {
          setConfirmUnsubscribe(false)
          const key = detail.data?.key
          if (!key) { notify(t('ex.failed'), true); return }
          try { await api.unsubscribe(key); detail.reload(); notify(t('tg.unsubscribed')) } catch (error) { notify(String(error), true) }
        }}
      />
    </>
  )
}

/** Why a message went where it did, in the product's own two halves: the deterministic gate and the model's read. */
function TriggerDetail({ trigger, decision, notify, go, onRequeued }: {
  trigger: TriggerRow
  decision: DecisionRow | undefined
  notify: (text: string, error?: boolean) => void
  go: PageProps['go']
  onRequeued: () => void
}) {
  const { t } = useLocale()
  const domain = useDomain()
  const [requeued, setRequeued] = useState(false)
  const canReevaluate = !trigger.filtered && !trigger.evalId && !trigger.fanout.length

  return (
    <div className="detail-grid">
      <div>
        <h4>{trigger.filtered ? t('tg.detail.filtered') : trigger.fanout.length ? t('tg.detail.fanout') : t('tg.detail.gate')}</h4>
        {trigger.filtered ? (
          <p className="quote">{t('tg.filtered', { reason: trigger.filtered })}</p>
        ) : trigger.fanout.length ? (
          <p className="quote">{t('tg.detail.fanoutBody')}</p>
        ) : (
          <dl className="defs">
            <dt>{t('tg.detail.actor')}</dt><dd>{trigger.actor}{trigger.human ? t('tg.suffix.person') : t('tg.suffix.bot')}</dd>
            <dt>{t('tg.detail.addressed')}</dt><dd>{trigger.addressed ?? '—'}</dd>
            <dt>{t('tg.detail.filteredBy')}</dt><dd>{trigger.filtered ?? t('tg.detail.none')}</dd>
          </dl>
        )}
      </div>
      <div>
        <h4>{trigger.fanout.length ? t('tg.detail.owner') : decision ? t('tg.detail.judged') : t('tg.detail.pending')}</h4>
        {trigger.fanout.length ? (
          <p>{t('tg.detail.ownerBody')}</p>
        ) : decision ? (
          <>
            <p className="quote">
              <b>{domain.decisionLabel[decision.kind]}</b>
              {' · '}{domain.strengthLabel(decision.strength)}
              {' · '}{domain.reasonText(decision)}
            </p>
            <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
              {decision.rules.length ? <span className="eval-rule">{t('tg.matched', { rules: decision.rules.join(t('list.separator')) })}</span> : null}
              <button type="button" className="tag-mini" style={{ border: 0, cursor: 'pointer' }} onClick={() => go('eval', decision.id)}>{t('common.viewDecision')}</button>
              {decision.ticketId ? (
                <button type="button" className="tag-mini teal" style={{ border: 0, cursor: 'pointer' }}
                  onClick={() => go('execution', decision.ticketId!)}>{t('tg.ticket', { id: decision.ticketId.slice(0, 8) })}</button>
              ) : null}
            </div>
          </>
        ) : (
          <p>{t('tg.detail.pendingBody')}</p>
        )}
        <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
          {trigger.context?.length ? <span className="tag-mini">{t('tg.contextOnly')}</span> : null}
          {trigger.handbacks?.map(handback => (
            <span key={handback.ticketId} className="tag-mini violet">{t('tg.handback', { reason: handback.reason })}</span>
          ))}
          {canReevaluate ? (
            <Btn size="sm" variant="ghost" disabled={requeued} onClick={async () => {
              try {
                const result = await api.reevaluate(trigger.id)
                setRequeued(true)
                notify(result.queued ? t('tg.requeued') : t('tg.alreadyJudging'))
                onRequeued()
              } catch (error) { notify(String(error), true) }
            }}>{t('tg.reevaluate')}</Btn>
          ) : null}
        </div>
      </div>
    </div>
  )
}

