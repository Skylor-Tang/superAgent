/**
 * The Runtime: the composition root, and the only place the parts are wired together.
 *
 * It contains no domain rules. It opens the store, builds each part, attaches the narrow roles they need, and starts the
 * clock. Startup also resumes what a crash interrupted: a running Assignment is reported interrupted so it restarts with a
 * recovery note, rather than silently continuing as if nothing happened.
 */
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { Engine } from '../core/engine.ts'
import { UserError } from '../core/errors.ts'
import type { DomainEvent } from '../core/ports.ts'
import type { Ticket } from '../core/model.ts'
import { DEFAULTS, settingsPolicy } from './policy.ts'
import { Store } from './store.ts'
import { HealthBoard } from './health.ts'
import { Effects } from './effects.ts'
import { SourceRegistry } from './registry.ts'
import { Settings } from './settings.ts'
import { Outbox } from './outbox.ts'
import { LocalExecutor, ticketName } from './executor.ts'
import { MasterAssessor, heuristicJudge, llmConfigFromEnv, llmJudge, type Judge } from './assessor.ts'
import { Router } from './router.ts'
import { loadPrompts, recordPromptLoad, type PromptState } from './prompts.ts'
import { resolveEndpoint } from './llm.ts'
import { probeEndpoint } from './probe.ts'
import { Passes } from './passes.ts'
import { forumSource, forumThreadId } from './sources/forum.ts'
import { githubSource } from './sources/github.ts'
import { hookSource } from './sources/hook.ts'

export interface RuntimeOptions {
  stateDir: string
  /** Seed a forum Source and an allowed sender on first start, so the panel has something true to show. */
  seed?: boolean
  /** Override the judge, which tests do to keep the pipeline deterministic. */
  judge?: Judge
  /** Where the prompt files live; `<cwd>/prompts` unless SUPERAGENT_PROMPTS_DIR says otherwise. */
  promptsDir?: string
  /** Encrypts stored model/source secrets; `SUPERAGENT_SECRET_KEY` unless a test pins one. */
  secretKey?: string
  /** The checkout a worker may act in; the project registry supplies it, and the panel can change it. */
  projectRoot?: string
  /**
   * Extra `Host` headers the API accepts besides loopback, for a reverse proxy or a tunnel. Empty by default: a panel on
   * this machine stays reachable only by its own address unless a deployment explicitly widens it.
   */
  allowedHosts?: readonly string[]
  now?: () => string
}

type RoutePayload = { triggerId: string }

export class Runtime {
  readonly stateDir: string
  private projectRootValue: string
  readonly store: Store
  readonly health = new HealthBoard()
  /** Loopback always works; these are the extra `Host` values a proxy or tunnel may present. */
  readonly allowedHosts: ReadonlySet<string>
  readonly effects: Effects
  readonly registry: SourceRegistry
  readonly settings: Settings
  readonly outbox: Outbox
  readonly executor: LocalExecutor
  readonly assessor: MasterAssessor
  readonly router: Router
  readonly passes: Passes
  readonly engine: Engine
  /** A judge a test pins, so the pipeline stays deterministic whatever the settings say. */
  private readonly judgeOverride?: Judge
  /** The last configured judge, reused until its endpoint or prompt fingerprint changes. */
  private judgeCache?: { key: string; judge: Judge }
  /** The prompt files this process reads, and where each came from. */
  readonly prompts: PromptState
  private started = false
  private stopping?: Promise<void>

