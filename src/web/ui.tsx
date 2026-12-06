/** Shared building blocks: one place for the panel's marks, controls and time formatting. */
import { useEffect, useRef, type ReactNode } from 'react'
import { useLocale, type Lang, type Vars } from './locale.tsx'
import type { MessageKey } from './locales/zh.ts'
import type { Stage, TicketRow } from './types.ts'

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
  copy: 'M9 9h11v11H9zM4 15H3V4h11v1',
  globe: 'M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3c2.4 2.6 3.6 5.6 3.6 9s-1.2 6.4-3.6 9m0-18c-2.4 2.6-3.6 5.6-3.6 9s1.2 6.4 3.6 9',
  help: 'M12 21a9 9 0 100-18 9 9 0 000 18zM9.5 9a2.5 2.5 0 115 0c0 1.5-2.5 1.8-2.5 3.5M12 17h.01',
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

export function Card({ children, className = '', id }: { children: ReactNode; className?: string; id?: string }) {
  return <section id={id} className={`card ${className}`}>{children}</section>
}

export function CardHead({ title, hint, right }: { title: ReactNode; hint?: ReactNode; right?: ReactNode }) {
  return (
    <header className="card-head">
      <h2>{title}</h2>
      {hint ? <span className="hint" title={typeof hint === 'string' ? hint : undefined}>{hint}</span> : null}
      <span className="spacer" />
      {right ? <div className="card-head-right">{right}</div> : null}
    </header>
  )
}

export function Empty({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {hint}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  )
}

/** A failed read is recoverable in place: name the failure and offer the one action that helps. */
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useLocale()
  return (
    <div className="empty">
      <strong>{t('loadFailed')}</strong>
      <div style={{ margin: '4px 0 10px' }}>{message}</div>
      <Btn size="sm" onClick={onRetry}>{t('retry')}</Btn>
    </div>
  )
}

export function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return <div className="section-title"><h3>{children}</h3>{hint ? <span className="hint">{hint}</span> : null}</div>
}

/* ---------------------------------------------------------------- 文案 */

/*
 * The domain glossary: stages, decisions, reasons and event kinds are the system's own concepts, not page copy. Keeping
 * both languages here means an English reader sees "Accepted" and "Awaiting review", not a Chinese island in the page.
 */
type DomainTerms = {
  stage: Record<Stage['stage'], string>
  action: Record<string, string>
  decision: Record<string, string>
  strength: Record<string, string>
  via: Record<string, string>
  outcome: Record<string, string>
  report: Record<string, string>
  input: Record<string, string>
  admission: Record<string, string>
  event: Record<string, string>
  reason: Record<string, string>
}

