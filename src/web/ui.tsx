/** Shared building blocks: one place for the panel's marks, controls and time formatting. */
import { useEffect, useRef, type ReactNode } from 'react'
import { useLocale, type Lang, type Vars } from './locale.tsx'
import type { MessageKey } from './locales/zh.ts'
import type { Stage, TicketRow } from './types.ts'

/* ---------------------------------------------------------------- 图标 */

const PATHS: Record<string, string> = {
  overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  conversations: 'M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z',
  source: 'M12 12m-2.4 0a2.4 2.4 0 1 0 4.8 0a2.4 2.4 0 1 0-4.8 0M7.8 7.8a6 6 0 0 0 0 8.4M16.2 16.2a6 6 0 0 0 0-8.4M4.9 4.9a10 10 0 0 0 0 14.2M19.1 19.1a10 10 0 0 0 0-14.2',
  trigger: 'M13 2 4 14h7l-1 8 9-12h-7z',
  eval: 'M12 4v16M5 7h14M8 7 4 14h8ZM16 7l-4 7h8ZM6 20h12',
  execution: 'M3 4h18v6H3zM3 14h18v6H3zM7 7h.01M7 17h.01',
  settings: 'M4 7h16M4 17h16M9 7m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M15 17m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',
  search: 'M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM16 16l4.5 4.5',
  chevron: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  check: 'm5 12 4.5 4.5L19 7',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.5 2',
  shield: 'M12 3 4.5 6v6c0 4.5 3 7.7 7.5 9 4.5-1.3 7.5-4.5 7.5-9V6L12 3Zm-3 9 2 2 4-4',
  link: 'M10 13a4 4 0 0 0 5.7 0l2.3-2.3a4 4 0 1 0-5.7-5.7L10.7 6.6M14 11a4 4 0 0 0-5.7 0L6 13.3a4 4 0 1 0 5.7 5.7l1.6-1.6',
  file: 'M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9l-6-6Zm0 0v6h6M9 14h6M9 17h5',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.6 9.2a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.2 1-1.2 1.9M12 17h.01',
  close: 'M6 6l12 12M18 6 6 18',
  copy: 'M8 8h12v12H8zM16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2',
  send: 'M4 12l16-8-6 16-2.5-6.5z',
  retry: 'M3 12a9 9 0 1 0 9-9M3 4v5h5',
  alert: 'M12 3l9 16H3zM12 9v5M12 17h.01',
  pause: 'M9 5v14M15 5v14',
  play: 'M7 4l13 8-13 8z',
  stop: 'M6 6h12v12H6z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  arrowUpRight: 'M7 17 17 7M8 7h9v9',
}

const FILLED: Record<string, true> = { stop: true, play: true }

export function Icon({ name, size = 16, className }: { name: keyof typeof PATHS | string; size?: number; className?: string }) {
  return (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" fill={FILLED[name] ? 'currentColor' : 'none'}
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name] ?? PATHS.overview!} />
    </svg>
  )
}

/** The brand mark: a pulse line inside a rounded square, the same figure the design uses. */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 32 32" fill="none" stroke="currentColor" aria-hidden="true">
      <rect x="3" y="3" width="26" height="26" rx="7" strokeWidth="1.6" />
      <path d="M10 16.5h5.5l3-6 3 12 2.5-6" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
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

/** The editorial opening of a page: one statement, one supporting sentence, at most two actions. */
export function Intro({ eyebrow, title, body, actions }: {
  eyebrow?: ReactNode; title: ReactNode; body?: ReactNode; actions?: ReactNode
}) {
  return (
    <div className="page-intro">
      <div className="intro-text">
        {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
        <h2>{title}</h2>
        {body ? <p>{body}</p> : null}
      </div>
      {actions ? <div className="intro-actions">{actions}</div> : null}
    </div>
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

/** A status is a dot, a word and a shape: readable at a glance and still distinct in grayscale. */
export function StatusBadge({ tone, icon, children }: {
  tone?: 'signal' | 'teal' | 'amber' | 'red' | 'neutral'; icon?: string; children: ReactNode
}) {
  return (
    <span className={`status-badge ${tone ?? 'neutral'}`}>
      {icon ? <Icon name={icon} size={11} className="b-ico" /> : <span className="mini-dot" aria-hidden="true" />}
      {children}
    </span>
  )
}

const STAGE_TONE: Record<Stage['stage'], 'signal' | 'teal' | 'amber' | 'neutral'> = {
  person: 'signal', working: 'teal', idle: 'amber', ended: 'neutral',
}

export function StageCell({ ticket }: { ticket: Pick<TicketRow, 'stage'> }) {
  const { stageLabel } = useDomain()
  const icon = ticket.stage.action === 'review' ? 'check' : ticket.stage.action === 'answer' ? 'clock' : undefined
  return <StatusBadge tone={STAGE_TONE[ticket.stage.stage]} icon={icon}>{stageLabel(ticket.stage)}</StatusBadge>
}

/* ---------------------------------------------------------------- 时间 */

const pad = (value: number) => String(value).padStart(2, '0')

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
  children: ReactNode; onClick?: () => void; variant?: 'primary' | 'danger' | 'ghost' | 'quiet' | 'ghost-danger'; size?: 'sm'; disabled?: boolean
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

export function Metric({ k, v, f, tone, active, dot, onClick }: {
  k: string; v: ReactNode; f?: ReactNode; tone?: 'attention' | 'problem'; active?: boolean; dot?: 'signal' | 'teal' | 'amber'
  onClick?: () => void
}) {
  return (
    <button type="button" className={`metric ${tone ?? ''} ${active ? 'active' : ''}`}
      aria-pressed={active} onClick={onClick}>
      <span className="k">{dot ? <span className={`mini-dot ${dot}`} aria-hidden="true" /> : null}{k}</span>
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

/**
 * The case file: one object's full detail over the list, so the list keeps its filters, its scroll and its selection.
 * The frame owns the overlay, focus and Escape; the page owns the header, flow and tabs inside it.
 */
export function Sheet({ open, label, onClose, children }: {
  open: boolean; label: string; onClose: () => void; children: ReactNode
}) {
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
      <aside className="case" role="dialog" aria-modal="true" aria-label={label} ref={ref} tabIndex={-1}>{children}</aside>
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
          <span className="truncate" title={row.label}>{row.label}</span>
          <span className="bar-track"><span className={`bar-fill ${row.tone ?? ''}`} style={{ width: `${Math.round((row.value / max) * 100)}%` }} /></span>
          <b>{row.value}</b>
        </div>
      ))}
    </div>
  )
}

export function Load({ active, max }: { active: number; max: number }) {
  const slots = Math.max(1, max)
  return (
    <span className="segs" role="img" aria-label={`${active}/${slots}`}>
      {Array.from({ length: slots }, (_, index) => <span key={index} className={`seg ${index < active ? 'on' : ''}`} />)}
    </span>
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
