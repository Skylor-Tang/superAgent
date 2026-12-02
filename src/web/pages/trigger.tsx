/** 触发：线程里的事件、去向与订阅。这是「这条消息最后去哪了」的地方。 */
import { useEffect, useState } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Dot, Empty, Icon, Segmented, clockTime, decisionLabel, fullTime, reasonZh, strengthLabel } from '../ui.tsx'
import type { TriggerRow } from '../types.ts'

/** A Trigger's row combines the event and what the domain did with it, because the second half is the answer. */
function disposition(trigger: TriggerRow): { label: string; tone?: 'teal' | 'orange' | 'amber' | 'red' | 'line' } {
  if (trigger.filtered) return { label: `来源过滤：${trigger.filtered}`, tone: 'red' }
  if (trigger.fanout.length && trigger.owned) return { label: `到达 ${trigger.fanout.length} 个工单 · 由 worker 决定`, tone: 'teal' }
  if (trigger.fanout.length) return { label: `到达 ${trigger.fanout.length} 个工单，同时进入研判`, tone: 'amber' }
  if (trigger.decisionId) return { label: '已研判', tone: 'line' }
  if (trigger.evalId) return { label: '研判中', tone: 'amber' }
  return { label: '排队等待研判', tone: 'line' }
}

export function TriggerPage({ param, go, notify }: PageProps) {
  const [filter, setFilter] = useState<'new' | 'subscribed' | 'evaluating' | 'all'>('new')
  const threads = useQuery(() => api.threads(filter), [filter], 4_000)
  const [selected, setSelected] = useState<string | undefined>(param)

  useEffect(() => { if (param) setSelected(param) }, [param])
  useEffect(() => {
    if (!selected && threads.data?.items[0]) setSelected(threads.data.items[0].key)
  }, [threads.data, selected])

  const detail = useQuery(
    () => selected ? api.thread(selected) : Promise.resolve(undefined), [selected], 3_000)

  return (
    <div className="grid side-main">
      <Card>
        <CardHead
          title="线程"
          hint="一个线程同一时刻只跑一个研判"
          right={<span className="faint" style={{ fontSize: 11 }}>{threads.data?.total ?? 0}</span>}
        />
        <div className="card-body" style={{ paddingBottom: 8 }}>
          <Segmented
            value={filter}
            options={[
              { value: 'new', label: '24h 新增', n: threads.data?.items.length },
              { value: 'subscribed', label: '有订阅' },
              { value: 'evaluating', label: '研判中' },
              { value: 'all', label: '全部' },
            ]}
            onChange={setFilter}
          />
        </div>
        <div className="card-body tight" style={{ maxHeight: '62vh', overflow: 'auto' }}>
          {!threads.data?.items.length ? <Empty title="没有匹配的线程" hint="换个筛选，或在来源页发一条消息" /> : null}
          <div className="list">
            {threads.data?.items.map(thread => (
              <button key={thread.key} className={`list-row ${selected === thread.key ? 'selected' : ''}`} onClick={() => setSelected(thread.key)}>
                <span style={{ paddingTop: 5 }}>
                  <Dot tone={thread.evaluating ? 'observe' : thread.subscriptions ? 'working' : 'idle'} />
                </span>
                <span className="grow">
                  <span className="title">{thread.label}</span>
                  <span className="sub mono" style={{ WebkitLineClamp: 1, whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>{thread.key}</span>
                </span>
                <span className="faint nowrap" style={{ fontSize: 10.5, paddingTop: 3 }}>
                  {thread.subscriptions ? `${thread.subscriptions} 订阅` : '—'}
                </span>
              </button>
            ))}
          </div>
        </div>
      </Card>

      <Card>
        {!detail.data ? (
          <div className="loading">选择左侧一个线程</div>
        ) : (
          <>
            <CardHead
              title={detail.data.label}
              hint={<span className="mono">{detail.data.key}</span>}
              right={
                <span className="row" style={{ gap: 6 }}>
                  {detail.data.evaluating ? <Chip tone="amber">研判中 · {detail.data.evaluating.strength}</Chip> : null}
                  {detail.data.pending.length ? <Chip tone="line">排队 {detail.data.pending.length}</Chip> : null}
                  {detail.data.subscriptions.length
                    ? <Btn size="sm" variant="danger" onClick={async () => {
                      try { await api.unsubscribe(detail.data!.key); detail.reload(); notify('已取消该线程的所有订阅') } catch (error) { notify(String(error), true) }
                    }}>取消订阅</Btn>
                    : null}
                </span>
              }
            />
            <div className="card-body stack">
              {detail.data.subscriptions.length ? (
                <div className="row wrap" style={{ gap: 6 }}>
                  <span className="faint" style={{ fontSize: 11 }}>订阅工单</span>
                  {detail.data.subscriptions.map(ticketId => (
                    <button key={ticketId} className="chip teal" onClick={() => go('execution', ticketId)} style={{ border: 0, cursor: 'pointer' }}>
                      {ticketId.slice(0, 8)}
                    </button>
                  ))}
                  {detail.data.context.length ? <Chip tone="line">仅上下文 {detail.data.context.length}</Chip> : null}
                </div>
              ) : <div className="faint" style={{ fontSize: 11.5 }}>没有工单订阅这个线程：这里的消息只会进入研判。</div>}

              <div className="sep" />
              <div className="timeline">
                {detail.data.triggers.slice().reverse().map(trigger => {
                  const decision = detail.data!.decisions.find(item => item.triggerIds.includes(trigger.id))
                  const state = disposition(trigger)
                  return (
                    <div key={trigger.id} className={`tl-row ${decision ? `kind-${decision.kind}` : ''}`}>
                      <div className="tl-gutter">{clockTime(trigger.at)}</div>
                      <div className="tl-line" />
                      <div className="tl-body">
                        <div className="who">
                          <b style={{ color: 'var(--fg-2)' }}>{trigger.actor}</b>
                          {trigger.human ? ' · 人' : ' · 机器人'}
                          {trigger.addressed ? ` · 点名(${trigger.addressed})` : ''}
                          {' · '}{ago(trigger.at)}
                          <span className="mono" style={{ marginLeft: 8, color: 'var(--fg-faint)' }}>{trigger.id.slice(0, 8)}</span>
                        </div>
                        <div className="text">{trigger.text}</div>
                        <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
                          {!decision ? <Chip tone={state.tone}>{state.label}</Chip> : null}
                          {trigger.context?.length ? <Chip tone="line">仅上下文</Chip> : null}
                          {trigger.handbacks?.map(handback => (
                            <Chip key={handback.ticketId} tone="violet">已退回：{handback.reason}</Chip>
                          ))}
                          {!trigger.filtered && !trigger.evalId && !trigger.fanout.length ? (
                            <Btn size="sm" variant="ghost" onClick={async () => {
                              try {
                                const result = await api.reevaluate(trigger.id)
                                notify(result.queued ? '已重新排队研判' : '该触发已在研判中')
                                detail.reload()
                              } catch (error) { notify(String(error), true) }
                            }}>再次研判</Btn>
                          ) : null}
                        </div>
                        {decision ? (
                          <div className={`tl-note ${decision.kind === 'accept' ? 'decision' : decision.kind === 'unavailable' ? 'err' : 'warn'}`}>
                            <b>{decisionLabel[decision.kind]}</b>
                            {' · '}{strengthLabel(decision.strength)}
                            {' · '}{reasonZh(decision)}
                            {decision.rules.length ? <> {' · '}命中 {decision.rules.join('、')}</> : null}
                            {decision.ticketId ? (
                              <button className="chip teal" style={{ border: 0, marginLeft: 6, cursor: 'pointer' }}
                                onClick={() => go('execution', decision.ticketId!)}>工单 {decision.ticketId.slice(0, 8)}</button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
                {!detail.data.triggers.length ? <Empty title="这个线程还没有触发" /> : null}
              </div>

              {detail.data.decisions.length ? (
                <>
                  <div className="sep" />
                  <div className="section-title"><h3>决定历史</h3><span className="hint">{detail.data.decisions.length} 条</span></div>
                  <div className="history">
                    {detail.data.decisions.slice().reverse().map(decision => (
                      <div key={decision.id} className="h">
                        <span className="mono faint" style={{ width: 62 }}>{clockTime(decision.at)}</span>
                        <Chip tone={decision.kind === 'accept' ? 'teal' : decision.kind === 'stop' ? 'orange' : decision.kind === 'unavailable' ? 'red' : 'line'}>
                          {decisionLabel[decision.kind]}
                        </Chip>
                        <span className="muted truncate" style={{ flex: 1 }}>{reasonZh(decision)}</span>
                        <span className="faint">{strengthLabel(decision.strength)}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
            <div className="card-foot">
              线程的元数据由来源维护：{Object.entries(detail.data.meta).slice(0, 3).map(([key, value]) => `${key}=${String(value)}`).join(' · ')}
            </div>
          </>
        )}
      </Card>
    </div>
  )
}

void fullTime
void Icon