const DOMAIN: Record<Lang, DomainTerms> = {
  zh: {
    stage: { person: '待人工', working: '运行中', idle: '等待触发', ended: '已结束' },
    action: { answer: '等待回答', review: '等待验收', delivery: '投递失败', blocked: '受阻', failed: '失败', queued: '排队中' },
    decision: { accept: '接单', ignore: '忽略', stop: '停止', unavailable: '未完成' },
    strength: { explicit: '明确', inferred: '推断' },
    via: { addressed: '名单内点名', followup: '线程追问', admission: '准入表', bot: '机器人' },
    outcome: { completed: '已完成', merged: '已合并', closed: '已关闭', dropped: '无需处理', stopped: '人工停止' },
    report: { progress: '进展', waiting: '等待触发', ready: '就绪', blocked: '受阻', failed: '失败', dropped: '无需处理' },
    input: { trigger: '触发', 'policy-changed': '策略变更', resumed: '恢复', text: '文本', note: '备注', answer: '回答' },
    admission: { explicit: '明确请求', inferred: '推断候选', ignore: '忽略' },
    event: {
      'trigger.received': '收到触发', 'eval.started': '开始研判', 'decision.recorded': '记录决定',
      'ticket.created': '创建工单', 'ticket.resumed': '恢复工单', 'ticket.ended': '结束工单',
      'assignment.started': '启动派工', 'assignment.ended': '结束派工', 'thread.subscribed': '订阅线程',
      'thread.unsubscribed': '取消订阅', 'trigger.requeued': '重新排队', 'policy.changed': '策略变更',
    },
    reason: {
      timeout: '研判超时', policyChanged: '研判期间策略已变更', noAdmissible: '没有可受理的触发',
      startedTicket: '这个触发已经开过工单', acceptedBefore: '该触发此前已被受理', routed: '已转交给工单',
      explicitRouted: '名单内明确请求，已由主会话转发', humanStop: '有人要求停止', forwarded: '已转交给该线程上工单的 worker',
      senderNotMember: '发送者不在该来源的名单内', retried: '由人重试', hostRestarted: '服务重启',
      stopUnknown: '停止目标不存在或已结束', stopNotExplicit: '停止需要名单内的人明确提出',
      directionUnsettled: '实现意图或目标方向尚未确定，或仍需产品决策', noRuleMatched: '没有命中任何已启用的规则',
      ignoredFromCard: '据卡片直接忽略，未做规则研判', observed: '观察模式：本该接单',
      notHuman: '机器事件来自未登记的机器人，或该范围不接收全部消息', admissionIgnored: '准入表忽略这条消息',
      noMention: '既没有点名智能体，所在范围也不接收全部消息', unknownSource: '来源未配置', sourceOff: '来源已停用',
      sourceInvalid: '来源配置无效', noSuchRoom: '房间不存在', noSuchThread: '线程不存在', ownMessage: '来源丢弃了智能体自己的消息',
    },
  },
  en: {
    stage: { person: 'Needs a person', working: 'Running', idle: 'Waiting for a trigger', ended: 'Ended' },
    action: { answer: 'Waiting for an answer', review: 'Awaiting review', delivery: 'Delivery failed', blocked: 'Blocked', failed: 'Failed', queued: 'Queued' },
    decision: { accept: 'Accepted', ignore: 'Ignored', stop: 'Stopped', unavailable: 'Unavailable' },
    strength: { explicit: 'Explicit', inferred: 'Inferred' },
    via: { addressed: 'Named in list', followup: 'Thread follow-up', admission: 'Admission table', bot: 'Bot' },
    outcome: { completed: 'Completed', merged: 'Merged', closed: 'Closed', dropped: 'Nothing to do', stopped: 'Stopped by a person' },
    report: { progress: 'Progress', waiting: 'Waiting', ready: 'Ready', blocked: 'Blocked', failed: 'Failed', dropped: 'Nothing to do' },
    input: { trigger: 'Trigger', 'policy-changed': 'Policy change', resumed: 'Resumed', text: 'Text', note: 'Note', answer: 'Answer' },
    admission: { explicit: 'Explicit request', inferred: 'Inferred candidate', ignore: 'Ignore' },
    event: {
      'trigger.received': 'Trigger received', 'eval.started': 'Judging started', 'decision.recorded': 'Decision recorded',
      'ticket.created': 'Ticket created', 'ticket.resumed': 'Ticket resumed', 'ticket.ended': 'Ticket ended',
      'assignment.started': 'Assignment started', 'assignment.ended': 'Assignment ended', 'thread.subscribed': 'Thread subscribed',
      'thread.unsubscribed': 'Thread unsubscribed', 'trigger.requeued': 'Trigger requeued', 'policy.changed': 'Policy changed',
    },
    reason: {
      timeout: 'Judging timed out', policyChanged: 'Policy changed while judging', noAdmissible: 'No admissible trigger',
      startedTicket: 'This trigger already started a ticket', acceptedBefore: 'This trigger was accepted before', routed: 'Routed to a ticket',
      explicitRouted: 'An explicit request from the list, forwarded by the main session', humanStop: 'A person asked to stop',
      forwarded: 'Forwarded to the ticket worker on this thread', senderNotMember: 'The sender is not on this source list',
      retried: 'Retried by a person', hostRestarted: 'The service restarted', stopUnknown: 'The stop target is gone or already ended',
      stopNotExplicit: 'Stopping needs an explicit request from a listed person',
      directionUnsettled: 'The implementation intent or target is not settled, or still needs a product decision',
      noRuleMatched: 'No enabled rule matched', ignoredFromCard: 'Ignored from the card without a rule assessment',
      observed: 'Observed: would have accepted', notHuman: 'A machine event from an unlisted bot, or a scope that does not read everything',
      admissionIgnored: 'The admission table ignores this message', noMention: 'It neither names the agent nor sits in a scope that reads everything',
      unknownSource: 'The source is not configured', sourceOff: 'The source is off', sourceInvalid: 'The source configuration is invalid',
      noSuchRoom: 'The room does not exist', noSuchThread: 'The thread does not exist', ownMessage: "The source dropped the agent's own message",
    },
  },
}

