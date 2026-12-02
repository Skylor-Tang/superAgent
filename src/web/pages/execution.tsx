/** 执行：工单的阶段、授权与动作。一个工单的全部事实在这一页读得完。 */
import { useEffect, useState, type ReactNode } from 'react'
import { api, useQuery } from '../api.ts'
import type { PageProps } from '../page.ts'
import { ago, Btn, Card, CardHead, Chip, Confirm, Drawer, Empty, Icon, Load, Metric, Prose, Segmented, StageCell,
  clockTime, decisionLabel, fullTime, outcomeLabel, reasonZh, reportLabel, stageLabel, viaLabel } from '../ui.tsx'
import type { TicketDetail, TicketRow } from '../types.ts'

const FILTERS = [
  { value: 'open', label: '未结束' },
  { value: 'person', label: '待人工' },
  { value: 'pending', label: '排队中' },
  { value: 'working', label: '运行中' },
  { value: 'waiting', label: '等待触发' },
  { value: 'ended', label: '已结束' },
] as const

type Filter = (typeof FILTERS)[number]['value']

export function ExecutionPage({ param, go, notify, state }: PageProps) {
  const [filter, setFilter] = useState<Filter>('open')
  const [paused, setPaused] = useState<boolean | undefined>(state?.paused)
  const [confirmStop, setConfirmStop] = useState(false)
  const tickets = useQuery(() => api.tickets(filter), [filter], 3_000)
  const open = useQuery(() => api.tickets('open'), [], 3_000)
  const ended = useQuery(() => api.tickets('ended'), [], 5_000)
  const count = (predicate: (row: TicketRow) => boolean) => open.data?.items.filter(predicate).length ?? 0
  const counts = {
    person: count(row => row.stage.stage === 'person'),
    queued: count(row => row.stage.stage === 'working' && row.stage.action === 'queued'),
    working: count(row => row.stage.stage === 'working' && row.stage.action !== 'queued'),
    idle: count(row => row.stage.stage === 'idle'),
  }
  const [selected, setSelected] = useState<string | undefined>(param)

  useEffect(() => { if (param) setSelected(param) }, [param])
  useEffect(() => { if (paused === undefined && state) setPaused(state.paused) }, [state, paused])

  const detail = useQuery(() => selected ? api.ticket(selected) : Promise.resolve(undefined), [selected], 2_500)

  const act = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run()
      notify(label)
      detail.reload()
      tickets.reload()
    } catch (error) {
      notify(error instanceof Error ? error.message : '操作失败', true)
    }
  }

  const togglePause = async () => {
    const next = !(paused ?? false)
    try {
      await api.pause(next)
      setPaused(next)
      notify(next ? '已暂停：停止派工、评估与回复，仍继续记录触发' : '已恢复处理')
    } catch (error) {
      notify(error instanceof Error ? error.message : '操作失败', true)
    }
  }

  return (
    <>
      <div className="grid cols-4">
        <Metric k="待人工处理" tone={counts.person ? 'attention' : undefined} active={filter === 'person'} v={counts.person}
          f="缺少一个人的输入" onClick={() => setFilter('person')} />
        <Metric k="排队中" active={filter === 'pending'} v={counts.queued} f="等待可用的 worker 槽位" onClick={() => setFilter('pending')} />
        <Metric k="运行中" active={filter === 'working'} v={counts.working} f="worker 正在处理" onClick={() => setFilter('working')} />
        <Metric k="已结束" active={filter === 'ended'} v={ended.data?.items.length ?? 0} f="含人工停止与无需处理" onClick={() => setFilter('ended')} />
      </div>

      <Card>
        <div className="card-head" style={{ borderBottom: 0 }}>
          <h2>处理控制</h2>
          <span className="hint">暂停不打断正在执行的回合；恢复后按当时的策略重新校验</span>
          <span className="spacer" />
          <span className="row" style={{ gap: 10 }}>
            <Load active={state?.workers.active ?? 0} max={state?.workers.max ?? 1} />
            <Btn size="sm" variant={paused ? 'primary' : 'danger'} onClick={() => void togglePause()}>
              <Icon name={paused ? 'play' : 'pause'} size={13} />{paused ? '恢复处理' : '暂停处理'}
            </Btn>
          </span>
        </div>
      </Card>

      <Card>
        <CardHead
          title="工单"
          hint="阶段自上而下判定，第一行匹配即成立"
          right={
            <Segmented
              value={filter}
              options={FILTERS.map(item => ({ ...item }))}
              onChange={value => { setFilter(value); setSelected(undefined) }}
            />
          }
        />
        <div className="card-body tight scroll-x">
          {!tickets.data?.items.length ? (
            <Empty title="这个筛选下没有工单" hint="在来源页发一条点名智能体的请求" />
          ) : (
            <table className="rows">
              <thead>
                <tr>
                  <th>工单</th>
                  <th style={{ width: 116 }}>阶段</th>
                  <th style={{ width: 74 }}>授权</th>
                  <th style={{ width: 150 }}>规则</th>
                  <th style={{ width: 170 }}>线程</th>
                  <th className="right" style={{ width: 72 }}>更新</th>
                </tr>
              </thead>
              <tbody>
                {tickets.data.items.map((ticket: TicketRow) => (
                  <tr key={ticket.id} className={`clickable ${selected === ticket.id ? 'selected' : ''}`} onClick={() => setSelected(ticket.id)}>
                    <td>
                      <div className="primary truncate" style={{ maxWidth: 420 }}>{ticket.title}</div>
                      <div className="secondary">
                        <span className="mono">{ticket.id.slice(0, 8)}</span>
                        {ticket.ended ? ` · ${outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome}` : ''}
                        {ticket.report ? ` · ${reportLabel[ticket.report.state] ?? ticket.report.state}` : ''}
                      </div>
                    </td>
                    <td><StageCell ticket={ticket} /></td>
                    <td><span className="chip line">{ticket.strength === 'explicit' ? '明确' : '推断'}</span></td>
                    <td className="secondary truncate" style={{ maxWidth: 150 }}>{ticket.rules.join('、') || '—'}</td>
                    <td>
                      {ticket.thread ? (
                        <button className="chip line" style={{ border: 0, cursor: 'pointer' }} onClick={event => { event.stopPropagation(); go('trigger', ticket.thread!) }}>
                          {ticket.thread}
                        </button>
                      ) : <span className="faint">—</span>}
                    </td>
                    <td className="right faint nowrap">{ago(ticket.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Card>
        <CardHead title="最近结束" hint="工单为什么结束，比它什么时候结束更重要" right={
          <span className="faint" style={{ fontSize: 11 }}>{ended.data?.items.length ?? 0} 条</span>
        } />
        <div className="card-body tight scroll-x">
          {!ended.data?.items.length ? <Empty title="还没有结束的工单" /> : (
            <table className="rows">
              <thead>
                <tr>
                  <th>工单</th>
                  <th style={{ width: 96 }}>结果</th>
                  <th style={{ width: 96 }}>结束方</th>
                  <th style={{ width: 120 }}>最后报告</th>
                  <th className="right" style={{ width: 76 }}>结束于</th>
                </tr>
              </thead>
              <tbody>
                {ended.data.items.slice(0, 8).map(ticket => (
                  <tr key={ticket.id} className="clickable" onClick={() => setSelected(ticket.id)}>
                    <td>
                      <div className="primary truncate" style={{ maxWidth: 420 }}>{ticket.title}</div>
                      <div className="secondary mono">{ticket.id.slice(0, 8)}{ticket.ended?.reason ? ` · ${ticket.ended.reason}` : ''}</div>
                    </td>
                    <td><Chip tone={ticket.ended?.outcome === 'completed' || ticket.ended?.outcome === 'merged' ? 'teal' : ticket.ended?.outcome === 'stopped' ? 'orange' : 'line'}>
                      {outcomeLabel[ticket.ended?.outcome ?? ''] ?? ticket.ended?.outcome}
                    </Chip></td>
                    <td className="secondary">{ticket.ended?.by === 'human' ? '人' : '执行器'}</td>
                    <td className="secondary">{ticket.report ? (reportLabel[ticket.report.state] ?? ticket.report.state) : '—'}</td>
                    <td className="right faint nowrap">{ago(ticket.ended?.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>

      <Drawer
        open={!!detail.data}
        title={detail.data?.title ?? '工单'}
        sub={detail.data ? <span className="row" style={{ gap: 8 }}><StageCell ticket={detail.data} />
          <span className="mono">{detail.data.id.slice(0, 10)}</span>
          <span>·</span><span>{viaLabel[detail.data.via] ?? detail.data.via}</span></span> : undefined}
        onClose={() => { setSelected(undefined); window.location.hash = '#/execution' }}
        actions={detail.data ? (
          <>
            {detail.data.canRetry ? (
              <Btn size="sm" variant="primary" onClick={() => void act('已重试：新的派工已启动', () => api.retry(detail.data!.id))}>
                <Icon name="retry" size={12} />重试
              </Btn>
            ) : null}
            {detail.data.follows.filter(follow => !follow.closed).length ? (
              <Btn size="sm" variant="primary" onClick={() => void act('已验收：工单随线程关闭而结束', () => api.closeThread(detail.data!.follows.find(f => !f.closed)!.thread, 'merged'))}>
                <Icon name="check" size={12} />验收通过
              </Btn>
            ) : null}
            {detail.data.mayRequestStatus ? (
              <Btn size="sm" onClick={() => void act('已向 worker 请求状态', () => api.status(detail.data!.id))}>请求状态</Btn>
            ) : null}
            {!detail.data.ended ? (
              <Btn size="sm" variant="danger" onClick={() => setConfirmStop(true)}><Icon name="stop" size={12} />停止</Btn>
            ) : null}
          </>
        ) : undefined}
      >
        {detail.data ? <TicketDetailView ticket={detail.data} notify={notify} onChanged={() => { detail.reload(); tickets.reload() }} /> : null}
      </Drawer>

      <Confirm
        open={confirmStop}
        danger
        title="停止这个工单？"
        body="停止会撤回它的授权（Mandate）：工单结束并停止接收任何消息，之后的工作需要新的接单。"
        confirmLabel="停止工单"
        onCancel={() => setConfirmStop(false)}
        onConfirm={() => { setConfirmStop(false); void act('已停止，授权已撤回', () => api.stop(detail.data!.id, '面板停止')) }}
      />
    </>
  )
}

/** One fact in a Ticket's story: when it happened, what it was, and what it said. */
interface Step { at: string; kind?: string; who: ReactNode; text?: string; extras?: ReactNode }

/**
 * A Ticket's story, from its Trigger to its end, in the order it happened.
 *
 * Every fact is one the store already holds: the Trigger it came from, the Decision that accepted it, each Assignment's
 * start and end and report, every Input with how far it got, and why the Ticket ended. Nothing here is inferred.
 */
function storyOf(ticket: TicketDetail): Step[] {
  const story: Step[] = [{
    at: ticket.origin.at, kind: 'trigger',
    who: <>触发 · <b style={{ color: 'var(--fg-2)' }}>{ticket.origin.actor}</b>@{ticket.origin.source}
      {ticket.origin.thread ? ` · ${ticket.origin.thread}` : ''}</>,
    text: ticket.origin.text,
  }]
  if (ticket.decision) {
    const decision = ticket.decision
    story.push({
      at: decision.at, kind: decision.kind,
      who: <>决定 · {decisionLabel[decision.kind] ?? decision.kind}
        {decision.rules.length ? ` · 命中规则 ${decision.rules.join('、')}` : ''}</>,
      text: reasonZh(decision),
    })
  }
  for (const assignment of ticket.assignments.slice().reverse()) {
    story.push({ at: assignment.createdAt, kind: 'assignment', who: '派工 · 创建' })
    if (assignment.startedAt) story.push({ at: assignment.startedAt, kind: 'assignment', who: 'worker 开始这一轮' })
    if (assignment.report) {
      story.push({
        at: assignment.report.at, kind: `report-${assignment.report.state}`,
        who: `报告 · ${reportLabel[assignment.report.state] ?? assignment.report.state}`,
        text: assignment.report.summary,
      })
    }
    if (assignment.endedAt) {
      story.push({ at: assignment.endedAt, kind: 'assignment', who: `本轮结束${assignment.endedReason ? ` · ${assignment.endedReason}` : ''}` })
    }
  }
  for (const input of ticket.inputs) {
    story.push({
      at: input.at, kind: 'input',
      who: <>输入 · {labelForInput(input.kind)}{input.human ? ' · 人' : ''}{input.context ? ' · 仅上下文' : ''}
        {input.undelivered ? ' · 待投递' : ''}{input.readAt === null ? ' · 已投递未读' : ''}{input.readAt ? ' · 已读' : ''}</>,
      text: input.text,
      extras: (
        <>
          {input.note ? <div className="tl-note">路由备注：{input.note}</div> : null}
          {input.kind === 'policy-changed' ? (
            <div className="tl-note warn">
              策略从 {(input.from ?? '').slice(0, 6)} 变为 {(input.to ?? '').slice(0, 6)}
              {input.effect?.rules?.length ? `：规则${input.effect.rules.map(rule => `${rule.name}(${rule.change === 'disabled' ? '已停用' : '已修改'})`).join('、')}` : ''}
              {input.effect?.proactive === false ? '；推断类工作不再被接单' : ''}
              {input.effect?.requesterAllowed === false ? '；发起人已无权限' : ''}
            </div>
          ) : null}
        </>
      ),
    })
  }
  if (ticket.ended) {
    story.push({
      at: ticket.ended.at, kind: `end-${ticket.ended.outcome}`,
      who: `结束 · ${outcomeLabel[ticket.ended.outcome] ?? ticket.ended.outcome} · 由${ticket.ended.by === 'human' ? '人' : '执行器'}`,
      text: ticket.ended.reason,
    })
  }
  return story.sort((a, b) => a.at.localeCompare(b.at))
}

function TicketDetailView({ ticket, notify, onChanged }: {
  ticket: TicketDetail; notify: (text: string, error?: boolean) => void; onChanged: () => void
}) {
  const [note, setNote] = useState('')
  const report = ticket.assignments.find(assignment => assignment.report)?.report
  const story = storyOf(ticket)
  const actSlot = async (thread: string) => {
    try { await api.closeThread(thread, 'closed'); notify('线程已关闭'); onChanged() } catch (error) { notify(String(error), true) }
  }

  return (
    <>
      {ticket.stage.stage === 'person' ? (
        <div className="tl-note warn">
          <b>{stageLabel(ticket.stage)}</b>
          {' · '}
          {ticket.question ?? (ticket.report?.state === 'ready' ? ticket.report.summary : ticket.deliveryError ?? ticket.report?.summary ?? '等待人工')}
        </div>
      ) : null}

      <div className="section-title"><h3>授权</h3><span className="hint">工单凭什么可以做、能做到哪</span></div>
      <div className="defs">
        <dt>受理方式</dt><dd>{viaLabel[ticket.mandate.basis.via] ?? ticket.mandate.basis.via}
          {ticket.mandate.basis.addressed ? ` · ${ticket.mandate.basis.addressed}` : ''}
          {ticket.mandate.basis.cell ? ` · 单元格 ${ticket.mandate.basis.cell}` : ''}
          {ticket.mandate.basis.row ? ` · 范围 ${ticket.mandate.basis.row}` : ''}
        </dd>
        <dt>强度</dt><dd>{ticket.mandate.strength === 'explicit' ? '明确（名单内点名的请求）' : '推断（按规则产生）'}</dd>
        <dt>范围</dt><dd><Prose>{ticket.mandate.scope}</Prose></dd>
        <dt>命中规则</dt><dd>{ticket.mandate.basis.rules?.length ? ticket.mandate.basis.rules.join('、') : '—'}</dd>
        <dt>策略版本</dt><dd className="mono">{ticket.mandate.policyVersion}</dd>
        <dt>发起人</dt><dd>{ticket.mandate.actor.id} <span className="faint">@{ticket.mandate.actor.source}</span></dd>
        <dt>原消息</dt><dd><Prose>{ticket.origin.text}</Prose></dd>
        {ticket.decision ? (
          <>
            <dt>决定</dt>
            <dd>
              <Chip tone={ticket.decision.kind === 'accept' ? 'teal' : 'line'}>{decisionLabel[ticket.decision.kind]}</Chip>
              <span className="muted" style={{ marginLeft: 6 }}>{reasonZh(ticket.decision)}</span>
            </dd>
          </>
        ) : null}
        {ticket.execution ? (
          <>
            <dt>目录</dt><dd className="mono" style={{ fontSize: 11 }}>{ticket.execution.directory}</dd>
          </>
        ) : null}
      </div>

      {ticket.follows.length ? (
        <>
          <div className="section-title"><h3>跟随的线程</h3><span className="hint">相当于它的结果（验收话题 / PR）</span></div>
          <div className="stack tight">
            {ticket.follows.map(follow => (
              <div className="row spread rule" key={follow.thread} style={{ gap: 8 }}>
                <span className="mono" style={{ fontSize: 11.5 }}>{follow.thread}</span>
                <span className="row" style={{ gap: 6 }}>
                  {follow.own ? <Chip tone="line">工单创建的</Chip> : null}
                  {follow.closed
                    ? <Chip tone="teal">{follow.closed.outcome === 'merged' ? '已合并' : '已关闭'}</Chip>
                    : <>
                      <Chip tone="amber">等待验收</Chip>
                      <Btn size="sm" onClick={() => void actSlot(follow.thread)}>关闭</Btn>
                    </>}
                </span>
              </div>
            ))}
          </div>
        </>
      ) : null}

      <div className="section-title"><h3>来龙去脉</h3><span className="hint">触发 → 决定 → 派工 → 报告 → 结束，按时间</span></div>
      <div className="timeline">
        {story.length ? story.map((step, index) => (
          <div key={`${step.at}-${index}`} className={`tl-row ${step.kind ? `kind-${step.kind}` : ''}`}>
            <div className="tl-gutter">{clockTime(step.at)}</div>
            <div className="tl-line" />
            <div className="tl-body" style={{ paddingBottom: 10 }}>
              <div className="who">{step.who}</div>
              {step.text ? <div className="text">{step.text}</div> : null}
              {step.extras}
            </div>
          </div>
        )) : <Empty title="还没有发生什么" />}
      </div>

      <div className="section-title"><h3>派工与报告</h3><span className="hint">一个工单先后可以有多次派工</span></div>
      <div className="stack tight">
        {ticket.assignments.map(assignment => (
          <div key={assignment.id} className="rule" style={{ gap: 6 }}>
            <div className="head">
              <Chip tone={assignment.live ? 'teal' : 'line'}>{assignment.state === 'running' ? '执行中' : assignment.state === 'pending' ? '待启动' : '已结束'}</Chip>
              <span className="mono faint" style={{ fontSize: 10.5 }}>{assignment.id.slice(0, 10)}</span>
              <span className="spacer" />
              {assignment.report ? <Chip tone={assignment.report.state === 'ready' ? 'teal' : assignment.report.state === 'failed' || assignment.report.state === 'blocked' ? 'orange' : 'line'}>
                {reportLabel[assignment.report.state] ?? assignment.report.state}
              </Chip> : null}
            </div>
            {assignment.report ? <Prose>{assignment.report.summary}</Prose> : <span className="faint" style={{ fontSize: 11.5 }}>还没有报告</span>}
            <div className="faint" style={{ fontSize: 10.5 }}>
              创建 {fullTime(assignment.createdAt)}
              {assignment.startedAt ? ` · 启动 ${clockTime(assignment.startedAt)}` : ''}
              {assignment.endedAt ? ` · 结束 ${clockTime(assignment.endedAt)}${assignment.endedReason ? `（${assignment.endedReason}）` : ''}` : ''}
            </div>
          </div>
        ))}
        {!ticket.assignments.length ? <Empty title="还没有派工" /> : null}
      </div>

      <div className="section-title"><h3>给 worker 的一句话</h3><span className="hint">作为上下文输入，不授予任何权限</span></div>
      <div className="field">
        <textarea value={note} onChange={event => setNote(event.target.value)} placeholder="例如：另一个工单发现同一处的样式问题，参考它的结论。" />
        <div className="row">
          <Btn size="sm" disabled={!note.trim() || !!ticket.ended} onClick={async () => {
            try { await api.note(ticket.id, note.trim()); setNote(''); notify('已作为上下文发送'); onChanged() } catch (error) { notify(String(error), true) }
          }}>发送备注</Btn>
          {report?.state === 'ready' ? (
            <Btn size="sm" onClick={async () => {
              try { await api.reply(ticket.id, `结果：${report.summary}`); notify('已回复到原对话') } catch (error) { notify(String(error), true) }
            }}>把结果回复到原对话</Btn>
          ) : null}
        </div>
      </div>
    </>
  )
}

const labelForInput = (kind: string): string => ({
  trigger: '触发', 'policy-changed': '策略变更', resumed: '恢复', text: '文本', note: '备注',
}[kind] ?? kind)

void Card
