/** Shared building blocks: one place for the panel's marks, controls and time formatting. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Vars } from './locale.tsx'
import type { MessageKey } from './locales/zh.ts'
import type { Localized, Stage, TicketRow } from './types.ts'

/* ---------------------------------------------------------------- 图标 */

const PATHS: Record<string, string> = {
  overview: 'M3 3h7v7H3zM14 3h7v4h-7zM14 10h7v11h-7zM3 13h7v8H3z',
  source: 'M4 5h16M4 12h16M4 19h10M2 5h.01M2 12h.01M2 19h.01',
  trigger: 'M3 12h4l2-6 3 12 2.5-7 1.5 3h5',
  eval: 'M12 3l2.6 5.6 6.1.8-4.5 4.3 1.1 6-5.3-3-5.3 3 1.1-6L3.3 9.4l6.1-.8z',
  execution: 'M5 4h14v5H5zM5 15h14v5H5zM8 9v6M16 9v6',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.3 1.9l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.9-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.9.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.9 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1A1.7 1.7 0 004.6 9a1.7 1.7 0 00-.3-1.9l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.9.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.9-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.9V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3',
  close: 'M6 6l12 12M18 6L6 18',
  chevron: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  send: 'M4 12l16-8-6 16-2.5-6.5z',
  pause: 'M9 5v14M15 5v14',
  play: 'M7 4l13 8-13 8z',
  stop: 'M6 6h12v12H6z',
  retry: 'M3 12a9 9 0 109-9M3 4v5h5',
  check: 'M4 12.5l5 5L20 6.5',
  alert: 'M12 3l9 16H3zM12 9v5M12 17h.01',
  clock: 'M12 21a9 9 0 100-18 9 9 0 000 18zM12 7v5l3 2',
  link: 'M10 13a5 5 0 007 0l2-2a5 5 0 00-7-7l-1 1M14 11a5 5 0 00-7 0l-2 2a5 5 0 007 7l1-1',
}

export function Icon({ name, size = 16, className }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.overview!} />
    </svg>
  )
}

/* ---------------------------------------------------------------- 容器 */

export function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>
}

export function CardHead({ title, hint, right }: { title: ReactNode; hint?: ReactNode; right?: ReactNode }) {
  return (
    <header className="card-head">
      <h2>{title}</h2>
      {hint ? <span className="hint">{hint}</span> : null}
      <span className="spacer" />
      {right}
    </header>
  )
}

export function Empty({ title, hint }: { title: string; hint?: string }) {
  return <div className="empty"><strong>{title}</strong>{hint}</div>
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return <div className="section-title"><h3>{children}</h3>{hint ? <span className="hint">{hint}</span> : null}</div>
}

/* ---------------------------------------------------------------- 文案 */

export const text = (value: Localized | undefined): string => {
  if (value === undefined) return ''
  return typeof value === 'string' ? value : value.zh
}

const STAGE_LABEL: Record<Stage['stage'], string> = { person: '待人工', working: '运行中', idle: '等待触发', ended: '已结束' }
const ACTION_LABEL: Record<string, string> = {
  answer: '等待回答', review: '等待验收', delivery: '投递失败', blocked: '受阻', failed: '失败', queued: '排队中',
}

export function stageLabel(stage: Stage): string {
  if (stage.stage === 'person' && stage.action) return ACTION_LABEL[stage.action] ?? STAGE_LABEL.person
  return STAGE_LABEL[stage.stage]
}

export function stageTone(stage: Stage): 'person' | 'working' | 'idle' | 'ended' {
  return stage.stage
}

export const decisionLabel: Record<string, string> = { accept: '接单', ignore: '忽略', stop: '停止', unavailable: '未完成' }

/** The system's own narration, one line per event kind. Domain vocabulary, like the labels above. */
/** What kind of thing reached a Ticket, in its own words. */
export const inputLabel = (kind: string): string => ({
  trigger: '触发', 'policy-changed': '策略变更', resumed: '恢复', text: '文本', note: '备注',
}[kind] ?? kind)

