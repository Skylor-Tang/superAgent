/** The panel's only I/O: typed calls against the management API, and a hook that keeps a page fresh. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Conversation, ConversationsView, DecisionRow, HealthRow, HistoryRow, Overview, ProjectSummary, ProjectsView, RouterView, SearchResult, SettingsView, Sources, State, TicketDetail, TicketRow, ThreadDetail, ThreadRow } from './types.ts'

const PROJECT_KEY = 'superagent.project'
/** The chosen project is a browser preference, not a server setting: two tabs may watch different projects. */
let projectId = (() => {
  try { return window.localStorage.getItem(PROJECT_KEY) ?? '' } catch { return '' }
})()

export const activeProject = (): string => projectId
export const setProject = (id: string): void => {
  projectId = id
  try { window.localStorage.setItem(PROJECT_KEY, id) } catch { /* private mode still works in memory */ }
}

/** Add the active project to an API path, without touching global project management or the open health probe. */
export const projectUrl = (path: string): string => {
  if (!path.startsWith('/api/') || path.startsWith('/api/projects') || path.startsWith('/api/router') || path.startsWith('/api/conversations') || path === '/api/healthz') return path
  if (!projectId) return path
  const [base, query = ''] = path.split('?')
  const search = new URLSearchParams(query)
  search.set('project', projectId)
  return `${base}?${search.toString()}`
}

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(projectUrl(path), {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', ...init?.headers },
    signal: init?.signal ?? AbortSignal.timeout(15_000),
  })
  const text = await response.text()
  let body: (T & { error?: string }) | undefined
  try { body = text ? JSON.parse(text) as T & { error?: string } : undefined } catch { /* handled below */ }
  if (!response.ok) throw new Error(body?.error ?? (text ? `Request failed (${response.status}): ${text.slice(0, 300)}` : `Request failed (${response.status})`))
  if (!body) throw new Error('The server returned an empty response')
  return body
}

