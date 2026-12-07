/** 触发：线程里的事件、去向与订阅。这是「这条消息最后去哪了」的地方。 */
import { useEffect, useRef, useState } from 'react'
import { api, useQuery, useStoredChoice } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Confirm, Dot, Empty, Icon, LoadError, Segmented, clockTime, copyText, fullTime, useDomain } from '../ui.tsx'
import { useLocale } from '../locale.tsx'
import type { TriggerRow } from '../types.ts'

const FILTERS = ['new', 'subscribed', 'evaluating', 'all'] as const
type Filter = (typeof FILTERS)[number]

export function TriggerPage({ param, go, notify, query }: PageProps) {
  const { t } = useLocale()
  const domain = useDomain()
  const queryFilter = FILTERS.find(value => value === query?.get('filter'))
  const [filter, setFilter] = useStoredChoice<Filter>('superagent.trigger.filter', 'new', FILTERS, queryFilter)
  const [limit, setLimit] = useState(100)
  const threads = useQuery(() => api.threads(filter, limit), [filter, limit], 4_000)
  useEffect(() => { setLimit(100) }, [filter])
  const [selected, setSelected] = useState<string | undefined>(param)
  const [confirmUnsubscribe, setConfirmUnsubscribe] = useState(false)
  const [archive, setArchive] = useState<TriggerRow[]>([])
  const [hasMore, setHasMore] = useState<boolean | undefined>()
  const [loadingOlder, setLoadingOlder] = useState(false)
  const selectedRef = useRef(selected)
  selectedRef.current = selected

  useEffect(() => {
    setSelected(param)
    if (param && window.matchMedia('(max-width: 860px)').matches) {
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

  useEffect(() => {
    if (!param || detail.data?.key !== param || !window.matchMedia('(max-width: 860px)').matches) return
    document.getElementById('thread-detail')?.scrollIntoView({ block: 'start' })
  }, [param, detail.data?.key])

  /** A Trigger's row combines the event and what the domain did with it, because the second half is the answer. */
  const disposition = (trigger: TriggerRow): { label: string; tone?: 'teal' | 'orange' | 'amber' | 'red' | 'line' } => {
    if (trigger.filtered) return { label: t('tg.filtered', { reason: trigger.filtered }), tone: 'red' }
    if (trigger.fanout.length && trigger.owned) return { label: t('tg.owned', { count: trigger.fanout.length }), tone: 'teal' }
    if (trigger.fanout.length) return { label: t('tg.fanout', { count: trigger.fanout.length }), tone: 'amber' }
    if (trigger.decisionId) return { label: t('tg.judged'), tone: 'line' }
    if (trigger.evalId) return { label: t('tg.judging'), tone: 'amber' }
    return { label: t('tg.queued'), tone: 'line' }
  }

  return (
    <div className="grid side-main">
      <Card>
        <CardHead
          title={t('tg.threads')}
          hint={t('tg.threads.hint')}
          right={<span className="faint" style={{ fontSize: 11 }}>{threads.data?.total ?? 0}</span>}
        />
        <div className="card-body" style={{ paddingBottom: 8 }}>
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
          <div className="list">
            {threads.data?.items.map(thread => (
              <button key={thread.key} className={`list-row ${selected === thread.key ? 'selected' : ''}`} onClick={() => {
                setSelected(thread.key)
                window.location.hash = `#/trigger/${encodeURIComponent(thread.key)}?filter=${filter}`
                if (window.matchMedia('(max-width: 860px)').matches) window.setTimeout(() => document.getElementById('thread-detail')?.scrollIntoView({ block: 'start' }), 0)
              }}>
                <span style={{ paddingTop: 5 }}>
                  <Dot tone={thread.evaluating ? 'observe' : thread.subscriptions ? 'working' : 'idle'} />
                </span>
                <span className="grow">
                  <span className="title">{thread.label}</span>
                  <span className="sub mono" style={{ WebkitLineClamp: 1, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{thread.key}</span>
                </span>
                <span className="faint nowrap" style={{ fontSize: 10.5, paddingTop: 3 }}>
                  {thread.subscriptions ? t('tg.subscriptions', { count: thread.subscriptions }) : '—'}
                </span>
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
                  {detail.data.evaluating ? <Chip tone="amber">{t('tg.evaluating', { strength: detail.data.evaluating.strength })}</Chip> : null}
                  {detail.data.pending.length ? <Chip tone="line">{t('tg.pending', { count: detail.data.pending.length })}</Chip> : null}
                  {detail.data.subscriptions.length
                    ? <Btn size="sm" variant="danger" onClick={() => setConfirmUnsubscribe(true)}>{t('tg.unsubscribe')}</Btn>
                    : null}
                </span>
              }
            />
            <div className="card-body stack">
              {detail.data.subscriptions.length ? (
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className="faint" style={{ fontSize: 11 }}>{t('tg.subscribedTickets')}</span>
                  {detail.data.subscriptions.map(ticketId => (
                    <button key={ticketId} className="chip teal" onClick={() => go('execution', ticketId)} style={{ border: 0, cursor: 'pointer' }}>
                      {ticketId.slice(0, 8)}
                    </button>
                  ))}
                  {detail.data.context.length ? <Chip tone="line">{t('tg.contextCount', { count: detail.data.context.length })}</Chip> : null}
                </div>
              ) : <div className="faint" style={{ fontSize: 11.5 }}>{t('tg.noSubscribers')}</div>}

              <div className="sep" />
              <div className="timeline">
                {canLoadOlder ? (
                  <div className="row" style={{ justifyContent: 'center', paddingBottom: 10 }}>
                    <Btn size="sm" variant="ghost" disabled={loadingOlder} onClick={() => void loadOlder()}>
                      {loadingOlder ? t('tg.loadingOlder') : t('tg.loadOlder')}
                    </Btn>
                  </div>
                ) : null}
                {triggers.slice().reverse().map(trigger => {
                  const decision = detail.data?.decisions.find(item => item.triggerIds.includes(trigger.id))
                  const state = disposition(trigger)
                  return (
                    <div key={trigger.id} className={`tl-row ${decision ? `kind-${decision.kind}` : ''}`}>
                      <div className="tl-gutter">{clockTime(trigger.at)}</div>
                      <div className="tl-line" />
                      <div className="tl-body">
                        <div className="who">
                          <b style={{ color: 'var(--fg-2)' }}>{trigger.actor}</b>
                          {trigger.human ? t('tg.suffix.person') : t('tg.suffix.bot')}
                          {trigger.addressed ? t('tg.suffix.addressed', { how: trigger.addressed }) : ''}
                          {' · '}{ago(trigger.at, t)}
                          <span className="mono" style={{ marginLeft: 8, color: 'var(--fg-faint)' }}>{trigger.id.slice(0, 8)}</span>
                        </div>
                        <div className="text">{trigger.text}</div>
                        <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                          {!decision ? <Chip tone={state.tone}>{state.label}</Chip> : null}
                          {trigger.context?.length ? <Chip tone="line">{t('tg.contextOnly')}</Chip> : null}
                          {trigger.handbacks?.map(handback => (
                            <Chip key={handback.ticketId} tone="violet">{t('tg.handback', { reason: handback.reason })}</Chip>
                          ))}
                          {!trigger.filtered && !trigger.evalId && !trigger.fanout.length ? (
                            <Btn size="sm" variant="ghost" onClick={async () => {
                              try {
                                const result = await api.reevaluate(trigger.id)
                                notify(result.queued ? t('tg.requeued') : t('tg.alreadyJudging'))
                                detail.reload()
                              } catch (error) { notify(String(error), true) }
                            }}>{t('tg.reevaluate')}</Btn>
                          ) : null}
                        </div>
                        {decision ? (
                          <div className={`tl-note ${decision.kind === 'accept' ? 'decision' : decision.kind === 'unavailable' ? 'err' : 'warn'}`}>
                            <b>{domain.decisionLabel[decision.kind]}</b>
                            {' · '}{domain.strengthLabel(decision.strength)}
                            {' · '}{domain.reasonText(decision)}
                            {decision.rules.length ? <> {' · '}{t('tg.matched', { rules: decision.rules.join(t('list.separator')) })}</> : null}
                            <button className="chip line" style={{ border: 0, marginLeft: 6, cursor: 'pointer' }}
                              onClick={() => go('eval', decision.id)}>{t('common.viewDecision')}</button>
                            {decision.ticketId ? (
                              <button className="chip teal" style={{ border: 0, marginLeft: 6, cursor: 'pointer' }}
                                onClick={() => go('execution', decision.ticketId!)}>{t('tg.ticket', { id: decision.ticketId.slice(0, 8) })}</button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
                {!triggers.length ? <Empty title={t('tg.empty.triggers')} /> : null}
              </div>

              {detail.data.decisions.length ? (
                <>
                  <div className="sep" />
                  <div className="section-title"><h3>{t('tg.decisionHistory')}</h3><span className="hint">{t('tg.count', { count: detail.data.decisions.length })}</span></div>
                  <div className="history">
                    {detail.data.decisions.slice().reverse().map(decision => (
                      <div key={decision.id} className="h">
                        <span className="mono faint" style={{ width: 62 }}>{clockTime(decision.at)}</span>
                        <Chip tone={decision.kind === 'accept' ? 'teal' : decision.kind === 'stop' ? 'orange' : decision.kind === 'unavailable' ? 'red' : 'line'}>
                          {domain.decisionLabel[decision.kind]}
                        </Chip>
                        <span className="muted truncate" style={{ flex: 1 }}>{domain.reasonText(decision)}</span>
                        <span className="faint">{domain.strengthLabel(decision.strength)}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
            <div className="card-foot">
              {t('tg.metaNote', { meta: Object.entries(detail.data.meta).slice(0, 3).map(([key, value]) => `${key}=${String(value)}`).join(' · ') })}
            </div>
          </>
        )}
      </Card>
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
    </div>
  )
}

void fullTime
void Icon

