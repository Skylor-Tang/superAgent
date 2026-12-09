/**
 * The panel shell: navigation, the global status bar, search, and the page on screen.
 *
 * Seven destinations, grouped by the three questions a supervisor asks: what needs me, where did it come from, how is it
 * configured. The group label is itself a map, and a count of zero stays silent.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { activeProject, api, setProject, useQuery, useToast } from './api.ts'
import type { ProjectsView, State } from './types.ts'
import { BrandMark, Btn, Confirm, Icon, Modal, ago, copyText } from './ui.tsx'
import { useLocale, LANGUAGE_NAME } from './locale.tsx'
import type { MessageKey } from './locales/zh.ts'
import { ConversationsPage, EvaluationPage, ExecutionPage, OverviewPage, SettingsPage, SourcePage, TriggerPage } from './pages/index.ts'
import type { PageId, PageProps } from './page.ts'
import { hasDirtyDraft } from './dirty.ts'

type NavGroup = 'action' | 'trace' | 'system'

const PAGES = [
  { id: 'overview', group: 'action', glyph: 'overview', label: 'nav.overview', lede: 'nav.overview.lede' },
  { id: 'execution', group: 'action', glyph: 'execution', label: 'nav.execution', lede: 'nav.execution.lede' },
  { id: 'conversations', group: 'trace', glyph: 'conversations', label: 'nav.conversations', lede: 'nav.conversations.lede' },
  { id: 'source', group: 'trace', glyph: 'source', label: 'nav.source', lede: 'nav.source.lede' },
  { id: 'trigger', group: 'trace', glyph: 'trigger', label: 'nav.trigger', lede: 'nav.trigger.lede' },
  { id: 'eval', group: 'trace', glyph: 'eval', label: 'nav.eval', lede: 'nav.eval.lede' },
  { id: 'settings', group: 'system', glyph: 'settings', label: 'nav.settings', lede: 'nav.settings.lede' },
] as const satisfies readonly { id: PageId; group: NavGroup; glyph: string; label: MessageKey; lede: MessageKey }[]

/** The three questions, in the order they are asked: act first, trace second, configure last. */
const GROUPS: { id: NavGroup; label: MessageKey }[] = [
  { id: 'action', label: 'nav.group.action' },
  { id: 'trace', label: 'nav.group.trace' },
  { id: 'system', label: 'nav.group.system' },
]

/** Wrap the parts of a search result that match the query, so scanning a long list starts at the hit. */
function Highlight({ text, needle }: { text: string; needle: string }) {
  const query = needle.trim()
  if (!query) return <>{text}</>
  const haystack = text.toLowerCase()
  const target = query.toLowerCase()
  const parts: ReactNode[] = []
  let from = 0
  while (from < text.length) {
    const at = haystack.indexOf(target, from)
    if (at < 0) { parts.push(text.slice(from)); break }
    if (at > from) parts.push(text.slice(from, at))
    parts.push(<mark key={`${at}-${from}`}>{text.slice(at, at + query.length)}</mark>)
    from = at + query.length
  }
  return <>{parts}</>
}

const RECENT_KEY = 'superagent.recentSearches'

/** The last few queries this browser ran, newest first. A corrupt value is ignored rather than breaking search. */
const readRecentSearches = (): string[] => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string').slice(0, 5) : []
  } catch {
    return []
  }
}

interface Route { page: PageId; param?: string; query: URLSearchParams }

const readRoute = (): Route => {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [pathPart = '', queryPart = ''] = raw.split('?')
  const [page, ...rest] = pathPart.split('/')
  const known = PAGES.find(item => item.id === page)?.id ?? 'overview'
  let param: string | undefined
  try { param = rest.length ? decodeURIComponent(rest.join('/')) : undefined } catch { param = undefined }
  return { page: known, query: new URLSearchParams(queryPart), ...param ? { param } : {} }
}

