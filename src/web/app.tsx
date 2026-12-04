/**
 * The panel shell: navigation, a merged top bar, search, and the page on screen.
 *
 * Six destinations, in the order a supervisor asks the questions: what needs me, where did it come from, what was
 * decided, what is it doing, how is it configured.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, useQuery, useToast } from './api.ts'
import type { State } from './types.ts'
import { Btn, Confirm, Icon, ago } from './ui.tsx'
import { useLocale, LANGUAGE_NAME } from './locale.tsx'
import type { MessageKey } from './locales/zh.ts'
import { EvaluationPage, ExecutionPage, OverviewPage, SettingsPage, SourcePage, TriggerPage } from './pages/index.ts'
import type { PageId, PageProps } from './page.ts'
import { hasDirtyDraft } from './dirty.ts'

const PAGES = [
  { id: 'overview', glyph: 'overview', label: 'nav.overview', lede: 'nav.overview.lede' },
  { id: 'source', glyph: 'source', label: 'nav.source', lede: 'nav.source.lede' },
  { id: 'trigger', glyph: 'trigger', label: 'nav.trigger', lede: 'nav.trigger.lede' },
  { id: 'eval', glyph: 'eval', label: 'nav.eval', lede: 'nav.eval.lede' },
  { id: 'execution', glyph: 'execution', label: 'nav.execution', lede: 'nav.execution.lede' },
  { id: 'settings', glyph: 'settings', label: 'nav.settings', lede: 'nav.settings.lede' },
] as const satisfies readonly { id: PageId; glyph: string; label: MessageKey; lede: MessageKey }[]

const readRoute = (): { page: PageId; param?: string } => {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [page, ...rest] = raw.split('/')
  const known = PAGES.find(item => item.id === page)?.id ?? 'overview'
  let param: string | undefined
  try { param = rest.length ? decodeURIComponent(rest.join('/')) : undefined } catch { param = undefined }
  return { page: known, ...param ? { param } : {} }
}

export function App() {
  const { t, lang, setLang } = useLocale()
  const [route, setRoute] = useState(readRoute)
  const [query, setQuery] = useState('')
  const [pendingRoute, setPendingRoute] = useState<{ page: PageId; param?: string }>()
  const lastHash = useRef(window.location.hash)
  const allowHash = useRef(false)
  const { toast, show } = useToast()
  const state = useQuery<State>(() => api.state(), [], 2_000)
  const counts = useQuery(() => api.overview(), [], 4_000)
  const search = useQuery(() => query.trim().length >= 2 ? api.search(query.trim()) : Promise.resolve(undefined), [query], 0)
  const searchBox = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if (event.key === '/' && !typing) {
        event.preventDefault()
        searchBox.current?.querySelector<HTMLInputElement>('input')?.focus()
      }
      if (event.key === 'Escape' && !typing && query) setQuery('')
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [query])

  useEffect(() => {
    const onHash = () => {
      const next = readRoute()
      const current = readRoute()
      // Browser Back/Forward must not silently discard a settings draft. A group switch inside Settings keeps the draft
      // and is allowed; leaving Settings is what needs the question.
      if (!allowHash.current && hasDirtyDraft() && !(current.page === 'settings' && next.page === 'settings')) {
        window.history.replaceState(null, '', lastHash.current || '#/')
        setPendingRoute(next)
        return
      }
      allowHash.current = false
      lastHash.current = window.location.hash
      setRoute(next)
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (searchBox.current && !searchBox.current.contains(event.target as Node)) setQuery('')
    }
    window.addEventListener('mousedown', onClick)
    return () => window.removeEventListener('mousedown', onClick)
  }, [])

  const navigate = (page: PageId, param?: string) => {
    const next = `#/${page}${param ? `/${encodeURIComponent(param)}` : ''}`
    setQuery('')
    if (next === window.location.hash) return
    allowHash.current = true
    window.location.hash = next
  }

  const go = (page: PageId, param?: string) => {
    if (hasDirtyDraft()) { setPendingRoute({ page, ...param ? { param } : {} }); return }
    navigate(page, param)
  }

  const togglePause = async () => {
    const next = !(state.data?.paused ?? false)
    try {
      await api.pause(next)
      state.reload()
      counts.reload()
      show(next ? t('status.paused') : t('status.resumedToast'))
    } catch (error) {
      show(error instanceof Error ? error.message : t('ex.failed'), true)
    }
  }

  const page = PAGES.find(item => item.id === route.page)!
  const problems = state.data?.problems ?? 0
  const needsPerson = counts.data?.needsPerson.length ?? 0
  const previousNeeds = useRef<number | undefined>(undefined)

  useEffect(() => {
    document.title = `${needsPerson ? `(${needsPerson}) ` : ''}${t(page.label)} · ${t('app.mark')}`
  }, [page.label, t, needsPerson])

  useEffect(() => {
    // The first count is a baseline, not a change: a reload must not announce work that already needed a person.
    if (!counts.data) return
    if (previousNeeds.current === undefined) { previousNeeds.current = needsPerson; return }
    if (needsPerson > previousNeeds.current) show(t('notify.newNeeds', { count: needsPerson }))
    previousNeeds.current = needsPerson
  }, [counts.data, needsPerson, t, show])

  const navCount: Record<string, number | undefined> = useMemo(() => ({
    overview: needsPerson || undefined,
    trigger: counts.data ? (counts.data.flow.received || undefined) : undefined,
    eval: counts.data ? (counts.data.flow.decisions || undefined) : undefined,
    execution: counts.data ? (counts.data.load.open || undefined) : undefined,
    settings: problems || undefined,
  }), [needsPerson, counts.data, problems])

  const shared: PageProps = { state: state.data, reload: counts.reload, notify: show, go, ...route.param ? { param: route.param } : {} }

  return (
    <>
      <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus() }}>{t('app.skip')}</a>
      <div className="shell">
      <aside className="rail">
        <div className="rail-mark">
          <div className="name"><span className="mark-full">{t('app.mark')}</span><span className="mark-short">SA</span></div>
          <div className="sub">{t('app.sub')}</div>
        </div>
        <nav className="rail-nav" aria-label={t('app.nav')}>
          {PAGES.map(item => (
            <button type="button" key={item.id} className="nav-item" title={t(item.label)} aria-label={t(item.label)} aria-current={route.page === item.id ? 'page' : undefined} onClick={() => go(item.id)}>
              <Icon name={item.glyph} size={16} className="nav-glyph" />
              <span className="nav-label">{t(item.label)}</span>
              {navCount[item.id] ? <span className="nav-hint num">{navCount[item.id]}</span> : null}
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          <div className="row spread">
            <span>{t('rail.policyVersion')}</span>
            <code>{state.data?.policyVersion.slice(0, 8) ?? '…'}</code>
          </div>
          <div className="row spread">
            <span>{t('rail.judge')}</span>
            <code>{state.data?.judge.name ?? '…'}</code>
          </div>
          <div className="row spread">
            <span>{t('rail.pendingEffects')}</span>
            <code className="num">{state.data?.pendingEffects ?? 0}</code>
          </div>
          <button type="button" className="nav-item" title={t('app.language')} aria-label={t('app.language')} onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
            <Icon name="globe" size={14} className="nav-glyph" />
            <span className="nav-label">{LANGUAGE_NAME[lang === 'zh' ? 'en' : 'zh']}</span>
          </button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{t(page.label)}</h1>
          <span className="lede">{t(page.lede)}</span>
          <span className="topbar-spacer" />

          <div className="search" ref={searchBox}>
            <Icon name="search" size={14} className="glyph" />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              type="search"
              placeholder={t('search.placeholder')}
              aria-label={t('search.aria')}
              aria-expanded={query.trim().length >= 2 && !!search.data}
              aria-controls="search-results"
              onKeyDown={event => {
                if (event.key === 'Escape') { setQuery(''); return }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                  const buttons = Array.from(searchBox.current?.querySelectorAll<HTMLButtonElement>('.search-pop button') ?? [])
                  if (!buttons.length) return
                  event.preventDefault()
                  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
                  const next = event.key === 'ArrowDown'
                    ? (current < 0 ? 0 : Math.min(buttons.length - 1, current + 1))
                    : (current < 0 ? buttons.length - 1 : Math.max(0, current - 1))
                  buttons[next]?.focus()
                  return
                }
                if (event.key !== 'Enter') return
                if (search.data?.tickets[0]) go('execution', search.data.tickets[0].id)
                else if (search.data?.threads[0]) go('trigger', search.data.threads[0].key)
                else if (search.data?.triggers[0]) go('trigger', search.data.triggers[0].threadKey)
              }}
            />
            {query.trim().length >= 2 && search.data ? (
              <div className="search-pop" id="search-results" role="region" aria-label={t('search.aria')}
                onKeyDown={event => {
                  if (event.key === 'Escape') {
                    setQuery('')
                    searchBox.current?.querySelector<HTMLInputElement>('input')?.focus()
                    return
                  }
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                  const buttons = Array.from(searchBox.current?.querySelectorAll<HTMLButtonElement>('.search-pop button') ?? [])
                  if (!buttons.length) return
                  event.preventDefault()
                  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
                  const next = event.key === 'ArrowDown'
                    ? (current < 0 ? 0 : Math.min(buttons.length - 1, current + 1))
                    : (current < 0 ? buttons.length - 1 : Math.max(0, current - 1))
                  buttons[next]?.focus()
                }}>
                {search.data.tickets.length ? (
                  <>
                    <h4>{t('search.tickets')}</h4>
                    {search.data.tickets.map(ticket => (
                      <button type="button" key={ticket.id} onClick={() => go('execution', ticket.id)}>
                        <div>{ticket.title}</div>
                        <div className="sub mono">{ticket.id.slice(0, 10)} · {ago(ticket.updatedAt, t)}</div>
                      </button>
                    ))}
                  </>
                ) : null}
                {search.data.threads.length ? (
                  <>
                    <h4>{t('search.threads')}</h4>
                    {search.data.threads.map(thread => (
                      <button type="button" key={thread.key} onClick={() => go('trigger', thread.key)}>
                        <div>{thread.label}</div>
                        <div className="sub mono">{thread.key}</div>
                      </button>
                    ))}
                  </>
                ) : null}
                {search.data.triggers.length ? (
                  <>
                    <h4>{t('search.triggers')}</h4>
                    {search.data.triggers.map(trigger => (
                      <button type="button" key={trigger.id} onClick={() => go('trigger', trigger.threadKey)}>
                        <div className="truncate">{trigger.text}</div>
                        <div className="sub">{trigger.actor} · {ago(trigger.at, t)}</div>
                      </button>
                    ))}
                  </>
                ) : null}
                {!search.data.tickets.length && !search.data.threads.length && !search.data.triggers.length
                  ? <div className="empty">{t('search.empty')}</div> : null}
              </div>
            ) : null}
          </div>

          {state.data ? (
            <>
              <button type="button" className={`pill status-running clickable ${state.data.paused ? 'warn' : 'quiet'}`} title={t('status.pausedHint')}
                aria-pressed={state.data.paused} onClick={() => void togglePause()}>
                <Icon name={state.data.paused ? 'play' : 'pause'} size={12} />
                {state.data.paused ? t('status.paused') : t('status.running')}
              </button>
              <button type="button" className="pill status-mode quiet clickable" title={t('status.modeHint')}
                onClick={() => go('settings', 'eval')}>
                {t('status.mode')} <b>{state.data.mode}</b>
              </button>
              <button type="button" className={`pill status-health ${problems ? 'warn' : 'ok'} clickable`} onClick={() => go('settings', 'health')}
                title={problems ? t('status.problemsHint') : t('status.okHint')}>
                <span className={`dot ${problems ? 'error' : 'working'}`} />
                {problems ? t('status.problems', { count: problems }) : t('status.ok')}
              </button>
            </>
          ) : null}
        </header>

        {state.data?.paused ? (
          <div className="pause-banner" role="status">
            <Icon name="pause" size={14} />
            <span>{t('status.pausedBanner')}</span>
            <Btn size="sm" variant="primary" onClick={() => void togglePause()}>{t('ex.resume')}</Btn>
          </div>
        ) : null}
        <main className="content" id="main-content" tabIndex={-1}>
          <div className="content-inner">
            {route.page === 'overview' ? <OverviewPage {...shared} /> : null}
            {route.page === 'source' ? <SourcePage {...shared} /> : null}
            {route.page === 'trigger' ? <TriggerPage {...shared} /> : null}
            {route.page === 'eval' ? <EvaluationPage {...shared} /> : null}
            {route.page === 'execution' ? <ExecutionPage {...shared} /> : null}
            {route.page === 'settings' ? <SettingsPage {...shared} /> : null}
          </div>
        </main>
      </div>

      {toast ? <div className={`toast ${toast.error ? 'error' : ''}`} role={toast.error ? 'alert' : 'status'} aria-live={toast.error ? 'assertive' : 'polite'}>{toast.text}</div> : null}
      {state.error ? (
        <div className="toast error" role="alert" aria-live="assertive">
          {t('offline')}：{state.error}
          <button type="button" className="btn sm ghost" style={{ color: 'inherit', marginLeft: 8 }} onClick={state.reload}>{t('retry')}</button>
        </div>
      ) : null}
      <Confirm
        open={!!pendingRoute}
        danger
        title={t('unsaved.title')}
        body={t('unsaved.body')}
        confirmLabel={t('unsaved.confirm')}
        onCancel={() => setPendingRoute(undefined)}
        onConfirm={() => { const next = pendingRoute; setPendingRoute(undefined); if (next) navigate(next.page, next.param) }}
      />
      </div>
    </>
  )
}

export { PAGES }
export type { PageId }
