/** 研判（Eval）：每一次决定、它的理由、命中的规则。观察模式的「本该接单」也记录在这里。 */
import { useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { Btn, Card, CardHead, Chip, Empty, Icon, Segmented, clockTime, decisionLabel, fullTime, reasonZh, strengthLabel } from '../ui.tsx'
import type { DecisionRow } from '../types.ts'
import { useLocale } from '../locale.tsx'

const kindTone = (kind: string): 'teal' | 'orange' | 'amber' | 'red' | 'line' =>
  kind === 'accept' ? 'teal' : kind === 'stop' ? 'orange' : kind === 'unavailable' ? 'red' : 'line'

export function EvalPage({ go, notify }: PageProps) {
  const { t } = useLocale()
  const [filter, setFilter] = useState<'all' | 'accept' | 'ignore' | 'stop' | 'unavailable'>('all')
  const decisions = useQuery(() => api.decisions(filter), [filter], 4_000)

  const dismiss = async (decision: DecisionRow) => {
    try {
      await api.dismiss(decision.id)
      decisions.reload()
      notify(t('ev.dismissed'))
    } catch (error) {
      notify(error instanceof Error ? error.message : t('ev.failed'), true)
    }
  }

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
              onChange={setFilter}
            />
          }
        />
        <div className="card-body tight scroll-x">
          {!decisions.data?.items.length ? <Empty title={t('ev.empty')} hint={t('ev.empty.hint')} /> : (
            <table className="rows">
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
                {decisions.data.items.map(decision => (
                  <tr key={decision.id}>
                    <td className="faint num nowrap" title={fullTime(decision.at)}>{clockTime(decision.at)}</td>
                    <td>
                      <Chip tone={kindTone(decision.kind)}>{decisionLabel[decision.kind]}</Chip>
                      {decision.wouldAccept ? <div className="faint" style={{ fontSize: 10.5, marginTop: 3 }}>{t('ev.wouldAccept')}</div> : null}
                    </td>
                    <td className="secondary">{strengthLabel(decision.strength)}</td>
                    <td>
                      <div className="truncate" style={{ maxWidth: 460 }}>{reasonZh(decision)}</div>
                      <div className="faint mono" style={{ fontSize: 10.5 }}>
                        {decision.reasonCodes.join(', ')}
                        {decision.triggerIds.length > 1 ? t('ev.merged', { count: decision.triggerIds.length }) : ''}
                      </div>
                      {decision.wouldAccept?.title ? (
                        <div className="faint" style={{ fontSize: 10.5 }}>{t('ev.proposal', { title: decision.wouldAccept.title })}</div>
                      ) : null}
                    </td>
                    <td className="secondary">{decision.rules.length ? decision.rules.join(t('list.separator')) : '—'}</td>
                    <td>
                      <button className="chip line" style={{ border: 0, cursor: 'pointer' }} onClick={() => go('trigger', decision.threadKey)}>
                        {decision.threadLabel}
                      </button>
                      <div className="faint mono" style={{ fontSize: 10.5 }}>{decision.threadKey}</div>
                    </td>
                    <td>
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
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="card-foot">
          {t('ev.footnote')}
        </div>
      </Card>
    </>
  )
}
