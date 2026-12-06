/**
 * The project host: one process, one panel, and one Runtime per watched repository.
 *
 * Runtimes are isolated on purpose. Each project has its own SQLite file, Sources, settings and worker directories, so a
 * broken GitHub token or an experimental Source in one project cannot change another project's Policy. The panel picks a
 * project per request; the registry only decides where each Runtime's state lives and which checkout its workers use.
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createApi, json, type ApiHandler } from './http.ts'
import { Runtime, type RuntimeOptions } from './runtime.ts'
import { createViews } from './views.ts'
import { ProjectStore, type ProjectAdmin, type ProjectDraft, type ProjectRecord, type ProjectSummary, type ProjectsView, type RouteEvent, type RoutedEvent } from './projects.ts'
import { RouterLog, type RouterRoute, type RouterView } from './router-monitor.ts'
import type { ConversationMessage, ConversationRoom, ConversationsView } from './conversations.ts'
import type { Localized } from './sources/kind.ts'

const asLocalized = (value: Localized | string): Localized =>
  typeof value === 'string' ? { zh: value, en: value } : value

export interface ProjectHostOptions extends Omit<RuntimeOptions, 'stateDir' | 'projectRoot'> {
  baseStateDir: string
}

export class ProjectHost implements ProjectAdmin {
  readonly store: ProjectStore
  private readonly runtimeOptions: Omit<RuntimeOptions, 'stateDir' | 'projectRoot'>
  private readonly runtimes = new Map<string, Runtime>()
  private readonly errors = new Map<string, string>()
  private readonly handlers = new Map<string, ApiHandler>()
  private readonly routerLog: RouterLog
  private started = false

  constructor(options: ProjectHostOptions) {
    const { baseStateDir, ...runtimeOptions } = options
    this.store = new ProjectStore(baseStateDir)
    this.routerLog = new RouterLog(baseStateDir)
    this.runtimeOptions = runtimeOptions
  }

  /** Start every registered project. One broken project is isolated; the default project must start or the panel has no API. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    for (const record of this.store.all()) {
      try {
        const runtime = await this.startRuntime(record)
        this.runtimes.set(record.id, runtime)
        this.errors.delete(record.id)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.errors.set(record.id, message)
        if (record.id === this.store.defaultId()) throw error
      }
    }
  }

  private async startRuntime(record: ProjectRecord): Promise<Runtime> {
    const runtime = new Runtime({
      ...this.runtimeOptions,
      stateDir: record.stateDir,
      projectRoot: record.root,
    })
    await runtime.start()
    return runtime
  }

  list(): ProjectsView {
    return {
      defaultId: this.store.defaultId(),
      projects: this.store.all().map(record => this.summary(record)),
    }
  }

  async create(draft: ProjectDraft): Promise<ProjectSummary> {
    const record = this.store.create(draft)
    try {
      const runtime = await this.startRuntime(record)
      this.runtimes.set(record.id, runtime)
      this.errors.delete(record.id)
      return this.summary(record)
    } catch (error) {
      this.store.remove(record.id)
      throw error
    }
  }

  async update(id: string, draft: Partial<ProjectDraft>): Promise<ProjectSummary> {
    const record = this.store.update(id, draft)
    if (draft.root !== undefined) this.runtimes.get(id)?.setProjectRoot(record.root)
    return this.summary(record)
  }

  /**
   * Route a central webhook event to its project. A GitHub event names `repository.full_name`, which must match exactly
   * one enabled GitHub Source; other Source kinds either name a project in `X-Superagent-Project` or have exactly one
   * enabled instance. The target Runtime still validates its own webhook secret and deduplicates by delivery id.
   */
  async route(source: string, event: RouteEvent, projectHint?: string): Promise<RoutedEvent> {
    const at = new Date().toISOString()
    try {
      const target = this.resolveRoute(source, event, projectHint)
      const runtime = this.runtimes.get(target.projectId)
      if (!runtime) throw new Error(`Unknown project ${target.projectId}`)
      const received = await runtime.registry.ingest(target.sourceId, event)
      runtime.passes.wake()
      this.routerLog.append({
        at, source, sourceId: target.sourceId, projectId: target.projectId, projectName: target.projectName,
        ...this.identifierOf(target.kind, event) ? { identifier: this.identifierOf(target.kind, event) } : {},
        result: received,
      })
      return { projectId: target.projectId, received }
    } catch (error) {
      this.routerLog.append({
        at, source, result: 'error', error: error instanceof Error ? error.message : String(error),
        ...this.projectHint(projectHint) ? { projectId: projectHint!.trim() } : {},
      })
      throw error
    }
  }

  /** The router's own status: every configured event Source, the last result on it, and the bounded event log. */
  router(): RouterView {
    const { counters, recent } = this.routerLog.view()
    const routes: RouterRoute[] = []
    for (const record of this.store.all()) {
      const runtime = this.runtimes.get(record.id)
      if (!runtime) continue
      for (const instance of runtime.registry.instances()) {
        if (!instance.kind.ingest) continue
        const last = recent.find(event => event.projectId === record.id && event.sourceId === instance.id)
        routes.push({
          projectId: record.id,
          projectName: record.name,
          sourceId: instance.id,
          kind: instance.kind.id,
          identifier: this.routeIdentifier(instance.kind.id, instance.config),
          enabled: instance.enabled,
          ...last ? {
            lastAt: last.at,
            lastResult: last.result,
            ...last.error ? { lastError: last.error } : {},
          } : {},
        })
      }
    }
    return { counters, routes, recent }
  }

  private resolveRoute(source: string, event: RouteEvent, projectHint?: string): {
    projectId: string; projectName: string; sourceId: string; kind: string
  } {
    const hint = projectHint?.trim()
    if (hint) {
      const runtime = this.runtimes.get(hint)
      if (!runtime) throw new Error(`Unknown project ${hint}`)
      const instance = runtime.registry.instances().find(item => item.enabled && (item.id === source || item.kind.id === source))
      if (!instance) throw new Error(`Project ${hint} has no enabled ${source} Source`)
      const record = this.store.get(hint)
      return { projectId: hint, projectName: record?.name ?? hint, sourceId: instance.id, kind: instance.kind.id }
    }
    const candidates: { projectId: string; projectName: string; sourceId: string; kind: string }[] = []
    for (const record of this.store.all()) {
      const runtime = this.runtimes.get(record.id)
      if (!runtime) continue
      for (const instance of runtime.registry.instances()) {
        if (!instance.enabled) continue
        if (instance.id !== source && instance.kind.id !== source) continue
        if (!this.matches(instance.kind.id, instance.config, event)) continue
        candidates.push({ projectId: record.id, projectName: record.name, sourceId: instance.id, kind: instance.kind.id })
      }
    }
    if (candidates.length === 1) return candidates[0]!
    if (!candidates.length) throw new Error(`No project accepts this ${source} event`)
    throw new Error(`Several projects accept this ${source} event; name one with X-Superagent-Project`)
  }

  /** GitHub events carry their repository; other kinds are matched by an explicit project or uniqueness. */
  private matches(kind: string, config: Record<string, unknown>, event: RouteEvent): boolean {
    if (kind !== 'github') return true
    const repository = event.payload.repository
    const fullName = repository && typeof repository === 'object'
      ? (repository as Record<string, unknown>).full_name
      : undefined
    const repo = typeof config.repo === 'string' ? config.repo : ''
    return typeof fullName === 'string' && fullName.toLowerCase() === repo.toLowerCase()
  }

  private identifierOf(kind: string, event: RouteEvent): string | undefined {
    if (kind !== 'github') return undefined
    const repository = event.payload.repository
    const fullName = repository && typeof repository === 'object'
      ? (repository as Record<string, unknown>).full_name
      : undefined
    return typeof fullName === 'string' ? fullName : undefined
  }

  private routeIdentifier(kind: string, config: Record<string, unknown>): string {
    if (kind === 'github') return typeof config.repo === 'string' ? config.repo : '—'
    if (kind === 'hook') {
      const threads = Array.isArray(config.threads) ? config.threads : []
      const ids = threads.flatMap(thread => thread && typeof thread === 'object' && typeof (thread as Record<string, unknown>).id === 'string'
        ? [(thread as Record<string, unknown>).id as string] : [])
      return ids.length ? ids.join(', ') : '—'
    }
    return '—'
  }

  private projectHint(projectHint?: string): boolean {
    return !!projectHint?.trim()
  }

  /**
   * Read every project's forum without merging ownership: each message remembers its project, Source and room so the panel
   * can show a cross-project inbox and send the opener back to that project's own conversation.
   */
  conversations(input: {
    project?: string; source?: string; room?: string; topic?: string; before?: string; limit?: number
  } = {}): ConversationsView {
    const limit = Math.min(200, Math.max(1, input.limit ?? 100))
    const projects = this.store.all().map(record => ({ id: record.id, name: record.name, root: record.root }))
    const rooms: ConversationRoom[] = []
    const messages: ConversationMessage[] = []
    let hasMore = false
    const selectedProject = input.project?.trim()
    const selectedSource = input.source?.trim()
    const selectedRoom = input.room?.trim()
    const topic = input.topic?.trim() || undefined

    for (const record of this.store.all()) {
      if (selectedProject && record.id !== selectedProject) continue
      const runtime = this.runtimes.get(record.id)
      if (!runtime) continue
      for (const instance of runtime.registry.instances()) {
        if (instance.kind.id !== 'forum' || !instance.enabled) continue
        if (selectedSource && instance.id !== selectedSource) continue
        const counts = new Map(runtime.store.forumRooms(instance.id).map(room => [room.room, room]))
        const labels = new Map<string, Localized>()
        for (const scope of instance.scopes) labels.set(scope.id, asLocalized(scope.label))
        for (const room of counts.keys()) if (!labels.has(room)) labels.set(room, asLocalized(room))
        const names = new Set([...counts.keys(), ...labels.keys()])
        for (const room of names) {
          if (selectedRoom && room !== selectedRoom) continue
          const count = counts.get(room)
          const label = labels.get(room) ?? asLocalized(room)
          rooms.push({
            projectId: record.id, projectName: record.name, sourceId: instance.id,
            sourceTitle: instance.kind.title, room, roomLabel: label,
            messages: count?.messages ?? 0,
            ...count?.lastAt ? { lastAt: count.lastAt } : {},
          })
          if (selectedRoom) {
            // A selected room is read as a page, with the same cursor shape as the project's own conversation.
            const page = runtime.store.forumMessages(instance.id, room, topic, limit + 1, input.before)
            const more = page.length > limit
            hasMore ||= more
            const visible = page.slice(more ? 1 : 0)
            for (const message of visible) messages.push(this.conversationMessage(record, instance.id, instance.kind.title, room, label, message))
          } else {
            // The unfiltered view is a recent stream, not an entire history: take the newest few from each room.
            for (const message of runtime.store.forumMessages(instance.id, room, topic, 25)) {
              messages.push(this.conversationMessage(record, instance.id, instance.kind.title, room, label, message))
            }
          }
        }
      }
    }
    messages.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    rooms.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''))
    const visible = selectedRoom ? messages : messages.slice(-limit)
    return {
      projects, rooms, messages: visible, hasMore,
      ...selectedRoom ? { room: selectedRoom } : {},
      ...selectedProject ? { projectId: selectedProject } : {},
    }
  }

  private conversationMessage(
    record: ProjectRecord, sourceId: string, sourceTitle: Localized, room: string, roomLabel: Localized,
    message: { id: string; actor: string; actorName?: string; human: boolean; text: string; at: string; topic?: string; addressed?: string },
  ): ConversationMessage {
    return {
      projectId: record.id, projectName: record.name, sourceId, sourceTitle, room, roomLabel,
      id: message.id, actor: message.actor, human: message.human, text: message.text, at: message.at,
      ...message.actorName ? { actorName: message.actorName } : {},
      ...message.topic ? { topic: message.topic } : {},
      ...message.addressed ? { addressed: message.addressed } : {},
    }
  }

  private summary(record: ProjectRecord): ProjectSummary {
    const runtime = this.runtimes.get(record.id)
    const error = this.errors.get(record.id)
    if (!runtime) {
      return {
        id: record.id, name: record.name, root: record.root, createdAt: record.createdAt,
        healthy: false, problems: 0, needsPerson: 0, running: 0, open: 0, mode: 'off', paused: false,
        ...error ? { error } : {},
      }
    }
    const views = createViews(runtime)
    const overview = views.overview()
    const state = views.state()
    return {
      id: record.id, name: record.name, root: record.root, createdAt: record.createdAt,
      healthy: overview.problems.length === 0,
      problems: overview.problems.length,
      needsPerson: overview.needsPerson.length,
      running: overview.load.active,
      open: overview.load.open,
      mode: state.mode,
      paused: state.paused,
    }
  }

  private apiFor(id: string): ApiHandler {
    let api = this.handlers.get(id)
    if (!api) {
      const runtime = this.runtimes.get(id)
      if (!runtime) throw new Error(`Unknown project ${id}`)
      api = createApi(runtime, this)
      this.handlers.set(id, api)
    }
    return api
  }

  /** Select the project named by `?project=`, defaulting to the first project. */
  handle(): (request: IncomingMessage, response: ServerResponse) => Promise<boolean> {
    return async (request, response) => {
      let url: URL
      try {
        url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)
      } catch {
        // Let the default Runtime's API turn the malformed URL into its normal 400 response.
        return this.apiFor(this.store.defaultId())(request, response)
      }
      if (!url.pathname.startsWith('/api/')) return false
      // Project management is global: it must be reachable even when the URL names no project.
      const id = url.pathname.startsWith('/api/projects')
        ? this.store.defaultId()
        : (url.searchParams.get('project')?.trim() || this.store.defaultId())
      if (!this.runtimes.has(id)) {
        json(response, 404, { error: `Unknown project ${id}` })
        return true
      }
      return this.apiFor(id)(request, response)
    }
  }

  async stop(): Promise<void> {
    const runtimes = [...this.runtimes.values()]
    this.runtimes.clear()
    this.handlers.clear()
    await Promise.allSettled(runtimes.map(runtime => runtime.stop()))
  }
}
