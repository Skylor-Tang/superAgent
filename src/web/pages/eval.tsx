/** 研判（Eval）：每一次决定、它的理由、命中的规则。观察模式的「本该接单」也记录在这里。 */
import { useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { Btn, Card, CardHead, Chip, Empty, Icon, Segmented, clockTime, decisionLabel, fullTime, reasonZh, strengthLabel } from '../ui.tsx'
import type { DecisionRow } from '../types.ts'

const kindTone = (kind: string): 'teal' | 'orange' | 'amber' | 'red' | 'line' =>
  kind === 'accept' ? 'teal' : kind === 'stop' ? 'orange' : kind === 'unavailable' ? 'red' : 'line'

export function EvalPage({ go, notify }: PageProps) {
  const [filter, setFilter] = useState<'all' | 'accept' | 'ignore' | 'stop' | 'unavailable'>('all')
  const decisions = useQuery(() => api.decisions(filter), [filter], 4_000)

  const dismiss = async (decision: DecisionRow) => {
    try {
      await api.dismiss(decision.id)
      decisions.reload()
      notify('已忽略这条未完成的研判')
    } catch (error) {
      notify(error instanceof Error ? error.message : '操作失败', true)
    }
  }

  return (
    <>
      <Card>
        <CardHead
          title="决定"
          hint="理由按代码记录，面板负责措辞；规则命中与否同样留档"
          right={
            <Segmented
              value={filter}
              options={[
                { value: 'all', label: '全部', n: decisions.data?.total },
                { value: 'accept', label: '接单' },
                { value: 'ignore', label: '忽略' },
                { value: 'stop', label: '停止' },
                { value: 'unavailable', label: '未完成' },
              ]}
              onChange={setFilter}
            />
          }
        />
        <div className="card-body tight scroll-x">
          {!decisions.data?.items.length ? <Empty title="这个筛选下没有决定" hint="研判只在有新候选时发生" /> : (
            <table className="rows">
              <thead>
                <tr>
                  <th style={{ width: 74 }}>时间</th>
                  <th style={{ width: 88 }}>结果</th>
                  <th style={{ width: 74 }}>强度</th>
                  <th>理由</th>
                  <th style={{ width: 150 }}>命中规则</th>
                  <th style={{ width: 160 }}>线程</th>
                  <th style={{ width: 130 }}>工单</th>
                  <th style={{ width: 60 }} />
                </tr>
              </thead>
              <tbody>
                {decisions.data.items.map(decision => (
                  <tr key={decision.id}>
                    <td className="faint num nowrap" title={fullTime(decision.at)}>{clockTime(decision.at)}</td>
                    <td>
                      <Chip tone={kindTone(decision.kind)}>{decisionLabel[decision.kind]}</Chip>
                      {decision.wouldAccept ? <div className="faint" style={{ fontSize: 10.5, marginTop: 3 }}>本该接单</div> : null}
                    </td>
                    <td className="secondary">{strengthLabel(decision.strength)}</td>
                    <td>
                      <div className="truncate" style={{ maxWidth: 460 }}>{reasonZh(decision)}</div>
                      <div className="faint mono" style={{ fontSize: 10.5 }}>
                        {decision.reasonCodes.join(', ')}
                        {decision.triggerIds.length > 1 ? ` · 合并 ${decision.triggerIds.length} 条` : ''}
                      </div>
                      {decision.wouldAccept?.title ? (
                        <div className="faint" style={{ fontSize: 10.5 }}>提案：{decision.wouldAccept.title}</div>
                      ) : null}
                    </td>
                    <td className="secondary">{decision.rules.length ? decision.rules.join('、') : '—'}</td>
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
                        <Btn size="sm" variant="ghost" onClick={() => void dismiss(decision)} title="不再把这条未完成的研判当作问题">
                          <Icon name="check" size={12} />忽略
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
          未完成的研判（超时或研判失败）会在总览里要求人工处置：可以重新研判，也可以忽略。
        </div>
      </Card>
    </>
  )
}
