/** 总览：先回答「现在有没有事需要我」，再给健康与最近变化。 */
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Bars, Btn, Card, CardHead, Dot, Empty, Icon, Load, Metric, StageCell, clockTime, ago as timeAgo } from '../ui.tsx'

/** The system's own narration, in one line per event. Kept quiet: it answers "is it doing the right things", nothing more. */
const EVENT_LABEL: Record<string, string> = {
  'trigger.received': '收到触发',
  'eval.started': '开始研判',
  'decision.recorded': '记录决定',
  'ticket.created': '创建工单',
  'ticket.resumed': '恢复工单',
  'ticket.ended': '结束工单',
  'assignment.started': '启动派工',
  'assignment.ended': '结束派工',
  'thread.subscribed': '订阅线程',
  'thread.unsubscribed': '取消订阅',
  'trigger.requeued': '重新排队',
  'policy.changed': '策略变更',
}

const eventDetail = (data: unknown): string => {
  if (!data || typeof data !== 'object') return ''
  const record = data as Record<string, unknown>
  const pick = ['ticketId', 'triggerId', 'threadKey', 'decisionId', 'evalId', 'from']
    .map(key => record[key]).find(value => typeof value === 'string') as string | undefined
  const kind = record.kind ?? record.outcome ?? record.reason
  return [pick ? String(pick).slice(0, 10) : '', kind ? String(kind) : ''].filter(Boolean).join(' · ')
}

