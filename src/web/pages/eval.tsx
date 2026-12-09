/** 研判（Eval）：每一次决定、它的理由、命中的规则。观察模式的「本该接单」也记录在这里。 */
import { Fragment, useEffect, useState } from 'react'
import { api, useQuery, useStoredChoice } from '../api.ts'
import type { PageProps } from '../page.ts'
import { Btn, Card, CardHead, Empty, Icon, Intro, LoadError, Segmented, StatusBadge, clockTime, fullTime, useDomain } from '../ui.tsx'
import type { DecisionRow } from '../types.ts'
import { useLocale } from '../locale.tsx'

const FILTERS = ['all', 'accept', 'ignore', 'stop', 'unavailable'] as const
type Filter = (typeof FILTERS)[number]

const kindTone = (kind: string): 'teal' | 'signal' | 'amber' | 'red' | 'neutral' =>
  kind === 'accept' ? 'teal' : kind === 'stop' ? 'signal' : kind === 'unavailable' ? 'red' : kind === 'ignore' ? 'neutral' : 'amber'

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
      <Intro
        eyebrow={t('ev.intro.eyebrow')}
        title={t('ev.intro.title')}
        body={t('ev.intro.body')}
        actions={<span className="chip">{t('ev.count', { count: decisions.data?.total ?? 0 })}</span>}
      />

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
                  <th style={{ width: 132 }}>{t('ev.col.result')}</th>
                  <th>{t('ev.col.why')}</th>
                  <th style={{ width: 110 }}>{t('ev.col.rules')}</th>
                  <th style={{ width: 168 }}>{t('ev.col.origin')}</th>
                  <th style={{ width: 110 }}>{t('ev.col.ticket')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(decision => {
                  const open = expanded.has(decision.id)
                  const canOpen = !!decision.audit
                  return (
                    <Fragment key={decision.id}>
                      <tr id={`decision-${decision.id}`} className={`eval-row ${canOpen ? 'clickable' : ''}`} tabIndex={canOpen ? 0 : undefined}
                        aria-expanded={canOpen ? open : undefined}
                        onClick={() => { if (canOpen) toggleAudit(decision.id) }}
                        onKeyDown={event => {
                          if (!canOpen) return
                          if (event.target !== event.currentTarget) return
                          if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleAudit(decision.id) }
                        }}>
                        <td data-label={t('ev.col.result')}>
                          <div className="eval-result">
                            <StatusBadge tone={kindTone(decision.kind)}>{domain.decisionLabel[decision.kind]}</StatusBadge>
                            <span className="faint" style={{ fontSize: 10.5 }}>
                              {domain.strengthLabel(decision.strength)}
                              {decision.wouldAccept ? ` · ${t('ev.wouldAccept')}` : ''}
                            </span>
                          </div>
                        </td>
                        <td data-label={t('ev.col.why')}>
                          <div className="eval-reason">{domain.reasonText(decision) || '—'}</div>
                          <div className="row-sub" title={fullTime(decision.at)}>
                            {clockTime(decision.at)}
                            {decision.reasonCodes.filter(code => code !== 'said').length
                              ? ` · ${decision.reasonCodes.filter(code => code !== 'said').join(', ')}`
                              : ''}
                            {decision.triggerIds.length > 1 ? t('ev.merged', { count: decision.triggerIds.length }) : ''}
                          </div>
                          {decision.wouldAccept?.title ? (
                            <div className="faint" style={{ fontSize: 10.5, marginTop: 3 }}>{t('ev.proposal', { title: decision.wouldAccept.title })}</div>
                          ) : null}
                          {canOpen ? (
                            <button type="button" className="text-link" style={{ marginTop: 6 }} aria-expanded={open}
                              onClick={event => { event.stopPropagation(); toggleAudit(decision.id) }}>
                              {open ? t('ev.audit.hide') : t('ev.audit.show')}
                            </button>
                          ) : null}
                        </td>
                        <td data-label={t('ev.col.rules')}>
                          {decision.rules.length
                            ? decision.rules.map(rule => <div className="eval-rule" key={rule}>{rule}</div>)
                            : <span className="faint">—</span>}
                        </td>
                        <td data-label={t('ev.col.origin')}>
                          <button type="button" className="link-muted" onClick={event => { event.stopPropagation(); go('trigger', decision.threadKey) }}>
                            {decision.threadLabel}
                          </button>
                          <div className="row-sub truncate" title={decision.threadKey}>{decision.threadKey}</div>
                        </td>
                        <td data-label={t('ev.col.ticket')}>
                          {decision.ticketId ? (
                            <button type="button" className="text-link mono" onClick={event => { event.stopPropagation(); go('execution', decision.ticketId!) }}>
                              {decision.ticketId.slice(0, 8)}
                            </button>
                          ) : <span className="faint">—</span>}
                          {decision.kind === 'unavailable' && !decision.dismissed ? (
                            <div style={{ marginTop: 4 }} onClick={event => event.stopPropagation()}>
                              <Btn size="sm" variant="ghost" onClick={() => void dismiss(decision)} title={t('ev.dismissHint')}>
                                <Icon name="check" size={12} />{t('ev.dismiss')}
                              </Btn>
                            </div>
                          ) : null}
                        </td>
                      </tr>
                      {open ? (
                        <tr className="audit-row">
                          <td colSpan={5}><DecisionAuditView decision={decision} /></td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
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
        <div className="card-foot">{t('ev.footnote')}</div>
      </Card>
    </>
  )
}

/** The audit a judgement left behind: the direction it read, each rule's verdict, and the evidence it cited. */
function DecisionAuditView({ decision }: { decision: DecisionRow }) {
  const { t } = useLocale()
  const audit = decision.audit
  if (!audit || (!audit.ruleAssessments?.length && !audit.direction && !audit.intentEvidence)) {
    return <div className="audit-grid"><p className="muted">{t('ev.audit.none')}</p></div>
  }
  const target = audit.direction?.target_basis === 'specified' ? t('ev.audit.target.specified')
    : audit.direction?.target_basis === 'existing-standard' ? t('ev.audit.target.existing')
      : t('ev.audit.target.undetermined')
  return (
    <div className="audit-grid">
      <div>
        <h4>{t('ev.audit.direction')}</h4>
        {audit.direction ? (
          <dl className="defs">
            <dt>{t('ev.audit.implementation')}</dt><dd>{audit.direction.implementation_requested ? t('ev.audit.yes') : t('ev.audit.no')}</dd>
            <dt>{t('ev.audit.target')}</dt><dd>{target}</dd>
            <dt>{t('ev.audit.design')}</dt><dd>{audit.direction.requires_design_decision ? t('ev.audit.yes') : t('ev.audit.no')}</dd>
          </dl>
        ) : <p className="faint">{t('ev.audit.none')}</p>}
      </div>
      <div>
        <h4>{t('ev.audit.rules')}</h4>
        {audit.ruleAssessments?.length ? (
          <>
            {audit.ruleAssessments.map(rule => (
              <div className="rule-hit" key={rule.rule_id}>
                <span className={`mini-dot ${rule.matched ? 'teal' : ''}`} aria-hidden="true" />
                <span className="mono">{rule.rule_id}</span>
                <span className="muted" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{rule.reason}</span>
              </div>
            ))}
            <p className="faint" style={{ fontSize: 10.5, marginTop: 8 }}>
              {t('ev.audit.hitCount', {
                hit: audit.ruleAssessments.filter(rule => rule.matched).length,
                total: audit.ruleAssessments.length,
              })}
            </p>
          </>
        ) : <p className="faint">{t('ev.audit.noRules')}</p>}
      </div>
      <div>
        <h4>{t('ev.audit.intent')}</h4>
        {audit.intentEvidence
          ? <p>{audit.intentEvidence}</p>
          : audit.direction?.evidence ? <p>{audit.direction.evidence}</p> : <p className="faint">{t('ev.audit.none')}</p>}
        {decision.triggerIds.length ? (
          <div className="row wrap" style={{ gap: 5, marginTop: 10 }}>
            {decision.triggerIds.map(id => <span key={id} className="tag-mini mono">{id.slice(0, 8)}</span>)}
          </div>
        ) : null}
      </div>
    </div>
  )
}