export const api = {
  projects: () => request<ProjectsView>('/api/projects'),
  router: () => request<RouterView>('/api/router'),
  conversations: (query: { project?: string; source?: string; room?: string; topic?: string; before?: string; limit?: number } = {}) => {
    const search = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) if (value !== undefined) search.set(key, String(value))
    return request<ConversationsView>(`/api/conversations${search.toString() ? `?${search.toString()}` : ''}`)
  },
  createProject: (name: string, root: string) =>
    request<ProjectSummary>('/api/projects', { method: 'POST', body: JSON.stringify({ name, root }) }),
  updateProject: (id: string, value: { name?: string; root?: string }) =>
    request<ProjectSummary>(`/api/projects/${encodeURIComponent(id)}`, { method: 'POST', body: JSON.stringify(value) }),
  projectUrl,
  state: () => request<State>('/api/state'),
  health: () => request<HealthRow[]>('/api/health'),
  overview: () => request<Overview>('/api/overview'),
  sources: () => request<Sources>('/api/sources'),
  conversation: (source: string, room: string, topic?: string, before?: string) =>
    request<Conversation>(`/api/sources/${encodeURIComponent(source)}/conversation?room=${encodeURIComponent(room)}${topic ? `&topic=${encodeURIComponent(topic)}` : ''}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  post: (source: string, body: { room: string; topic?: string; actor: string; actorName?: string; text: string; human?: boolean; addressed?: 'mention' | 'direct' }) =>
    request<{ triggerId: string }>(`/api/sources/${encodeURIComponent(source)}/posts`, { method: 'POST', body: JSON.stringify(body) }),
  threads: (filter: string, limit = 100, offset = 0) => request<{ items: ThreadRow[]; total: number }>(`/api/threads?filter=${filter}&limit=${limit}&offset=${offset}`),
  thread: (key: string, before?: string) => request<ThreadDetail>(`/api/threads/${encodeURIComponent(key)}${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  decisions: (filter: string, limit = 100, offset = 0) => request<{ items: DecisionRow[]; total: number }>(`/api/decisions?filter=${filter}&limit=${limit}&offset=${offset}`),
  decision: (id: string) => request<DecisionRow>(`/api/decisions/${encodeURIComponent(id)}`),
  dismiss: (id: string) => request<DecisionRow>(`/api/decisions/${encodeURIComponent(id)}/dismiss`, { method: 'POST' }),
  tickets: (filter: string, limit = 100, offset = 0) => request<{ items: TicketRow[]; total: number }>(`/api/tickets?filter=${filter}&limit=${limit}&offset=${offset}`),
  ticket: (id: string) => request<TicketDetail>(`/api/tickets/${encodeURIComponent(id)}`),
  ticketResult: (id: string) => request<{ text: string }>(`/api/tickets/${encodeURIComponent(id)}/result`),
  ticketLog: (id: string) => request<{ text: string }>(`/api/tickets/${encodeURIComponent(id)}/log`),
  stop: (id: string, reason?: string) => request<TicketRow>(`/api/tickets/${encodeURIComponent(id)}/stop`, { method: 'POST', body: JSON.stringify({ reason }) }),
  retry: (id: string) => request<TicketRow>(`/api/tickets/${encodeURIComponent(id)}/retry`, { method: 'POST', body: '{}' }),
  status: (id: string) => request<{ asked: boolean }>(`/api/tickets/${encodeURIComponent(id)}/status`, { method: 'POST', body: '{}' }),
  note: (id: string, text: string) => request<TicketRow>(`/api/tickets/${encodeURIComponent(id)}/note`, { method: 'POST', body: JSON.stringify({ text }) }),
  answer: (id: string, text: string) => request<TicketRow>(`/api/tickets/${encodeURIComponent(id)}/answer`, { method: 'POST', body: JSON.stringify({ text }) }),
  reply: (id: string, text: string, triggerId?: string) =>
    request<{ id: string }>(`/api/tickets/${encodeURIComponent(id)}/reply`, { method: 'POST', body: JSON.stringify({ purpose: 'answer', text, triggerId }) }),
  reevaluate: (triggerId: string) => request<{ queued: boolean }>(`/api/triggers/${encodeURIComponent(triggerId)}/reevaluate`, { method: 'POST', body: '{}' }),
  closeThread: (thread: string, outcome: 'merged' | 'closed') =>
    request<{ closed: boolean; outcome: string }>(`/api/threads/${encodeURIComponent(thread)}/close`, { method: 'POST', body: JSON.stringify({ outcome }) }),
  unsubscribe: (thread: string) => request<{ dropped: boolean }>(`/api/threads/${encodeURIComponent(thread)}/unsubscribe`, { method: 'POST', body: '{}' }),
  settings: () => request<SettingsView>('/api/settings'),
  history: () => request<HistoryRow[]>('/api/settings/history'),
  saveSettings: (block: string, value: unknown, revision: number) =>
    request<{ revision: number; policyVersion: string }>(`/api/settings/${encodeURIComponent(block)}`, { method: 'POST', body: JSON.stringify({ value, revision }) }),
  pause: (paused: boolean) => request<{ paused: boolean }>('/api/pause', { method: 'POST', body: JSON.stringify({ paused }) }),
  retryReceipt: (id: string) => request<{ retried: boolean }>(`/api/receipts/${encodeURIComponent(id)}/retry`, { method: 'POST', body: '{}' }),
  search: (query: string) => request<SearchResult>(`/api/search?q=${encodeURIComponent(query)}`),
  testLlm: (role: 'judge' | 'worker') => request<{ ok: boolean; model: string; from: 'panel' | 'env'; latencyMs?: number; error?: string }>('/api/llm/test', { method: 'POST', body: JSON.stringify({ role }) }),
  pruneReceipts: (days: number) =>
    request<{ deleted: number; before: string }>('/api/maintenance/prune-receipts', { method: 'POST', body: JSON.stringify({ days }) }),
}

export interface Query<T> { data?: T; error?: string; loading: boolean; reload: () => void }

/**
 * A small string choice remembered for this tab: filters survive navigation and reload without becoming a permanent,
 * invisible preference. A stored value that is no longer valid falls back to the page's own default.
 */
export function useStoredChoice<T extends string>(
  key: string, initial: T, allowed: readonly T[], preferred?: T,
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    if (preferred) return preferred
    try {
      const stored = window.sessionStorage.getItem(key)
      return stored && (allowed as readonly string[]).includes(stored) ? stored as T : initial
    } catch {
      return initial
    }
  })
  // A URL parameter is an explicit instruction: it wins over the remembered value and survives back/forward.
  useEffect(() => {
    if (preferred === undefined) return
    setValue(preferred)
    try { window.sessionStorage.setItem(key, preferred) } catch { /* private mode still works in memory */ }
  }, [key, preferred])
  const set = useCallback((next: T) => {
    setValue(next)
    try { window.sessionStorage.setItem(key, next) } catch { /* private mode still works in memory */ }
  }, [key])
  return [value, set]
}

/**
 * Keep a value fresh. `intervalMs` re-reads on a timer, which is how the panel stays honest about a system that changes
 * without the person touching it; a reload keeps the previous data on screen instead of flashing an empty page.
 */
export function useQuery<T>(load: () => Promise<T>, deps: unknown[], intervalMs?: number): Query<T> {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    let alive = true
    setLoading(true)
    loadRef.current()
      .then(value => { if (alive) { setData(value); setError(undefined) } })
      .catch((reason: Error) => { if (alive) setError(reason.message) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])

  useEffect(() => {
    if (!intervalMs) return
    // A hidden tab does not poll: background work should not keep a laptop awake to redraw a screen nobody is reading.
    // Becoming visible asks for one immediate read, so the first glance is fresh rather than one interval old.
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setTick(value => value + 1)
    }, intervalMs)
    const onVisible = () => {
      if (document.visibilityState === 'visible') setTick(value => value + 1)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [intervalMs])

  const reload = useCallback(() => setTick(value => value + 1), [])
  return { data, error, loading, reload }
}

/** A short-lived message at the bottom of the screen: actions confirm themselves quietly, never with a modal. */
export function useToast() {
  const [toast, setToast] = useState<{ text: string; error?: boolean }>()
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const show = useCallback((text: string, error?: boolean) => {
    setToast({ text, error })
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setToast(undefined), 3200)
  }, [])
  return { toast, show }
}