export function OverviewPage({ go, reload, state }: PageProps) {
  const overview = useQuery(() => api.overview(), [], 3_000)
  const data = overview.data

  const need = data?.needsPerson.length ?? 0
  const flow = data?.flow ?? { received: 0, filtered: 0, fannedOut: 0, decisions: 0, accepted: 0, ignored: 0, stopped: 0, unavailable: 0 }

  return (
    <>
      <div className="grid cols-4">
        <Metric
          k="待人工处理" tone={need ? 'attention' : undefined} active={need > 0}
          v={need}
          f={need ? `回答 ${data!.byAction.answer} · 验收 ${data!.byAction.review} · 受阻 ${data!.byAction.blocked + data!.byAction.failed}` : '没有工单在等人'}
          onClick={() => go('execution')}
        />
        <Metric
          k="正在执行" v={data ? `${data.load.working + data.load.idle}` : '—'}
          f={data ? `运行 ${data.load.active}/${data.load.max} 槽位 · 排队 ${data.load.working} · 空转 ${data.load.idle}` : ''}
          onClick={() => go('execution')}
        />
        <Metric
          k="24 小时流入" v={flow.received}
          f={`过滤 ${flow.filtered} · 扇出 ${flow.fannedOut} · 研判 ${flow.decisions}`}
          onClick={() => go('trigger')}
        />
        <Metric
          k="系统问题" tone={(data?.problems.length ?? 0) ? 'problem' : undefined}
          v={data?.problems.length ?? 0}
          f={data?.problems.length ? '有部分连续失败三次以上' : '各部分最近一次都成功'}
          onClick={() => go('settings')}
        />
      </div>

      <div className="grid main-side">
        <div className="stack">
        <Card>
          <CardHead
            title="需要你处理"
            hint={need ? '这些工单缺一个人的输入，其它工单不必看' : undefined}
            right={<span className="faint" style={{ fontSize: 11 }}>{need} 条</span>}
          />
          <div className="card-body tight">
            {!data ? <div className="loading">读取中…</div> : null}
            {data && !need ? (
              <Empty title="没有需要你处理的工单" hint="系统正常工作时，这一栏不占空间" />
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
                          ?? (ticket.report?.state === 'ready' ? `结果待验收：${ticket.report.summary.slice(0, 80)}` : null)
                          ?? ticket.deliveryError
                          ?? ticket.report?.summary
                          ?? '等待处理'}
                      </span>
                    </span>
                    <span className="faint nowrap" style={{ fontSize: 11, paddingTop: 4 }}>{ago(ticket.updatedAt)}</span>
                    <Icon name="chevron" size={14} className="faint" />
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </Card>

        <Card>
          <CardHead title="最近变化的工单" right={<Btn size="sm" variant="ghost" onClick={() => go('execution')}>全部工单<Icon name="chevron" size={13} /></Btn>} />
          <div className="card-body tight scroll-x">
            {!data?.recentTickets.length ? <Empty title="还没有工单" hint="一条点名智能体的消息会开始第一个工单" /> : (
              <table className="rows">
                <thead>
                  <tr><th>工单</th><th>阶段</th><th>授权</th><th className="right">更新</th></tr>
                </thead>
                <tbody>
                  {data.recentTickets.map(ticket => (
                    <tr key={ticket.id} className="clickable" onClick={() => go('execution', ticket.id)}>
                      <td>
                        <div className="primary truncate" style={{ maxWidth: 300 }}>{ticket.title}</div>
                        <div className="secondary mono">{ticket.id.slice(0, 10)} · {ticket.rules.join('、') || '—'}</div>
                      </td>
                      <td><StageCell ticket={ticket} /></td>
                      <td><span className="chip line">{ticket.strength === 'explicit' ? '明确' : '推断'}</span></td>
                      <td className="right faint nowrap">{timeAgo(ticket.updatedAt)}</td>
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
            <CardHead title="最近 24 小时" hint="同一窗口的计数与明细一一对应" />
            <div className="card-body">
              <Bars rows={[
                { label: '触发', value: flow.received },
                { label: '被来源过滤', value: flow.filtered, tone: 'grey' },
                { label: '到达工单', value: flow.fannedOut, tone: 'grey' },
                { label: '研判', value: flow.decisions },
                { label: '接单', value: flow.accepted, tone: 'orange' },
                { label: '忽略', value: flow.ignored, tone: 'grey' },
                { label: '未完成', value: flow.unavailable, tone: 'red' },
              ]} />
            </div>
          </Card>

          <Card>
            <CardHead title="最近动作" hint="进程内记录，重启后重新开始" right={
              <span className="faint num" style={{ fontSize: 11 }}>
                {Math.min(7, state?.events.length ?? 0)} / {state?.events.length ?? 0}
              </span>
            } />
            <div className="card-body tight">
              {!state?.events.length ? <Empty title="本次启动后还没有动作" hint="在来源页发一条消息，这里会立刻开始记录" /> : (
                <div className="list">
                  {state.events.slice(0, 7).map((event, index) => (
                    <div key={`${event.at}-${index}`} className="list-row static" style={{ padding: '7px 14px' }}>
                      <span className="faint mono nowrap" style={{ fontSize: 10.5, paddingTop: 2 }}>{clockTime(event.at)}</span>
                      <span className="grow">
                        <span className="title" style={{ fontSize: 12 }}>{EVENT_LABEL[event.type] ?? event.type}</span>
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
                  <span className="faint" style={{ fontSize: 11 }}>worker 槽位</span>
                </span>
                <span className="faint" style={{ fontSize: 11 }}>
                  未结束 {data?.load.open ?? 0} · 空转 {data?.load.idle ?? 0}
                </span>
              </div>
              {data?.failing.length ? (
                <div className="stack tight" style={{ marginTop: 8 }}>
                  <div className="section-title"><h3>回复重试中</h3></div>
                  {data.failing.map(receipt => (
                    <div key={receipt.id} className="row spread" style={{ fontSize: 11.5 }}>
                      <span className="truncate muted">{receipt.thread} · {receipt.text.slice(0, 30)}</span>
                      <span className="chip red">失败 {receipt.failures}</span>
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
          <CardHead title="系统问题" hint="只有连续失败三次以上才出现在这里" />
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
        <span>数据每 3 秒刷新一次；命令以服务端记录为准</span>
        <Btn size="sm" variant="ghost" onClick={() => { overview.reload(); reload() }}>刷新</Btn>
      </div>
      {overview.error ? <div className="empty">{overview.error}</div> : null}
    </>
  )
}