export interface Domain {
  stageLabel(stage: Stage): string
  decisionLabel: Record<string, string>
  strengthLabel: (strength: string) => string
  viaLabel: Record<string, string>
  outcomeLabel: Record<string, string>
  reportLabel: Record<string, string>
  inputLabel: (kind: string) => string
  eventLabel: Record<string, string>
  admissionLabel: Record<string, string>
  reasonText(row: { reasonCodes: string[]; reason: string }): string
}

/** Domain words for the current interface language. Components call this once; plain data stays plain. */
export function useDomain(): Domain {
  const { lang } = useLocale()
  const terms = DOMAIN[lang]
  const punct = lang === 'zh' ? { join: '；', open: '（', close: '）' } : { join: '; ', open: ' (', close: ')' }
  // The built-in judge writes prose, not a code. It is deliberately the only free-text producer; word its fixed
  // sentence in English too instead of leaving Chinese copy in an English panel.
  const heuristic = (reason: string): string => {
    if (lang !== 'en' || !reason.startsWith('启发式判定：')) return reason
    const implementation = reason.includes('存在实现意图') ? 'implementation intent found' : 'no implementation intent'
    const target = reason.includes('目标明确') ? 'target is specified'
      : reason.includes('可依既有标准恢复') ? 'target is recoverable from existing standards' : 'target is undetermined'
    return `Heuristic: ${implementation}; ${target}${reason.includes('需要设计决策') ? '; design decision required' : ''}`
  }
  const text = (row: { reasonCodes: string[]; reason: string }): string => {
    if (lang === 'en' && row.reason.startsWith('启发式判定：')) return heuristic(row.reason)
    if (!row.reasonCodes.length || row.reasonCodes.every(code => code === 'said')) return row.reason
    const parts = row.reasonCodes.flatMap(code => {
      if (code === 'said') return [row.reason]
      const base = terms.reason[code]
      if (!base) return []
      if (code === 'observed') {
        const detail = row.reason.match(/[（(]([^）)]+)[）)]\s*$/)?.[1]
        return [detail ? `${base}${punct.open}${heuristic(detail)}${punct.close}` : base]
      }
      if (code === 'startedTicket' || code === 'routed') {
        const ticket = row.reason.match(/ticket\s+(\S+)/i)?.[1]
        return [ticket ? `${base} ${ticket.slice(0, 8)}` : base]
      }
      return [base]
    })
    return parts.length ? parts.join(punct.join) : row.reason
  }
  const stageLabel = (stage: Stage): string =>
    stage.stage === 'person' && stage.action ? terms.action[stage.action] ?? terms.stage.person : terms.stage[stage.stage]
  return {
    stageLabel,
    decisionLabel: terms.decision,
    strengthLabel: strength => terms.strength[strength] ?? strength,
    viaLabel: terms.via,
    outcomeLabel: terms.outcome,
    reportLabel: terms.report,
    inputLabel: kind => terms.input[kind] ?? kind,
    eventLabel: terms.event,
    admissionLabel: terms.admission,
    reasonText: text,
  }
}

export function stageTone(stage: Stage): 'person' | 'working' | 'idle' | 'ended' {
  return stage.stage
}

/* ---------------------------------------------------------------- 状态显示 */

export function Dot({ tone }: { tone: string }) {
  return <span className={`dot ${tone}`} aria-hidden="true" />
}