export const eventLabel: Record<string, string> = {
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
export const reportLabel: Record<string, string> = {
  progress: '进展', waiting: '等待触发', ready: '就绪', blocked: '受阻', failed: '失败', dropped: '无需处理',
}
export const outcomeLabel: Record<string, string> = {
  completed: '已完成', merged: '已合并', closed: '已关闭', dropped: '无需处理', stopped: '人工停止',
}
/**
 * Reasons are stored as codes so agents, the panel and tests agree on what happened. This map is the panel's wording of
 * them; the server's English text is for prompts and logs, and stands in for a code this map does not know yet.
 */
const REASON_ZH: Record<string, string> = {
  timeout: '研判超时',
  policyChanged: '研判期间策略已变更',
  noAdmissible: '没有可受理的触发',
  startedTicket: '这个触发已经开过工单',
  acceptedBefore: '该触发此前已被受理',
  routed: '已转交给工单',
  explicitRouted: '名单内明确请求，已由主会话转发',
  humanStop: '有人要求停止',
  forwarded: '已转交给该线程上工单的 worker',
  senderNotMember: '发送者不在该来源的名单内',
  retried: '由人重试',
  hostRestarted: '服务重启',
  stopUnknown: '停止目标不存在或已结束',
  stopNotExplicit: '停止需要名单内的人明确提出',
  directionUnsettled: '实现意图或目标方向尚未确定，或仍需产品决策',
  noRuleMatched: '没有命中任何已启用的规则',
  ignoredFromCard: '据卡片直接忽略，未做规则研判',
  observed: '观察模式：本该接单',
  notHuman: '机器事件来自未登记的机器人，或该范围不接收全部消息',
  admissionIgnored: '准入表忽略这条消息',
  noMention: '既没有点名智能体，所在范围也不接收全部消息',
  unknownSource: '来源未配置',
  sourceOff: '来源已停用',
  sourceInvalid: '来源配置无效',
  noSuchRoom: '房间不存在',
  noSuchThread: '线程不存在',
  ownMessage: '来源丢弃了智能体自己的消息',
}

/** The panel's wording of a Decision's reasons, by code, falling back to the recorded text. */
export function reasonZh(row: { reasonCodes: string[]; reason: string }): string {
  if (!row.reasonCodes.length || row.reasonCodes.every(code => code === 'said')) return row.reason
  const parts = row.reasonCodes.flatMap(code => {
    if (code === 'said') return [row.reason]
    const base = REASON_ZH[code]
    if (!base) return []
    if (code === 'observed') {
      const detail = row.reason.match(/[（(]([^）)]+)[）)]\s*$/)?.[1]
      return [detail ? `${base}（${detail}）` : base]
    }
    if (code === 'startedTicket' || code === 'routed') {
      const ticket = row.reason.match(/ticket\s+(\S+)/i)?.[1]
      return [ticket ? `${base} ${ticket.slice(0, 8)}` : base]
    }
    return [base]
  })
  return parts.length ? parts.join('；') : row.reason
}

export const viaLabel: Record<string, string> = {
  addressed: '名单内点名', followup: '线程追问', admission: '准入表', bot: '机器人',
}
export const strengthLabel = (strength: string): string => strength === 'explicit' ? '明确' : '推断'

/** What an admission-table cell grants, in the table's own words. */
export const admissionZh: Record<string, string> = { explicit: '明确请求', inferred: '推断候选', ignore: '忽略' }

/* ---------------------------------------------------------------- 状态显示 */

export function Dot({ tone }: { tone: string }) {
  return <span className={`dot ${tone}`} aria-hidden="true" />
}

export function StageCell({ ticket }: { ticket: Pick<TicketRow, 'stage'> }) {
  return (
    <span className={`stage ${stageTone(ticket.stage)}`}>
      <Dot tone={stageTone(ticket.stage)} />
      {stageLabel(ticket.stage)}
    </span>
  )
}

export function Chip({ tone, children }: { tone?: 'teal' | 'orange' | 'amber' | 'red' | 'violet' | 'line'; children: ReactNode }) {
  return <span className={`chip ${tone ?? ''}`}>{children}</span>
}

/* ---------------------------------------------------------------- 时间 */

const pad = (value: number) => String(value).padStart(2, '0')

