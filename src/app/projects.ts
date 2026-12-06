/**
 * The project registry: the one small file that says which repositories this panel watches.
 *
 * Each project owns an independent state directory, so its Sources, settings, tickets and workers cannot see another
 * project's. The registry itself lives beside the default state directory, because it is the map to those directories,
 * not part of any one of them.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import type { RouterView } from './router-monitor.ts'
import type { ConversationsView } from './conversations.ts'

/** One watched repository. `root` is the checkout a worker may act in; it is never inferred from a Ticket's work dir. */
export interface ProjectRecord {
  id: string
  name: string
  root: string
  stateDir: string
  createdAt: string
}

/** What the panel needs to render a project card or picker, derived from its live Runtime. */
export interface ProjectSummary {
  id: string
  name: string
  root: string
  createdAt: string
  healthy: boolean
  problems: number
  needsPerson: number
  running: number
  open: number
  mode: string
  paused: boolean
  error?: string
}

export interface ProjectsView {
  projects: ProjectSummary[]
  defaultId: string
}

export type Received = 'stored' | 'duplicate' | 'filtered' | 'ignored'
export interface RoutedEvent { projectId: string; received: Received }
export interface RouteEvent {
  payload: Record<string, unknown>
  headers: Record<string, string | undefined>
  rawBody?: string
}

/** The small surface the HTTP layer needs to manage projects without knowing how they are hosted. */
export interface ProjectAdmin {
  list(): ProjectsView
  create(draft: ProjectDraft): Promise<ProjectSummary>
  update(id: string, draft: Partial<ProjectDraft>): Promise<ProjectSummary>
  /** Route one inbound event to the project whose Source owns it. */
  route(source: string, event: RouteEvent, projectHint?: string): Promise<RoutedEvent>
  /** Ingress routes, counters, and the bounded recent-event log. */
  router(): RouterView
  /** Read every project's forum without merging their write sides. */
  conversations(input?: { project?: string; source?: string; room?: string; topic?: string; before?: string; limit?: number }): ConversationsView
}

/** The fields a person can set after a project exists. */
export interface ProjectDraft {
  name: string
  root: string
}

interface RegistryFile {
  version: 1
  projects: ProjectRecord[]
}

const FILE = 'projects.json'
const NAME_LIMIT = 80

const checkName = (value: unknown): string => {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error('Project name is required')
  if (name.length > NAME_LIMIT) throw new Error(`Project name is longer than ${NAME_LIMIT} characters`)
  return name
}

/** A root must be an absolute directory that exists: a typo should fail in settings, not in a worker turn. */
const checkRoot = (value: unknown): string => {
  const root = typeof value === 'string' ? value.trim() : ''
  if (!root) throw new Error('Project root is required')
  if (!isAbsolute(root)) throw new Error('Project root must be an absolute path')
  let found
  try { found = statSync(root) } catch { throw new Error(`Project root does not exist: ${root}`) }
  if (!found.isDirectory()) throw new Error(`Project root is not a directory: ${root}`)
  return root
}

const readFile = (file: string): RegistryFile | undefined => {
  if (!existsSync(file)) return undefined
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as RegistryFile
  if (!parsed || !Array.isArray(parsed.projects)) throw new Error(`${file} is not a project registry`)
  return parsed
}

export class ProjectStore {
  readonly baseStateDir: string
  readonly file: string
  private projects: ProjectRecord[]
  private readonly envRoot: string

  constructor(baseStateDir: string) {
    this.baseStateDir = baseStateDir
    this.file = join(baseStateDir, FILE)
    this.envRoot = resolve(process.env.DSH_SUPERAGENT_ROOT ?? process.cwd())
    mkdirSync(baseStateDir, { recursive: true })
    const stored = readFile(this.file)
    this.projects = stored?.projects ?? []
    if (!this.projects.length) {
      // The first project is the state directory that already existed. This is what makes an upgrade preserve every
      // ticket, setting and Source block instead of starting a second, empty workspace next to them.
      this.projects = [{
        id: 'default',
        name: '默认项目',
        root: this.envRoot,
        stateDir: baseStateDir,
        createdAt: new Date().toISOString(),
      }]
      this.save()
    }
    // A registry with no default would leave the global API without a runtime to serve it.
    if (!this.projects.some(project => project.id === 'default')) {
      this.projects[0] = { ...this.projects[0]!, id: 'default' }
      this.save()
    }
  }

  all(): readonly ProjectRecord[] { return this.projects }
  get(id: string): ProjectRecord | undefined { return this.projects.find(project => project.id === id) }
  defaultId(): string { return 'default' }

  create(draft: ProjectDraft): ProjectRecord {
    const name = checkName(draft.name)
    const root = checkRoot(draft.root)
    const id = `p-${randomUUID().slice(0, 8)}`
    const stateDir = join(this.baseStateDir, 'projects', id)
    const project: ProjectRecord = { id, name, root, stateDir, createdAt: new Date().toISOString() }
    this.projects.push(project)
    try { this.save() } catch (error) { this.projects.pop(); throw error }
    return project
  }

  /** Change a project's label or root. Only the registry and the live Runtime are touched; an existing work dir stays. */
  update(id: string, draft: Partial<ProjectDraft>): ProjectRecord {
    const project = this.get(id)
    if (!project) throw new Error(`Unknown project ${id}`)
    const next: ProjectRecord = {
      ...project,
      ...draft.name === undefined ? {} : { name: checkName(draft.name) },
      ...draft.root === undefined ? {} : { root: checkRoot(draft.root) },
    }
    const index = this.projects.indexOf(project)
    this.projects[index] = next
    try { this.save() } catch (error) { this.projects[index] = project; throw error }
    return next
  }

  /** Roll back a project whose Runtime could not start. The directory is left alone: it may contain diagnostics. */
  remove(id: string): void {
    const before = this.projects
    this.projects = this.projects.filter(project => project.id !== id)
    try { this.save() } catch { this.projects = before }
  }

  private save(): void {
    const body: RegistryFile = { version: 1, projects: this.projects }
    const temporary = `${this.file}.tmp`
    writeFileSync(temporary, JSON.stringify(body, null, 2))
    renameSync(temporary, this.file)
  }
}