  constructor(options: RuntimeOptions) {
    this.stateDir = options.stateDir
    this.projectRootValue = options.projectRoot ?? process.env.DSH_SUPERAGENT_ROOT ?? process.cwd()
    mkdirSync(options.stateDir, { recursive: true })
    const configuredHosts = options.allowedHosts ?? (process.env.SUPERAGENT_ALLOWED_HOSTS ?? '').split(',')
    this.allowedHosts = new Set(configuredHosts.map(value => value.trim().toLowerCase()).filter(Boolean))
    this.store = new Store(join(options.stateDir, 'superagent.sqlite'))
    this.health.claim('runtime', 'the pass scheduler', 'runtime')
    this.health.claim('review', 'the review thread', 'runtime')

    let settingsRef: Settings | undefined
    this.registry = new SourceRegistry(this.store, this.health, () => settingsRef!.current())
    this.registry.register(forumSource)
    this.registry.register(hookSource)
    this.registry.register(githubSource)
    this.settings = new Settings(this.store, this.registry, this.health,
      options.secretKey ?? process.env.SUPERAGENT_SECRET_KEY)
    settingsRef = this.settings
    // Paused processing holds every durable effect: assessments, launches, deliveries and replies.
    this.effects = new Effects(this.store, this.health, () => this.settings.current().paused)

    // The judge reads files, so the words it reads are loaded and recorded before it can answer anything.
    this.prompts = this.loadPrompts(options.promptsDir)
    this.judgeOverride = options.judge
    this.outbox = new Outbox(this.store, this.registry, this.health, this.effects)
    this.executor = new LocalExecutor({
      store: this.store, effects: this.effects, engine: () => this.engine, settings: () => this.settings.current(),
      health: this.health, projectRoot: () => this.projectRoot, ...options.now ? { now: options.now } : {},
      onResult: (ticket, summary) => this.openReview(ticket, summary),
    })

    this.engine = new Engine({
      repo: this.store,
      policy: () => settingsPolicy(this.settings.current(), this.registry),
      scope: this.registry,
      assessor: { request: candidate => this.assessor.request(candidate), release: evalId => this.assessor.release(evalId) },
      executor: this.executor,
      outbox: this.outbox,
      prepareTicket: (ticket, outcome) => this.prepare(ticket, outcome),
      ...options.now ? { now: options.now } : {},
      emit: event => this.onEvent(event),
    })
    this.assessor = new MasterAssessor({
      effects: this.effects, engine: () => this.engine, settings: () => this.settings.current(), judge: () => this.judge,
      health: this.health,
    })
    this.router = new Router(this.engine, this.store)
    // Routing is durable work: a stop received before a crash still reaches the Router after the restart, and a stop is
    // a control-plane action, so it remains available while processing is paused.
    this.effects.register('route', {
      concurrency: 1, ordered: true, runWhilePaused: true, backoffMs: 2_000, maxMs: 60_000,
      handler: async payload => {
        const route = payload as RoutePayload
        this.router.consider(route.triggerId)
      },
    })
    this.passes = new Passes(this.engine, this.health)

    this.registry.attach(this.engine)
    this.settings.attach(this.engine)

    if (options.seed ?? true) this.seed()
    this.ensureSourceBlocks()
    this.recordPrompts()
  }

  /** The checkout workers operate in; a project setting, not a Ticket's artifact directory. */
  get projectRoot(): string { return this.projectRootValue }
  setProjectRoot(root: string): void { this.projectRootValue = root }

  /** What the state directory costs and holds, for the health page rather than for a domain decision. */
  storage() {
    const file = join(this.stateDir, 'superagent.sqlite')
    const bytes = (suffix = ''): number => {
      try { return statSync(`${file}${suffix}`).size } catch { return 0 }
    }
    return { file, bytes: bytes(), walBytes: bytes('-wal'), shmBytes: bytes('-shm'), counts: this.store.storageCounts() }
  }

  /** A Ticket's directory and short name, decided before its first Assignment. */
  private prepare(ticket: Ticket, outcome: { name?: string }): Ticket {
    const settings = this.settings.current()
    const root = settings.executor.directory || join(this.stateDir, 'work')
    // The name may come from a model, so it is a slug, not a path: `..` cannot leave the work root and the Ticket's short
    // id keeps two Tickets with the same title from sharing a directory.
    const name = ticketName(outcome.name?.trim() || ticket.title, ticket.id)
    const directory = join(root, name)
    return {
      ...ticket,
      execution: {
        name,
        directory,
        assignment: `${ticket.title}\n\n范围：${ticket.mandate.scope}`,
      },
    }
  }