export function App() {
  const { t, lang, setLang } = useLocale()
  const [route, setRoute] = useState(readRoute)
  const [query, setQuery] = useState('')
  const [searchFocus, setSearchFocus] = useState(false)
  const [recent, setRecent] = useState<string[]>(readRecentSearches)
  const [help, setHelp] = useState(false)
  const [pendingRoute, setPendingRoute] = useState<{ page: PageId; param?: string; query?: URLSearchParams }>()
  const lastHash = useRef(window.location.hash)
  const previousPage = useRef(route.page)
  const allowHash = useRef(false)
  const { toast, show } = useToast()
  const state = useQuery<State>(() => api.state(), [], 2_000)
  const counts = useQuery(() => api.overview(), [], 4_000)
  const projects = useQuery<ProjectsView>(() => api.projects(), [], 5_000)
  const search = useQuery(() => query.trim().length >= 2 ? api.search(query.trim()) : Promise.resolve(undefined), [query], 0)
  const searchBox = useRef<HTMLDivElement>(null)
  const projectId = projects.data
    ? (projects.data.projects.some(item => item.id === activeProject()) ? activeProject() : projects.data.defaultId)
    : ''

  useEffect(() => {
    if (!projects.data) return
    const stored = activeProject()
    if (!stored) { setProject(projects.data.defaultId); return }
    if (projects.data.projects.some(item => item.id === stored)) return
    // A project removed or renamed in another tab must not leave this tab asking for a 404 forever.
    setProject(projects.data.defaultId)
    window.location.reload()
  }, [projects.data])

  const [pendingProject, setPendingProject] = useState<string>()
  const switchProject = (id: string): void => {
    if (!id || id === projectId) return
    if (hasDirtyDraft()) { setPendingProject(id); return }
    setProject(id)
    // The shell's queries, page state and drafts are all project-scoped; a reload is the honest way to start from zero.
    window.location.reload()
  }

  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const typing = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if (document.querySelector('.dialog')) return
      if (event.key === '?' && !typing) {
        event.preventDefault()
        setHelp(true)
        return
      }
      if ((event.key === '/' && !typing) || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k')) {
        event.preventDefault()
        setSearchFocus(true)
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
      if (searchBox.current && !searchBox.current.contains(event.target as Node)) {
        setQuery('')
        setSearchFocus(false)
      }
    }
    window.addEventListener('mousedown', onClick)
    return () => window.removeEventListener('mousedown', onClick)
  }, [])

  const navigate = (page: PageId, param?: string, search?: URLSearchParams) => {
    const qs = search && [...search.keys()].length ? `?${search.toString()}` : ''
    const next = `#/${page}${param ? `/${encodeURIComponent(param)}` : ''}${qs}`
    setQuery('')
    setSearchFocus(false)
    if (next === window.location.hash) return
    allowHash.current = true
    window.location.hash = next
  }

  const go = (page: PageId, param?: string, search?: URLSearchParams) => {
    if (hasDirtyDraft()) { setPendingRoute({ page, ...param ? { param } : {}, ...search ? { query: search } : {} }); return }
    navigate(page, param, search)
  }

  const rememberSearch = (value: string) => {
    const text = value.trim()
    if (!text) return
    const next = [text, ...recent.filter(item => item !== text)].slice(0, 5)
    setRecent(next)
    try { window.localStorage.setItem(RECENT_KEY, JSON.stringify(next)) } catch { /* private mode still works in memory */ }
  }

  const searchGo = (page: PageId, param: string) => {
    rememberSearch(query)
    go(page, param)
  }

  const clearRecent = () => {
    setRecent([])
    try { window.localStorage.removeItem(RECENT_KEY) } catch { /* private mode still works in memory */ }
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

  const copyLink = async () => {
    try { await copyText(window.location.href); show(t('common.copied')) }
    catch { show(t('common.copyFailed'), true) }
  }

  // A page change is a new document context for a screen reader; keep the focus on it rather than on the nav button.
  // Focusing must not undo a deep link's own scroll (for example Settings → System health), so only a real page change
  // resets the content scroll.
  useEffect(() => {
    const content = document.getElementById('main-content')
    content?.focus({ preventScroll: true })
    if (previousPage.current !== route.page) content?.scrollTo({ top: 0 })
    previousPage.current = route.page
  }, [route.page])

  const searchOpen = (searchFocus && !query.trim()) || (query.trim().length >= 2 && !!search.data)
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

  const shared: PageProps = {
    state: state.data, reload: counts.reload, notify: show, go, query: route.query,
    ...projects.data ? { projects: projects.data, activeProject: projectId, switchProject } : {},
    ...route.param ? { param: route.param } : {},
  }

  const project = projects.data?.projects.find(item => item.id === projectId)

  return (
    <>
      <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus() }}>{t('app.skip')}</a>
      <div className="shell">
        <aside className="rail">
          <div className="rail-brand">
            <BrandMark className="brand-mark" />
            <div className="brand-words"><strong>{t('app.mark')}</strong><span>{t('app.sub')}</span></div>
          </div>

          {projects.data && projects.data.projects.length > 1 ? (
            <div className="rail-project">
              <label className="sr" htmlFor="project-switch">{t('project.switch')}</label>
              <select id="project-switch" className="project-btn" value={projectId} onChange={event => switchProject(event.target.value)}>
                {projects.data.projects.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.name}{item.needsPerson ? ` · ${item.needsPerson}` : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : project ? (
            <div className="rail-project">
              <button type="button" className="project-btn" title={project.root}>
                <span className="project-glyph" aria-hidden="true" />
                <span className="project-text"><b className="truncate">{project.name}</b><small className="truncate">{project.root}</small></span>
              </button>
            </div>
          ) : null}

          <nav className="rail-nav" aria-label={t('app.nav')}>
            {GROUPS.map(group => (
              <div className="nav-group" key={group.id}>
                <div className="nav-group-label">{t(group.label)}</div>
                {PAGES.filter(item => item.group === group.id).map(item => (
                  <button type="button" key={item.id} className="nav-item" title={t(item.label)} aria-label={t(item.label)}
                    aria-current={route.page === item.id ? 'page' : undefined} onClick={() => go(item.id)}>
                    <Icon name={item.glyph} size={16} className="nav-ico" />
                    <span className="nav-label">{t(item.label)}</span>
                    {navCount[item.id]
                      ? <span className={`nav-badge ${item.id === 'overview' ? 'signal' : ''}`}>{navCount[item.id]}</span>
                      : null}
                  </button>
                ))}
              </div>
            ))}
          </nav>

          <div className="rail-foot">
            <div className="rail-meta"><span>{t('rail.policyVersion')}</span><code>{state.data?.policyVersion.slice(0, 8) ?? '…'}</code></div>
            <div className="rail-meta"><span>{t('rail.judge')}</span><code className="truncate">{state.data?.judge.name ?? '…'}</code></div>
            <div className="rail-meta"><span>{t('rail.pendingEffects')}</span><code className="num">{state.data?.pendingEffects ?? 0}</code></div>
            <div className="rail-tools">
              <button type="button" className="rail-tool" title={t('app.language')} aria-label={t('app.language')} onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
                <Icon name="globe" size={12} /><span>{LANGUAGE_NAME[lang === 'zh' ? 'en' : 'zh']}</span>
              </button>
              <button type="button" className="rail-tool" title={t('help.shortcut')} aria-label={t('help.shortcut')} onClick={() => setHelp(true)}>
                <Icon name="help" size={12} /><span>{t('help.shortcut')}</span>
              </button>
            </div>
          </div>
        </aside>

        <div className="main">
          <header className="topbar">
            <div className="page-heading">
              <h1>{t(page.label)}</h1>
              <span className="lede-text">{t(page.lede)}</span>
            </div>
            <span className="topbar-spacer" />

            <div className="top-actions">
              <div className="search" ref={searchBox}>
                <Icon name="search" size={14} />
                <input
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  onFocus={() => setSearchFocus(true)}
                  type="search"
                  placeholder={t('search.placeholder')}
                  aria-label={t('search.aria')}
                  aria-keyshortcuts="/ Control+K Meta+K"
                  title={t('search.shortcut')}
                  aria-expanded={searchOpen}
                  aria-controls="search-results"
                  onKeyDown={event => {
                    if (event.key === 'Escape') { setQuery(''); setSearchFocus(false); return }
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
                    if (search.data?.tickets[0]) searchGo('execution', search.data.tickets[0].id)
                    else if (search.data?.decisions[0]) searchGo('eval', search.data.decisions[0].id)
                    else if (search.data?.threads[0]) searchGo('trigger', search.data.threads[0].key)
                    else if (search.data?.triggers[0]) searchGo('trigger', search.data.triggers[0].threadKey)
                  }}
                />
                {query ? null : <kbd aria-hidden="true">/</kbd>}
                {searchOpen ? (
                  <div className="search-pop" id="search-results" role="region" aria-label={t('search.aria')}
                    onKeyDown={event => {
                      if (event.key === 'Escape') {
                        setQuery('')
                        setSearchFocus(false)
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
                    {!query.trim() ? (
                      <>
                        <div className="search-recent-head">
                          <h4>{t('search.recent')}</h4>
                          {recent.length ? (
                            <button type="button" className="search-clear" onClick={clearRecent}>{t('search.recent.clear')}</button>
                          ) : null}
                        </div>
                        {recent.length ? recent.map(item => (
                          <button type="button" key={item} onClick={() => setQuery(item)}>
                            <div className="truncate">{item}</div>
                          </button>
                        )) : <div className="empty">{t('search.recent.empty')}</div>}
                      </>
                    ) : search.data ? (
                      <>
                        {search.data.tickets.length ? (
                          <>
                            <h4>{t('search.tickets')}</h4>
                            {search.data.tickets.map(ticket => (
                              <button type="button" key={ticket.id} onClick={() => searchGo('execution', ticket.id)}>
                                <div><Highlight text={ticket.title} needle={query} /></div>
                                <div className="sub mono">{ticket.id.slice(0, 10)} · {ago(ticket.updatedAt, t)}</div>
                              </button>
                            ))}
                          </>
                        ) : null}
                        {search.data.decisions.length ? (
                          <>
                            <h4>{t('search.decisions')}</h4>
                            {search.data.decisions.map(decision => {
                              const needle = query.trim().toLowerCase()
                              const context = decision.audit?.intentEvidence?.toLowerCase().includes(needle)
                                ? decision.audit.intentEvidence
                                : decision.audit?.ruleAssessments?.find(rule => rule.reason.toLowerCase().includes(needle))?.reason
                              return (
                                <button type="button" key={decision.id} onClick={() => searchGo('eval', decision.id)}>
                                  <div className="truncate"><Highlight text={decision.reason} needle={query} /></div>
                                  {context ? <div className="sub truncate"><Highlight text={context} needle={query} /></div> : null}
                                  <div className="sub mono">{decision.threadLabel} · {decision.reasonCodes.join(', ')}</div>
                                </button>
                              )
                            })}
                          </>
                        ) : null}
                        {search.data.threads.length ? (
                          <>
                            <h4>{t('search.threads')}</h4>
                            {search.data.threads.map(thread => (
                              <button type="button" key={thread.key} onClick={() => searchGo('trigger', thread.key)}>
                                <div><Highlight text={thread.label} needle={query} /></div>
                                <div className="sub mono">{thread.key}</div>
                              </button>
                            ))}
                          </>
                        ) : null}
                        {search.data.triggers.length ? (
                          <>
                            <h4>{t('search.triggers')}</h4>
                            {search.data.triggers.map(trigger => (
                              <button type="button" key={trigger.id} onClick={() => searchGo('trigger', trigger.threadKey)}>
                                <div className="truncate"><Highlight text={trigger.text} needle={query} /></div>
                                <div className="sub">{trigger.actor} · {ago(trigger.at, t)}</div>
                              </button>
                            ))}
                          </>
                        ) : null}
                        {!search.data.tickets.length && !search.data.threads.length && !search.data.triggers.length && !search.data.decisions.length
                          ? <div className="empty">{t('search.empty')}</div> : null}
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {state.data ? (
                <>
                  <button type="button" className="chip clickable mode-chip" title={t('status.modeHint')} onClick={() => go('settings', 'eval')}>
                    <span className="mini-dot amber" aria-hidden="true" />{t('status.mode')} <b>{state.data.mode}</b>
                  </button>
                  <button type="button" className={`chip clickable ${problems ? 'warn' : 'ok'}`}
                    title={problems ? t('status.problemsHint') : t('status.okHint')} onClick={() => go('settings', 'health')}>
                    <span className={`mini-dot ${problems ? 'red' : 'teal'}`} aria-hidden="true" />
                    {problems ? t('status.problems', { count: problems }) : t('status.ok')}
                  </button>
                  <button type="button" className="btn-solid" title={t('status.pausedHint')} aria-pressed={state.data.paused}
                    onClick={() => void togglePause()}>
                    <Icon name={state.data.paused ? 'play' : 'pause'} size={12} />
                    {state.data.paused ? t('ex.resume') : t('ex.pause')}
                  </button>
                  <button type="button" className="icon-btn" title={t('app.copyLink')} aria-label={t('app.copyLink')} onClick={() => void copyLink()}>
                    <Icon name="copy" size={13} />
                  </button>
                </>
              ) : (
                <button type="button" className="icon-btn" title={t('app.copyLink')} aria-label={t('app.copyLink')} onClick={() => void copyLink()}>
                  <Icon name="copy" size={13} />
                </button>
              )}
            </div>
          </header>

          {state.data?.paused ? (
            <div className="pause-banner" role="status">
              <Icon name="pause" size={14} />
              <span>{t('status.pausedBanner')}</span>
              <Btn size="sm" variant="primary" onClick={() => void togglePause()}>{t('ex.resume')}</Btn>
            </div>
          ) : null}
          <main className="canvas" id="main-content" tabIndex={-1}>
            <div className="canvas-inner">
              {route.page === 'overview' ? <OverviewPage {...shared} /> : null}
              {route.page === 'conversations' ? <ConversationsPage {...shared} /> : null}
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
            <button type="button" className="btn sm quiet" style={{ color: 'inherit', marginLeft: 8 }} onClick={state.reload}>{t('retry')}</button>
          </div>
        ) : null}
        <Confirm
          open={!!pendingRoute}
          danger
          title={t('unsaved.title')}
          body={t('unsaved.body')}
          confirmLabel={t('unsaved.confirm')}
          onCancel={() => setPendingRoute(undefined)}
          onConfirm={() => { const next = pendingRoute; setPendingRoute(undefined); if (next) navigate(next.page, next.param, next.query) }}
        />
        <Confirm
          open={!!pendingProject}
          danger
          title={t('unsaved.title')}
          body={t('unsaved.body')}
          confirmLabel={t('unsaved.confirm')}
          onCancel={() => setPendingProject(undefined)}
          onConfirm={() => { const next = pendingProject; setPendingProject(undefined); if (next) { setProject(next); window.location.reload() } }}
        />
        <Modal open={help} title={t('help.title')} onClose={() => setHelp(false)}>
          <dl className="shortcuts">
            <div className="shortcut"><dt><kbd>/</kbd><kbd>Ctrl/⌘ K</kbd></dt><dd>{t('help.search')}</dd></div>
            <div className="shortcut"><dt><kbd>J</kbd><kbd>K</kbd></dt><dd>{t('help.move')}</dd></div>
            <div className="shortcut"><dt><kbd>Enter</kbd></dt><dd>{t('help.open')}</dd></div>
            <div className="shortcut"><dt><kbd>Esc</kbd></dt><dd>{t('help.close')}</dd></div>
            <div className="shortcut"><dt><kbd>?</kbd></dt><dd>{t('help.help')}</dd></div>
          </dl>
        </Modal>
      </div>
    </>
  )
}

export { PAGES }
export type { PageId }
