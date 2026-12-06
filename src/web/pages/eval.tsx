/** 研判（Eval）：每一次决定、它的理由、命中的规则。观察模式的「本该接单」也记录在这里。 */
import { Fragment, useEffect, useState } from 'react'
import { api, useQuery, useStoredChoice } from '../api.ts'
import type { PageProps } from '../page.ts'
import { Btn, Card, CardHead, Chip, Empty, Icon, LoadError, Segmented, clockTime, fullTime, useDomain } from '../ui.tsx'
import type { DecisionRow } from '../types.ts'
import { useLocale } from '../locale.tsx'

const FILTERS = ['all', 'accept', 'ignore', 'stop', 'unavailable'] as const
type Filter = (typeof FILTERS)[number]

const kindTone = (kind: string): 'teal' | 'orange' | 'amber' | 'red' | 'line' =>
  kind === 'accept' ? 'teal' : kind === 'stop' ? 'orange' : kind === 'unavailable' ? 'red' : 'line'

export function EvalPage({ go, notify, param, query }: PageProps) {
  const { t } = useLocale()
  const domain = useDomain()
  const queryFilter = FILTERS.find(value => value === query?.get('filter'))
  const [filter, setFilter] = useStoredChoice<Filter>(
    'superagent.eval.filter', 'all', FILTERS, param ? undefined : queryFilter,
  )
  const [limit, setLimit] = useState(100)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(param ? [param] : []))
  const [focused, setFocused] = useState<DecisionRow>()
  const decisions = useQuery(() => api.decisions(filter, limit), [filter, limit], 4_000)
  useEffect(() => { setLimit(100) }, [filter])

  // A decision linked from search opens its own audit, even if the remembered filter would hide it.
  useEffect(() => {
    if (!param) return
    setFilter('all')
    setExpanded(current => current.has(param) ? current : new Set(current).add(param))
  }, [param, setFilter])
  useEffect(() => {
    if (!param) { setFocused(undefined); return }
    if (!decisions.data) return
    if (decisions.data.items.some(row => row.id === param)) { setFocused(undefined); return }
    if (focused?.id === param) return
    let alive = true
    api.decision(param).then(row => { if (alive) setFocused(row) }).catch(() => { if (alive) setFocused(undefined) })
    return () => { alive = false }
  }, [param, decisions.data, focused?.id])
  useEffect(() => {
    if (!param || !decisions.data) return
    document.getElementById(`decision-${param}`)?.scrollIntoView({ block: 'center' })
  }, [param, decisions.data, focused])

  const chooseFilter = (value: Filter) => {
    setFilter(value)
    const next = new URLSearchParams(query ?? undefined)
    next.set('filter', value)
    go('eval', undefined, next)
  }

  const toggleAudit = (id: string) => setExpanded(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const dismiss = async (decision: DecisionRow) => {
    try {
      await api.dismiss(decision.id)
      decisions.reload()
      notify(t('ev.dismissed'))
    } catch (error) {
      notify(error instanceof Error ? error.message : t('ev.failed'), true)
    }
  }

  const rows = focused && !decisions.data?.items.some(row => row.id === focused.id)
    ? [focused, ...decisions.data?.items ?? []] : decisions.data?.items ?? []

  return (
    <>
      <Card>
        <CardHead
          title={t('ev.title')}
          hint={t('ev.hint')}
          right={
            <Segmented
              value={filter}
              options={[
                { value: 'all', label: t('ev.filter.all'), n: decisions.data?.total },
                { value: 'accept', label: t('ev.filter.accept') },
                { value: 'ignore', label: t('ev.filter.ignore') },
                { value: 'stop', label: t('ev.filter.stop') },
                { value: 'unavailable', label: t('ev.filter.unavailable') },
              ]}
              onChange={chooseFilter}
            />
          }
        />
        <div className="card-body tight scroll-x">
          {decisions.error ? <LoadError message={decisions.error} onRetry={decisions.reload} /> : decisions.loading && !decisions.data ? <div className="loading">{t('ev.loading')}</div> : !rows.length ? <Empty title={t('ev.empty')} hint={t('ev.empty.hint')}
              action={<Btn size="sm" onClick={() => go('source')}>{t('ov.start.sources')}</Btn>} /> : (
            <table className="rows responsive">
              <thead>
                <tr>
                  <th style={{ width: 74 }}>{t('ev.col.time')}</th>
                  <th style={{ width: 88 }}>{t('ev.col.result')}</th>
                  <th style={{ width: 74 }}>{t('ev.col.strength')}</th>
                  <th>{t('ev.col.reason')}</th>
                  <th style={{ width: 150 }}>{t('ev.col.rules')}</th>
                  <th style={{ width: 160 }}>{t('ev.col.thread')}</th>
                  <th style={{ width: 130 }}>{t('ev.col.ticket')}</th>
                  <th style={{ width: 60 }} />
                </tr>
              </thead>
              <tbody>
                {rows.map(decision => (
                  <Fragment key={decision.id}>
                    <tr id={`decision-${decision.id}`}>
                      <td data-label={t('ev.col.time')} className="faint num nowrap" title={fullTime(decision.at)}>{clockTime(decision.at)}</td>
                      <td data-label={t('ev.col.result')}>
                        <Chip tone={kindTone(decision.kind)}>{domain.decisionLabel[decision.kind]}</Chip>
                        {decision.wouldAccept ? <div className="faint" style={{ fontSize: 10.5, marginTop: 3 }}>{t('ev.wouldAccept')}</div> : null}
                      </td>
                      <td data-label={t('ev.col.strength')} className="secondary">{domain.strengthLabel(decision.strength)}</td>
                      <td data-label={t('ev.col.reason')}>
                        <div className="truncate" style={{ maxWidth: 460 }}>{domain.reasonText(decision)}</div>
                        <div className="faint mono" style={{ fontSize: 10.5 }} title={decision.reasonCodes.join(', ')}>
                          {decision.reasonCodes.filter(code => code !== 'said').join(', ')}
                          {decision.reasonCodes.filter(code => code !== 'said').length && decision.triggerIds.length > 1 ? ' · ' : ''}
                          {decision.triggerIds.length > 1 ? t('ev.merged', { count: decision.triggerIds.length }) : ''}
                        </div>
                        {decision.wouldAccept?.title ? (
                          <div className="faint" style={{ fontSize: 10.5 }}>{t('ev.proposal', { title: decision.wouldAccept.title })}</div>
                        ) : null}
                        {decision.audit ? (
                          <button type="button" className="audit-toggle" aria-expanded={expanded.has(decision.id)}
                            onClick={() => toggleAudit(decision.id)}>
                            {expanded.has(decision.id) ? t('ev.audit.hide') : t('ev.audit.show')}
                          </button>
                        ) : null}
                      </td>
                      <td data-label={t('ev.col.rules')} className="secondary">{decision.rules.length ? decision.rules.join(t('list.separator')) : '—'}</td>
                      <td data-label={t('ev.col.thread')}>
                        <button className="chip line" style={{ border: 0, cursor: 'pointer' }} onClick={() => go('trigger', decision.threadKey)}>
                          {decision.threadLabel}
                        </button>
                        <div className="faint mono" style={{ fontSize: 10.5 }}>{decision.threadKey}</div>
                      </td>
                      <td data-label={t('ev.col.ticket')}>
                        {decision.ticketId ? (
                          <button className="chip teal" style={{ border: 0, cursor: 'pointer' }} onClick={() => go('execution', decision.ticketId!)}>
                            {decision.ticketId.slice(0, 8)}
                          </button>
                        ) : <span className="faint">—</span>}
                      </td>
                      <td>
                        {decision.kind === 'unavailable' && !decision.dismissed ? (
                          <Btn size="sm" variant="ghost" onClick={() => void dismiss(decision)} title={t('ev.dismissHint')}>
                            <Icon name="check" size={12} />{t('ev.dismiss')}
                          </Btn>
                        ) : null}
                      </td>
                    </tr>
                    {expanded.has(decision.id) ? (
                      <tr className="audit-row">
                        <td colSpan={8}><DecisionAuditView decision={decision} /></td>
                      </tr>
                    ) : null}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {decisions.data && decisions.data.total > decisions.data.items.length && limit < 1000 ? (
          <div className="card-foot row spread">
            <span>{t('list.showing', { shown: decisions.data.items.length, total: decisions.data.total })}</span>
            <Btn size="sm" variant="ghost" onClick={() => setLimit(value => Math.min(1000, value + 100))}>{t('list.loadMore')}</Btn>
          </div>
        ) : null}
        <div className="card-foot">
          {t('ev.footnote')}
        </div>
      </Card>
    </>
  )
}

/** The audit a judgement left behind: each rule's verdict, the direction, and the evidence it cited. */
function DecisionAuditView({ decision }: { decision: DecisionRow }) {
  const { t } = useLocale()
  const audit = decision.audit
  if (!audit || (!audit.ruleAssessments?.length && !audit.direction && !audit.intentEvidence)) {
    return <div className="audit muted">{t('ev.audit.none')}</div>
  }
  const target = audit.direction?.target_basis === 'specified' ? t('ev.audit.target.specified')
    : audit.direction?.target_basis === 'existing-standard' ? t('ev.audit.target.existing')
      : t('ev.audit.target.undetermined')
  return (
    <div className="audit">
      <div className="section-title"><h3>{t('ev.audit.title')}</h3></div>
      {audit.ruleAssessments?.length ? (
        <div className="audit-block">
          <div className="section-title"><h3>{t('ev.audit.rules')}</h3></div>
          <div className="audit-rules">
            {audit.ruleAssessments.map(rule => (
              <div key={rule.rule_id} className="audit-rule">
                <Chip tone={rule.matched ? 'teal' : 'line'}>{rule.matched ? t('ev.audit.matched') : t('ev.audit.unmatched')}</Chip>
                <span className="mono">{rule.rule_id}</span>
                <span className="muted">{rule.reason}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {audit.direction ? (
        <div className="audit-block">
          <div className="section-title"><h3>{t('ev.audit.direction')}</h3></div>
          <div className="defs">
            <dt>{t('ev.audit.implementation')}</dt><dd>{audit.direction.implementation_requested ? t('ev.audit.yes') : t('ev.audit.no')}</dd>
            <dt>{t('ev.audit.target')}</dt><dd>{target}</dd>
            <dt>{t('ev.audit.design')}</dt><dd>{audit.direction.requires_design_decision ? t('ev.audit.yes') : t('ev.audit.no')}</dd>
          </div>
          {audit.direction.evidence ? <div className="audit-evidence">{audit.direction.evidence}</div> : null}
        </div>
      ) : null}
      {audit.intentEvidence ? (
        <div className="audit-block">
          <div className="section-title"><h3>{t('ev.audit.intent')}</h3></div>
          <div className="audit-evidence">{audit.intentEvidence}</div>
        </div>
      ) : null}
      {decision.triggerIds.length ? (
        <div className="audit-block">
          <div className="section-title"><h3>{t('ev.audit.triggers')}</h3></div>
          <div className="row wrap">
            {decision.triggerIds.map(id => <span key={id} className="chip line mono">{id.slice(0, 8)}</span>)}
          </div>
        </div>
      ) : null}
    </div>
  )
}