  /**
   * Give a result its own Thread in the Source's review room, and bind it to the Ticket, which is what a pull request is
   * in the original: the Ticket stays open until that Thread is closed, and a later message there reaches its worker.
   */
  private async openReview(ticket: Ticket, summary: string): Promise<void> {
    if (ticket.ended) return
    const instance = this.registry.instances().find(item => item.kind.id === 'forum' && item.enabled)
    const reviewRoom = instance?.config?.reviewRoom
    if (!instance || typeof reviewRoom !== 'string' || !reviewRoom) return
    const topic = ticket.execution?.name ?? ticket.id.slice(0, 8)
    try {
      // The agent's own message is dropped at the Source boundary; it exists so the review topic has something to say.
      await this.registry.post(instance.id, {
        scope: reviewRoom, topic, label: `验收 · ${ticket.title}`,
        actor: 'superagent', actorName: 'superagent', human: false,
        text: `${ticket.title}\n\n${summary}`,
      })
      this.engine.bindThread(ticket.id, { source: instance.id, id: forumThreadId(reviewRoom, topic) }, true,
        { label: `验收 · ${ticket.title}`, room: 'review', topic })
      this.health.ok('review', 'review thread opened')
    } catch (error) {
      // A review thread is a convenience, not a rule: without it the Ticket simply ends when its worker reports ready.
      // It is still a failure worth showing, because the person expecting a review topic otherwise has no clue why.
      this.health.fail('review', error instanceof Error ? error.message : String(error))
    }
  }

  private onEvent(event: DomainEvent): void {
    this.store.events.append({ type: event.type, at: event.at, data: event.data })
    // The effect row is written in the same transaction as the Trigger; a rollback removes it, and a commit makes routing
    // survive a restart.
    if (event.type === 'trigger.received') {
      this.effects.enqueue('route', event.data.triggerId, { triggerId: event.data.triggerId } satisfies RoutePayload)
    }
  }

  /** The first start gets one forum with two rooms and one allowed sender, so the panel can be used immediately. */
  /**
   * Load the prompt files. Reading them is enough to judge; recording the load is a settings revision, which must happen
   * after the first start has seeded its settings — otherwise the seed would see a revision and skip itself.
   */
  private loadPrompts(dir?: string): PromptState {
    const state = loadPrompts(dir ?? process.env.SUPERAGENT_PROMPTS_DIR ?? join(process.cwd(), 'prompts'))
    this.health.claim('prompts', 'the prompt files', 'prompts')
    if (state.problems.length) this.health.fail('prompts', state.problems.join('; '))
    else this.health.ok('prompts', this.promptsLabel(state))
    return state
  }

  /** Record the load as a revision when it differs from the last one, so editing a file shows up in the panel's history. */
  private recordPrompts(): void {
    const recorded = recordPromptLoad(this.store, this.prompts)
    if (recorded.revision !== undefined) this.health.ok('prompts', `${this.promptsLabel(this.prompts)} · revision ${recorded.revision}`)
  }

  private promptsLabel(state: PromptState): string {
    return (['admission', 'rules', 'replies'] as const).map(name => `${name}:${state.from[name]}`).join(' ')
  }

  /** The settings a brand-new database starts with. Source blocks are deliberately absent: each kind supplies its own. */
  private seed(): void {
    if (this.store.settingsRevision() > 0) return
    this.settings.save('policy', {
      rules: DEFAULTS.policy.rules,
      sources: {
        forum: {
          allowed: [{ id: 'mei', name: 'Mei' }, { id: 'lin', name: 'Lin' }],
          bots: [{ id: 'ci-bot', name: 'CI' }],
          admission: {},
        },
      },
    }, 0, 'sync')
    this.settings.save('eval', { mode: 'observe', timeoutSeconds: DEFAULTS.eval.timeoutSeconds }, this.settings.revision(), 'sync')
    this.settings.save('executor', DEFAULTS.executor, this.settings.revision(), 'sync')
  }