/** A short, stable time: the same value in a list and in a detail page. */
/** How long ago something was, in the reader's language. A date older than a week is shown as a date. */
export function ago(iso: string | undefined, t: (key: MessageKey, vars?: Vars) => string): string {
  if (!iso) return '—'
  const then = Date.parse(iso)
  const seconds = Math.round((Date.now() - then) / 1000)
  if (!Number.isFinite(seconds)) return '—'
  if (seconds < 45) return t('time.justNow')
  if (seconds < 90) return t('time.minute')
  if (seconds < 3600) return t('time.minutes', { count: Math.round(seconds / 60) })
  if (seconds < 86400) return t('time.hours', { count: Math.round(seconds / 3600) })
  if (seconds < 86400 * 7) return t('time.days', { count: Math.round(seconds / 86400) })
  const date = new Date(then)
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export const clockTime = (iso: string | undefined): string => {
  if (!iso) return '—'
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '—' : `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export const fullTime = (iso: string | undefined): string => {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/* ---------------------------------------------------------------- 控件 */

export function Btn({ children, onClick, variant, size, disabled, title, type = 'button' }: {
  children: ReactNode; onClick?: () => void; variant?: 'primary' | 'danger' | 'ghost'; size?: 'sm'; disabled?: boolean
  title?: string; type?: 'button' | 'submit'
}) {
  return (
    <button type={type} className={`btn ${variant ?? ''} ${size ?? ''}`} onClick={onClick} disabled={disabled} title={title}>
      {children}
    </button>
  )
}

export function Segmented<T extends string>({ value, options, onChange }: {
  value: T; options: { value: T; label: string; n?: number }[]; onChange: (value: T) => void
}) {
  return (
    <fieldset className="segmented">
      {options.map(option => (
        <button key={option.value} type="button" aria-pressed={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}
          {option.n === undefined ? null : <span className="n num">{option.n}</span>}
        </button>
      ))}
    </fieldset>
  )
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (value: boolean) => void; label: string }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} aria-label={label} />
      <span className="track" />
      <span>{label}</span>
    </label>
  )
}

export function Metric({ k, v, f, tone, active, onClick }: {
  k: string; v: ReactNode; f?: ReactNode; tone?: 'attention' | 'problem'; active?: boolean; onClick?: () => void
}) {
  return (
    <button type="button" className={`metric ${tone ?? ''} ${active ? 'active' : ''}`} onClick={onClick}>
      <span className="k">{k}</span>
      <span className="v">{v}</span>
      {f ? <span className="f">{f}</span> : null}
    </button>
  )
}

/** A destructive action asks once, in place, in words that name the object. */
export function Confirm({ open, title, body, confirmLabel, onConfirm, onCancel, danger }: {
  open: boolean; title: string; body: string; confirmLabel: string; onConfirm: () => void; onCancel: () => void; danger?: boolean
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onCancel() }
    // A click outside closes it, without turning the backdrop into a control: what is under it is not one either.
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) onCancel() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown) }
  }, [open, onCancel])
  if (!open) return null
  return (
    <>
      <div className="scrim" aria-hidden="true" />
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <h3>{title}</h3>
        <p>{body}</p>
        <div className="row">
          <Btn onClick={onCancel}>取消</Btn>
          <Btn variant={danger ? 'danger' : 'primary'} onClick={onConfirm}>{confirmLabel}</Btn>
        </div>
      </div>
    </>
  )
}

/** A side panel for one object, so a list keeps its place and its filters while the detail is read. */
export function Drawer({ open, title, sub, onClose, actions, children }: {
  open: boolean; title: ReactNode; sub?: ReactNode; onClose: () => void; actions?: ReactNode; children: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) onClose() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    ref.current?.focus()
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('mousedown', onDown) }
  }, [open, onClose])
  if (!open) return null
  return (
    <>
      <div className="scrim" aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : '详情'} tabIndex={-1} ref={ref}>
        <header className="drawer-head">
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2>{title}</h2>
            {sub ? <div className="sub">{sub}</div> : null}
          </div>
          {actions ? <div className="drawer-actions">{actions}</div> : null}
          <Btn variant="ghost" size="sm" onClick={onClose} title="关闭"><Icon name="close" size={14} /></Btn>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  )
}

/** A tiny bar list: a number whose meaning is the comparison, not the digit. */
export function Bars({ rows }: { rows: { label: string; value: number; tone?: string }[] }) {
  const max = Math.max(1, ...rows.map(row => row.value))
  return (
    <div className="bars">
      {rows.map(row => (
        <div className="bar-row" key={row.label}>
          <span className="muted truncate">{row.label}</span>
          <span className="bar-track"><span className={`bar-fill ${row.tone ?? ''}`} style={{ width: `${Math.round((row.value / max) * 100)}%` }} /></span>
          <span className="num" style={{ textAlign: 'right' }}>{row.value}</span>
        </div>
      ))}
    </div>
  )
}

export function Load({ active, max }: { active: number; max: number }) {
  return (
    <div className="load">
      <span className="segs">
        {Array.from({ length: max }, (_, index) => <span key={index} className={`seg ${index < active ? 'on' : ''}`} />)}
      </span>
      <span className="muted num">{active}/{max}</span>
    </div>
  )
}

/** Long message text, kept readable: paragraphs preserved, long tokens broken. */
export function Prose({ children }: { children: string }) {
  return <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.6 }}>{children}</div>
}

/** A controlled number/text input that reports only valid values, so the save bar can say "no changes" honestly. */
export function useDraft<T>(initial: T) {
  const [value, setValue] = useState<T>(initial)
  const [original, setOriginal] = useState<T>(initial)
  const dirty = JSON.stringify(value) !== JSON.stringify(original)
  const reset = (next: T) => { setValue(next); setOriginal(next) }
  return { value, setValue, dirty, reset, original }
}

export function ScrollHint() {
  return <div className="faint" style={{ fontSize: 11 }}>滚动查看更多</div>
}
