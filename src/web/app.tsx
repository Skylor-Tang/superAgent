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
import { EvaluationPage, ExecutionPage, OverviewPage, SettingsPage, SourcePage, TriggerPage } from './pages/index.ts'
import type { PageId, PageProps } from './page.ts'

const PAGES = [
  { id: 'overview', label: '总览', glyph: 'overview', lede: '先看需要你的工单，再看系统健康与最近变化' },
  { id: 'source', label: '来源', glyph: 'source', lede: '每条事件从哪来、被谁读到、回复写回哪里' },
  { id: 'trigger', label: '触发', glyph: 'trigger', lede: '线程里的事件、去向与订阅关系' },
  { id: 'eval', label: '研判', glyph: 'eval', lede: '每一次决定、它的理由与命中的规则' },
  { id: 'execution', label: '执行', glyph: 'execution', lede: '工单的授权、阶段、投递与处理动作' },
  { id: 'settings', label: '设置', glyph: 'settings', lede: '策略、评估、执行与来源；每次保存都留版本' },
] as const

const readRoute = (): { page: PageId; param?: string } => {
  const raw = window.location.hash.replace(/^#\/?/, '')
  const [page, ...rest] = raw.split('/')
  const known = PAGES.find(item => item.id === page)?.id ?? 'overview'
  const param = rest.length ? decodeURIComponent(rest.join('/')) : undefined
  return { page: known, ...param ? { param } : {} }
}

export function App() {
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
          <div className="name">Superagent</div>
          <div className="sub">监督台 · 主动型智能体</div>
        </div>
        <nav className="rail-nav" aria-label="主导航">
          {PAGES.map(item => (
            <button key={item.id} className="nav-item" aria-current={route.page === item.id ? 'page' : undefined} onClick={() => go(item.id)}>
              <Icon name={item.glyph} size={16} className="nav-glyph" />
              <span className="nav-label">{item.label}</span>
              {navCount[item.id] ? <span className="nav-hint num">{navCount[item.id]}</span> : null}
            </button>
          ))}
        </nav>
        <div className="rail-foot">
          <div className="row spread">
            <span>策略版本</span>
            <code>{state.data?.policyVersion.slice(0, 8) ?? '…'}</code>
          </div>
          <div className="row spread">
            <span>研判</span>
            <code>{state.data?.judge.name ?? '…'}</code>
          </div>
          <div className="row spread">
            <span>待处理效果</span>
            <code className="num">{state.data?.pendingEffects ?? 0}</code>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{page.label}</h1>
          <span className="lede">{page.lede}</span>
          <span className="topbar-spacer" />

          <div className="search" ref={searchBox}>
            <Icon name="search" size={14} className="glyph" />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="搜索触发、线程、工单"
              aria-label="搜索"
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
                    <h4>工单</h4>
                    {search.data.tickets.map(ticket => (
                      <button key={ticket.id} onClick={() => go('execution', ticket.id)}>
                        <div>{ticket.title}</div>
                        <div className="sub mono">{ticket.id.slice(0, 10)} · {ago(ticket.updatedAt)}</div>
                      </button>
                    ))}
                  </>
                ) : null}
                {search.data.threads.length ? (
                  <>
                    <h4>线程</h4>
                    {search.data.threads.map(thread => (
                      <button key={thread.key} onClick={() => go('trigger', thread.key)}>
                        <div>{thread.label}</div>
                        <div className="sub mono">{thread.key}</div>
                      </button>
                    ))}
                  </>
                ) : null}
                {search.data.triggers.length ? (
                  <>
                    <h4>触发</h4>
                    {search.data.triggers.map(trigger => (
                      <button key={trigger.id} onClick={() => go('trigger', trigger.threadKey)}>
                        <div className="truncate">{trigger.text}</div>
                        <div className="sub">{trigger.actor} · {ago(trigger.at)}</div>
                      </button>
                    ))}
                  </>
                ) : null}
                {!search.data.tickets.length && !search.data.threads.length && !search.data.triggers.length
                  ? <div className="empty">没有匹配的记录</div> : null}
              </div>
            ) : null}
          </div>

          {state.data ? (
            <>
              <span className={`pill ${state.data.paused ? 'warn' : 'quiet'}`} title="暂停会停止派工、评估与回复，但仍继续记录触发">
                <Icon name={state.data.paused ? 'pause' : 'play'} size={12} />
                {state.data.paused ? '已暂停' : '运行中'}
              </span>
              <span className="pill quiet" title="接受模式决定推断类候选是否会被接单">
                模式 <b>{state.data.mode}</b>
              </span>
              <button className={`pill ${problems ? 'warn' : 'ok'} clickable`} onClick={() => go('settings')}
                title={problems ? '有一个部分连续失败，需要查看' : '没有连续失败'}>
                <span className={`dot ${problems ? 'error' : 'working'}`} />
                {problems ? `${problems} 个问题` : '无问题'}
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
          无法连接服务：{state.error}
          <button className="btn sm ghost" style={{ color: 'inherit', marginLeft: 8 }} onClick={state.reload}>重试</button>
        </div>
      ) : null}
    </div>
  )
}

export { PAGES }
export type { PageId }