  /**
   * Give every registered kind a configuration block when the database has none for it.
   *
   * Seeding runs once, on a brand-new database. A kind added afterwards would otherwise be registered in code and absent
   * everywhere else — missing from the panel, from the admission table, and impossible to configure — which is what
   * happened to the GitHub Source on an install that predated it. The starting point lives on the kind, so adding a
   * Source stays a change in one file and reaches existing installs on their next start.
   */
  private ensureSourceBlocks(): void {
    for (const kind of this.registry.kindsList()) {
      if (!kind.defaults) continue
      if (this.store.kvGet(`settings-block:source:${kind.id}`)) continue
      const { enabled, config } = kind.defaults()
      this.settings.save(`source:${kind.id}`, { enabled, config }, this.settings.revision(), 'sync')
    }
  }

  /** Start the clock and resume what a crash interrupted. */
  async start(): Promise<void> {
    if (this.started) return
    this.started = true
    // An Eval and its deadline survived the crash, but its candidate map did not: rebuild it before pending assessment
    // effects drain, so the Eval does not have to wait for its deadline and a retry.
    this.assessor.restore(this.store.threads.active())
    this.effects.start()
    this.passes.start()
    // Resume Assignments that were running when the process stopped, oldest Ticket first, as the original does.
    for (const ticket of this.store.tickets.open().sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const running = ticket.assignments.find(assignment => assignment.state === 'running')
      if (running) this.engine.assignmentInterrupted(ticket.id, running.id)
    }
    await this.passes.run()
  }

  /** Stop once: repeated shutdown signals share the same drain instead of closing the Store twice. */
  stop(): Promise<void> {
    this.stopping ??= (async () => {
      this.assessor.stop()
      this.registry.stop()
      this.executor.stopAll('superagent stopped')
      this.passes.stop()
      await this.effects.stop()
      this.store.close()
    })()
    return this.stopping
  }

  /** Which judge answers, said plainly so the panel does not imply a model is thinking when it is not. */
  /**
   * The judge in force right now.
   *
   * Read per call rather than fixed at start, because the endpoint can change while the process runs: a setting that names
   * a key and a model wins, the environment is the fallback, and with neither the built-in heuristic answers.
   */
  get judge(): Judge {
    if (this.judgeOverride) return this.judgeOverride
    const resolved = this.judgeEndpoint()
    if (!resolved) return heuristicJudge
    const key = [resolved.from, resolved.config.baseUrl, resolved.config.model, resolved.config.apiKey, this.prompts.fingerprint].join('\0')
    if (this.judgeCache?.key === key) return this.judgeCache.judge
    const judge = llmJudge(resolved.config, { prompts: () => this.prompts.texts })
    this.judgeCache = { key, judge }
    return judge
  }

  /** Which endpoint the judge would use, and whether the panel or the environment supplied it. */
  private judgeEndpoint(): ReturnType<typeof resolveEndpoint> {
    return resolveEndpoint(this.settings.current().llm.judge, llmConfigFromEnv())
  }

  /** One end-to-end check of a saved endpoint; a probe failure is reported, not turned into a judgement failure. */
  async testLlm(role: 'judge' | 'worker'): Promise<{
    ok: boolean; model: string; from: 'panel' | 'env'; latencyMs?: number; error?: string
  }> {
    const resolved = resolveEndpoint(this.settings.current().llm[role], llmConfigFromEnv())
    if (!resolved) throw new UserError('noModel')
    try {
      const result = await probeEndpoint(resolved.config)
      return { ok: true, model: resolved.config.model, from: resolved.from, latencyMs: result.latencyMs }
    } catch (error) {
      return { ok: false, model: resolved.config.model, from: resolved.from, error: error instanceof Error ? error.message : 'Provider failed' }
    }
  }

  judgeLabel(): { name: string; detail: string } {
    if (this.judgeOverride) {
      return this.judgeOverride.name === 'llm'
        ? { name: 'llm', detail: this.judgeOverride.model ?? 'model' }
        : { name: 'heuristic', detail: '本地启发式判定（未配置模型）' }
    }
    const resolved = this.judgeEndpoint()
    if (!resolved) return { name: 'heuristic', detail: '本地启发式判定（未配置模型）' }
    return { name: 'llm', detail: `${resolved.config.model} · ${resolved.from === 'panel' ? '看板配置' : '环境变量'}` }
  }
}
