/**
 * The panel shell: navigation, a merged top bar, search, and the page on screen.
 *
 * Six destinations, in the order a supervisor asks the questions: what needs me, where did it come from, what was
 * decided, what is it doing, how is it configured.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, useQuery, useToast } from './api.ts'
import type { State } from './types.ts'
import { Icon, ago } from './ui.tsx'
import { useLocale, LANGUAGE_NAME } from './locale.tsx'
import type { MessageKey } from './locales/zh.ts'
import { EvaluationPage, ExecutionPage, OverviewPage, SettingsPage, SourcePage, TriggerPage } from './pages/index.ts'
import type { PageId, PageProps } from './page.ts'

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
  const param = rest.length ? decodeURIComponent(rest.join('/')) : undefined
  return { page: known, ...param ? { param } : {} }
}

export function App() {
  const { t, lang, setLang } = useLocale()
  const [route, setRoute] = useState(readRoute)
  const [query, setQuery] = useState('')
  const { toast, show } = useToast()
  const state = useQuery<State>(() => api.state(), [], 2_000)
  const counts = useQuery(() => api.overview(), [], 4_000)
  const search = useQuery(() => query.trim().length >= 2 ? api.search(query.trim()) : Promise.resolve(undefined), [query], 0)
  const searchBox = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onHash = () => setRoute(readRoute())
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

  const go = (page: PageId, param?: string) => {
    window.location.hash = `#/${page}${param ? `/${encodeURIComponent(param)}` : ''}`
    setQuery('')
  }

  const page = PAGES.find(item => item.id === route.page)!
  const problems = state.data?.problems ?? 0
  const needsPerson = counts.data?.needsPerson.length ?? 0

  const navCount: Record<string, number | undefined> = useMemo(() => ({
    overview: needsPerson || undefined,
    trigger: counts.data ? (counts.data.flow.received || undefined) : undefined,
    eval: counts.data ? (counts.data.flow.decisions || undefined) : undefined,
    execution: counts.data ? (counts.data.load.open || undefined) : undefined,
    settings: problems || undefined,
  }), [needsPerson, counts.data, problems])

  const shared: PageProps = { state: state.data, reload: counts.reload, notify: show, go, ...route.param ? { param: route.param } : {} }

  return (
    <div className="shell">
      <aside className="rail">
        <div className="rail-mark">
          <div className="name">{t('app.mark')}</div>
          <div className="sub">{t('app.sub')}</div>
        </div>
        <nav className="rail-nav" aria-label={t('app.nav')}>
          {PAGES.map(item => (
            <button type="button" key={item.id} className="nav-item" aria-current={route.page === item.id ? 'page' : undefined} onClick={() => go(item.id)}>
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
          <button type="button" className="nav-item" aria-label={t('app.language')} onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
            <Icon name="settings" size={14} className="nav-glyph" />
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
              placeholder={t('search.placeholder')}
              aria-label={t('search.aria')}
              onKeyDown={event => {
                if (event.key === 'Escape') setQuery('')
                if (event.key === 'Enter' && search.data?.tickets[0]) go('execution', search.data.tickets[0].id)
                if (event.key === 'Enter' && !search.data?.tickets.length && search.data?.threads[0]) go('trigger', search.data.threads[0].key)
              }}
            />
            {query.trim().length >= 2 && search.data ? (
              <div className="search-pop">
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
              <span className={`pill ${state.data.paused ? 'warn' : 'quiet'}`} title={t('status.pausedHint')}>
                <Icon name={state.data.paused ? 'pause' : 'play'} size={12} />
                {state.data.paused ? t('status.paused') : t('status.running')}
              </span>
              <span className="pill quiet" title={t('status.modeHint')}>
                {t('status.mode')} <b>{state.data.mode}</b>
              </span>
              <button type="button" className={`pill ${problems ? 'warn' : 'ok'} clickable`} onClick={() => go('settings')}
                title={problems ? t('status.problemsHint') : t('status.okHint')}>
                <span className={`dot ${problems ? 'error' : 'working'}`} />
                {problems ? t('status.problems', { count: problems }) : t('status.ok')}
              </button>
            </>
          ) : null}
        </header>

        <main className="content">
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

      {toast ? <div className={`toast ${toast.error ? 'error' : ''}`}>{toast.text}</div> : null}
      {state.error ? (
        <div className="toast error">
          {t('offline')}：{state.error}
          <button type="button" className="btn sm ghost" style={{ color: 'inherit', marginLeft: 8 }} onClick={state.reload}>{t('retry')}</button>
        </div>
      ) : null}
    </div>
  )
}

export { PAGES }
export type { PageId }