export function StageCell({ ticket }: { ticket: Pick<TicketRow, 'stage'> }) {
  const { stageLabel } = useDomain()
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

export function Btn({ children, onClick, variant, size, disabled, title, type = 'button', className, ariaLabel }: {
  children: ReactNode; onClick?: () => void; variant?: 'primary' | 'danger' | 'ghost'; size?: 'sm'; disabled?: boolean
  title?: string; type?: 'button' | 'submit'; className?: string; ariaLabel?: string
}) {
  return (
    <button type={type} className={`btn ${variant ?? ''} ${size ?? ''} ${className ?? ''}`} onClick={onClick} disabled={disabled}
      title={title} aria-label={ariaLabel}>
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
    <button type="button" className={`metric ${tone ?? ''} ${active ? 'active' : ''}`}
      aria-pressed={active} onClick={onClick}>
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
  const { t } = useLocale()
  const cancelRef = useRef(onCancel)
  cancelRef.current = onCancel
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const node = ref.current
    const focusables = (): HTMLElement[] => node
      ? Array.from(node.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(item => !item.hasAttribute('disabled'))
      : []
    focusables()[0]?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); cancelRef.current(); return }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (!items.length) { event.preventDefault(); return }
      const first = items[0]!
      const last = items.at(-1)!
      if (!node?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    // A click outside closes it, without turning the backdrop into a control: what is under it is not one either.
    const onDown = (event: MouseEvent) => { if (node && !node.contains(event.target as Node)) cancelRef.current() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
      previous?.focus()
    }
  }, [open])
  if (!open) return null
  return (
    <>
      <div className="scrim" aria-hidden="true" />
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <h3>{title}</h3>
        <p>{body}</p>
        <div className="row">
          <Btn onClick={onCancel}>{t('common.cancel')}</Btn>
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
  const { t } = useLocale()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const node = ref.current
    const focusables = (): HTMLElement[] => node
      ? Array.from(node.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')).filter(item => !item.hasAttribute('disabled'))
      : []
    const initial = focusables()[0]
    if (initial) initial.focus()
    else node?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); return }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (!items.length) { event.preventDefault(); return }
      const first = items[0]!
      const last = items.at(-1)!
      if (!node?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    const onDown = (event: MouseEvent) => { if (node && !node.contains(event.target as Node)) closeRef.current() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
      previous?.focus()
    }
  }, [open])
  if (!open) return null
  return (
    <>
      <div className="scrim" aria-hidden="true" />
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : t('common.details')} tabIndex={-1} ref={ref}>
        <header className="drawer-head">
          <div className="drawer-title">
            <h2>{title}</h2>
            {sub ? <div className="sub">{sub}</div> : null}
          </div>
          {actions ? <div className="drawer-actions">{actions}</div> : null}
          <Btn className="drawer-close" variant="ghost" size="sm" onClick={onClose} title={t('common.close')} ariaLabel={t('common.close')}><Icon name="close" size={14} /></Btn>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </>
  )
}

/** A centered, modal explanation. Escape and a click outside close it; Tab stays inside while it is open. */
export function Modal({ open, title, onClose, children }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode
}) {
  const { t } = useLocale()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    const focusables = (): HTMLElement[] => ref.current
      ? Array.from(ref.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
        .filter(item => !item.hasAttribute('disabled'))
      : []
    focusables()[0]?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); return }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (!items.length) { event.preventDefault(); return }
      const first = items[0]!
      const last = items.at(-1)!
      if (!ref.current?.contains(document.activeElement)) { event.preventDefault(); (event.shiftKey ? last : first).focus(); return }
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    const onDown = (event: MouseEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) closeRef.current() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
      previous?.focus()
    }
  }, [open])
  if (!open) return null
  return (
    <>
      <div className="scrim" aria-hidden="true" />
      <div className="dialog help-dialog" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
        <h3>{title}</h3>
        {children}
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <Btn onClick={onClose}>{t('common.close')}</Btn>
        </div>
      </div>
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
          <span className="muted truncate" title={row.label}>{row.label}</span>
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

/** Copy a value, with the old selection path as a fallback when the Clipboard API is unavailable (plain HTTP, older webviews). */
export async function copyText(value: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return }
  } catch { /* fall through to the selection path */ }
  const area = document.createElement('textarea')
  area.value = value
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  try {
    if (!document.execCommand('copy')) throw new Error('copy failed')
  } finally {
    area.remove()
  }
}
