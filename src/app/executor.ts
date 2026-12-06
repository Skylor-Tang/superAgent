/**
 * The Executor: one worker per Ticket, launched as an effect and reporting through the Engine.
 *
 * The Executor is outside the domain — it has directories, processes and time — and the Assignment is the seam. Everything
 * it does that matters is reported back as a fact: the Assignment started, Inputs reached the worker, the worker read them,
 * the turn ended, or a report. The domain never learns what a shell is.
 *
 * Two backends ship: the built-in demo worker, and a configured `workerCommand` run inside the Ticket's directory (so a
 * real agent CLI plugs in without touching the domain).
 */
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Executor } from '../core/ports.ts'
import type { Assignment, Ticket, TicketInput } from '../core/model.ts'
import type { EngineForExecutor } from '../core/engine.ts'
import type { Settings } from './policy.ts'
import type { Store } from './store.ts'
import { Later, type Effects } from './effects.ts'
import { workerEnv } from './llm.ts'
import type { HealthBoard } from './health.ts'
import { reasonText } from '../core/reasons.ts'
import { UserError } from '../core/errors.ts'
import { killTree } from '../worker/process.ts'

/** The host environment a worker/prepare command may see: never the panel's Basic credentials. */
export function workerBaseEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const copy = { ...env }
  delete copy.SUPERAGENT_AUTH_USER
  delete copy.SUPERAGENT_AUTH_PASSWORD
  delete copy.SUPERAGENT_SECRET_KEY
  return copy
}

const NEEDS_CONFIRMATION = /(需要确认|确认一下|你确认|不确定|要不要|选哪个|which one|should i|do you want|can you confirm)/i
/** A prepare command runs once per Ticket; it must not hold a worker slot forever. */
const PREPARE_TIMEOUT_MS = 120_000

/**
 * Worker slots, as the one rule that decides whether a turn may start: `maxWorkers` slots hold the work a Trigger starts,
 * and one extra slot is reserved for a person's own message. A house that is full still lets a person push their request
 * forward, while an automated event waits for the next free slot.
 */
export const slotOpen = (used: number, max: number, byPerson: boolean): boolean =>
  byPerson ? used <= max : used < max

/** A directory name a person can recognise later: the title, slugged, plus the Ticket's short id. */
export function ticketName(title: string, ticketId: string): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ticket'
  return `${slug}-${ticketId.slice(0, 6)}`
}

/**
 * The Executor. `start` and `deliver` only enqueue work; `stop` aborts the turn that is running. Worker slots are counted
 * before a launch, so a slow Ticket delays only its own work, and a person's message can take the extra slot.
 */
export class LocalExecutor implements Executor {
  private readonly turns = new Map<string, AbortController>()
  /** Tickets holding a slot from launch or wake until their turn ends, including preparation. */
  private readonly busy = new Set<string>()
  private readonly store: Store
  private readonly effects: Effects
  private readonly engine: () => EngineForExecutor
  private readonly settings: () => Settings
  private readonly health: HealthBoard
  private readonly now: () => string
  private readonly projectRoot?: () => string
  private readonly onResult?: (ticket: Ticket, summary: string) => Promise<void> | void

  constructor(options: {
    store: Store; effects: Effects; engine: () => EngineForExecutor; settings: () => Settings
    health: HealthBoard; now?: () => string
    /** The checkout this Runtime's workers act in; read per turn so a project setting can change without a restart. */
    projectRoot?: () => string
    /** Awaited before a `ready` report, so the result can get its own Thread and the Ticket can follow it. */
    onResult?: (ticket: Ticket, summary: string) => Promise<void> | void
  }) {
    this.store = options.store
    this.effects = options.effects
    this.engine = options.engine
    this.settings = options.settings
    this.health = options.health
    this.projectRoot = options.projectRoot
    this.now = options.now ?? (() => new Date().toISOString())
    this.onResult = options.onResult
    this.effects.register('launch', {
      concurrency: 10,
      backoffMs: 5_000,
      maxMs: 300_000,
      handler: payload => this.launch((payload as { ticketId: string; assignmentId: string })),
    })
    this.effects.register('delivery', {
      concurrency: 4,
      backoffMs: 2_000,
      maxMs: 60_000,
      handler: payload => this.deliverInputs((payload as { ticketId: string; assignmentId: string })),
    })
    this.health.claim('worker', 'the executor', 'executor')
  }

  start(ticket: Ticket, assignment: Assignment): void {
    this.effects.enqueue('launch', ticket.id, { ticketId: ticket.id, assignmentId: assignment.id })
  }

  deliver(ticket: Ticket, assignment: Assignment): void {
    this.effects.enqueue('delivery', ticket.id, { ticketId: ticket.id, assignmentId: assignment.id })
  }

  stop(ticket: Ticket, assignment: Assignment, reason: string): void {
    // The abort reason names the Assignment, so a cancelled turn that still writes a report can be traced to its cause.
    this.turns.get(ticket.id)?.abort(new Error(`${reason} (${assignment.id})`))
    this.turns.delete(ticket.id)
  }

  /** Abort every running worker turn, so a host stop does not wait for a long command to finish. */
  stopAll(reason = 'superagent stopped'): void {
    for (const [ticketId, controller] of this.turns) controller.abort(new Error(`${reason} (${ticketId})`))
    this.turns.clear()
  }

  /** How many workers hold a slot right now, for the panel's load figure. */
  activeCount(): number { return this.busy.size }

  /**
   * Reserve a worker slot for the launch or wake `ticketId` is about to run, or defer to the next pass.
   *
   * `maxWorkers` slots hold the work a Trigger starts. One extra slot is reserved for a person's own message, so a house
   * that is full still lets a person push their request forward while automated events wait for the next free slot. The
   * reservation starts before preparation, and a second launch or delivery for the same Ticket waits for the first turn
   * to end: one Ticket never runs two workers at once.
   * @throws Later when the Ticket already holds a slot, or no slot of the kind this turn may take is free.
   */
  private takeSlot(ticketId: string, byPerson: boolean): void {
    if (this.busy.has(ticketId)) throw new Later(200, 'A turn is already running')
    if (!slotOpen(this.busy.size, this.settings().executor.maxWorkers, byPerson)) {
      throw new Later(byPerson ? 2_000 : 5_000, 'No worker slot')
    }
    this.busy.add(ticketId)
  }

  /**
   * Whether a person drove the work this turn is about: one of the Inputs still to hand the worker, or — for a Ticket that
   * has handed it nothing yet — the Trigger the Ticket was created from.
   */
  private byPerson(ticket: Ticket): boolean {
    const written = (input: TicketInput): boolean =>
      input.kind === 'trigger' && (this.store.triggers.get(input.triggerId)?.human ?? false)
    const undelivered = ticket.inputs.filter(input => ticket.undelivered.includes(input.id))
    if (undelivered.some(written)) return true
    const handedNothing = !ticket.inputs.some(input => input.kind === 'trigger')
    return handedNothing && (this.store.triggers.get(ticket.origin.triggerId)?.human ?? false)
  }

  /**
   * Launch a pending Assignment: prepare the directory once, start the Assignment, then run a turn. A failed prepare
   * fails the Ticket and records the output; a full slot defers without counting a failure.
   */
  private async launch(payload: { ticketId: string; assignmentId: string }): Promise<void> {
    const ticket = this.store.tickets.get(payload.ticketId)
    if (!ticket || ticket.ended) return
    const assignment = ticket.assignments.find(item => item.id === payload.assignmentId)
    // A queued launch for an Assignment that already started is stale: running it again would duplicate the first turn.
    if (!assignment || assignment.state !== 'pending') return
    const settings = this.settings()
    if (settings.paused) throw new Later(5_000, 'Processing is paused')
    this.takeSlot(ticket.id, this.byPerson(ticket))
    // The controller starts before preparation: `stop` and `stopAll` must be able to abort a prepare command too.
    const controller = new AbortController()
    this.turns.set(ticket.id, controller)
    try {
      const directory = ticket.execution?.directory
      if (!directory) throw new Error('The Ticket has no execution directory')
      mkdirSync(directory, { recursive: true })
      if (!this.store.kvGet(`prepared:${ticket.id}`)) {
        if (settings.executor.prepare.trim()) {
          const timer = setTimeout(() => controller.abort(new Error(`prepare timed out after ${PREPARE_TIMEOUT_MS}ms`)), PREPARE_TIMEOUT_MS)
          let result: { code: number; stdout: string; stderr: string }
          try {
            result = await this.run(settings.executor.prepare, directory, {
              DSH_SUPERAGENT_ROOT: this.projectRoot?.() ?? process.env.DSH_SUPERAGENT_ROOT ?? process.cwd(),
            }, controller.signal)
          } catch (error) {
            if (controller.signal.aborted) {
              // A host stop leaves the pending Assignment and its launch effect for the next start; a prepare timeout is
              // a failed Ticket, because the same command would likely hang again.
              if (/superagent stopped/i.test(String(controller.signal.reason))) throw error
              const current = this.store.tickets.get(ticket.id)
              if (current && !current.ended) {
                this.engine().report(ticket.id, { state: 'failed', summary: `准备命令失败：${error instanceof Error ? error.message : String(error)}` })
                this.health.fail('worker', 'a prepare command failed')
              }
              return
            }
            throw error
          } finally {
            clearTimeout(timer)
          }
          if (result.code !== 0) {
            this.engine().report(ticket.id, { state: 'failed', summary: `准备命令失败（退出码 ${result.code}）：${result.stderr.slice(-400)}` })
            this.health.fail('worker', 'a prepare command failed')
            return
          }
        }
        this.store.kvSet(`prepared:${ticket.id}`, this.now())
      }
      // The Ticket may have ended, or processing may have paused, while preparation ran: start no turn for it.
      const current = this.store.tickets.get(ticket.id)
      if (!current || current.ended) return
      // A host stop before the Assignment started leaves the launch effect queued for the next start.
      if (controller.signal.aborted) throw new Error('superagent stopped')
      if (this.settings().paused) throw new Later(5_000, 'Processing is paused')
      writeFileSync(join(directory, 'assignment.md'), this.assignmentText(ticket))
      this.engine().assignmentStarted(ticket.id, assignment.id)
      await this.turn(ticket.id, assignment.id, controller)
    } finally {
      if (this.turns.get(ticket.id) === controller) this.turns.delete(ticket.id)
      this.busy.delete(ticket.id)
    }
  }

  /** Hand a Ticket's waiting Inputs to the running Assignment, then run another turn. */
  private async deliverInputs(payload: { ticketId: string; assignmentId: string }): Promise<void> {
    const ticket = this.store.tickets.get(payload.ticketId)
    const assignment = ticket?.assignments.find(item => item.id === payload.assignmentId)
    if (!ticket || ticket.ended || !assignment || assignment.state !== 'running') return
    // A delivery queued before the launch turn took the Inputs has nothing left to hand over.
    if (!ticket.undelivered.length) return
    if (this.settings().paused) throw new Later(5_000, 'Processing is paused')
    this.takeSlot(ticket.id, this.byPerson(ticket))
    try {
      await this.turn(ticket.id, assignment.id)
    } finally {
      this.busy.delete(ticket.id)
    }
  }

  /**
   * The text an Input carries: a Trigger's message, a note a person or the main Session wrote, or a bare text Input.
   */
  private textOf(input: TicketInput): string {
    if (input.kind === 'trigger') return this.store.triggers.get(input.triggerId)?.text ?? ''
    return input.kind === 'text' || input.kind === 'note' ? input.text : ''
  }

  /**
   * One worker turn: take the undelivered Inputs, report them delivered and read, do the work, then report. A turn is
   * cancellable by `stop`, and its abort is not a failure.
   */
  private async turn(ticketId: string, assignmentId: string, controller = new AbortController()): Promise<void> {
    const ticket = this.store.tickets.get(ticketId)
    if (!ticket || ticket.ended || controller.signal.aborted) return
    const settings = this.settings()
    if (settings.paused) throw new Later(5_000, 'Processing is paused')
    const ids = [...ticket.undelivered]
    this.engine().inputsDelivered(ticketId, assignmentId, ids)
    this.engine().inputsRead(ticketId, ids)
    const inputs = ids.flatMap(id => {
      const input = ticket.inputs.find(item => item.id === id)
      return input ? [input] : []
    })
    const texts = inputs.map(input => this.textOf(input))
    this.turns.set(ticketId, controller)
    try {
      const lastText = texts.at(-1) ?? this.store.triggers.get(ticket.origin.triggerId)?.text ?? ''
      const result = settings.executor.workerCommand.trim()
        ? await this.run(settings.executor.workerCommand, ticket.execution!.directory,
          {
            DSH_SUPERAGENT_TICKET: ticketId,
            DSH_SUPERAGENT_DIR: ticket.execution!.directory,
            // The checkout a worker may act in, so a `workerCommand` does not have to guess it from a Ticket's directory.
            // An existing setting wins, which is how a deployment points workers at one repository.
            DSH_SUPERAGENT_ROOT: this.projectRoot?.() ?? process.env.DSH_SUPERAGENT_ROOT ?? process.cwd(),
            INPUT: lastText,
            // The worker endpoint from the panel reaches the agent process here; an empty field leaves the inherited value.
            ...workerEnv(settings.llm.worker),
          }, controller.signal)
        : { code: 0, stdout: '', stderr: '' }
      if (controller.signal.aborted) return
      if (result.code !== 0) {
        this.engine().report(ticketId, { state: 'failed', summary: `worker 退出码 ${result.code}：${(result.stderr || result.stdout).slice(-400)}` })
        return
      }
      const out = result.stdout.trim()
      const request = lastText.trim()
      const summary = out || this.demoSummary(ticket, request)
      // The built-in worker starts no subprocess, but the operator should still get a readable artifact instead of a
      // missing-file error when they open the log of a demo ticket.
      if (!settings.executor.workerCommand.trim()) {
        try {
          writeFileSync(join(ticket.execution!.directory, 'worker.log'), [
            `at: ${this.now()}`,
            'worker: built-in demo (no subprocess)',
            'exit: 0',
            '',
            '[stdout]',
            summary,
          ].join('\n'))
        } catch { /* read-only work directories are reported through the normal failure path */ }
      }
      writeFileSync(join(ticket.execution!.directory, 'RESULT.md'), this.resultText(ticket, request, summary))
      if (NEEDS_CONFIRMATION.test(request)) {
        this.engine().report(ticketId, {
          state: 'blocked',
          summary: '需要你确认一个前提后才能继续。',
          question: `关于「${request.slice(0, 60)}」：请确认目标口径，我再继续。`,
          askedBy: this.askerOf(ticket),
        })
        this.health.ok('worker', 'reported blocked')
        return
      }
      // The result gets a Thread of its own first (a review topic, in the forum Source), so the `ready` report means
      // "awaiting review" instead of ending the Ticket outright.
      try { await this.onResult?.(ticket, summary) } catch { /* a Source that cannot host a review keeps the Ticket at ready */ }
      this.engine().report(ticketId, { state: 'ready', summary })
      // A result is a Channel write, and only a ready Ticket may make one: the rule lives in the domain, not here.
      try {
        this.engine().reply({ purpose: 'result', ticketId, text: summary })
      } catch (error) {
        // A Ticket without a Channel is a normal outcome; a reachable Channel that refuses the write is not.
        if (!(error instanceof UserError)) this.health.fail('reply', error instanceof Error ? error.message : String(error))
      }
      this.health.ok('worker', 'reported ready')
    } catch (error) {
      if (controller.signal.aborted) return
      this.engine().report(ticketId, { state: 'failed', summary: error instanceof Error ? error.message : String(error) })
      this.health.fail('worker', error instanceof Error ? error.message : String(error))
    } finally {
      if (this.turns.get(ticketId) === controller) this.turns.delete(ticketId)
      try { this.engine().turnEnded(ticketId, assignmentId) } catch { /* the Ticket may have ended during the turn */ }
    }
  }

  /**
   * The built-in worker's result: honest about being a stub, and useful enough to read. It names the Ticket's request so a
   * follow-up turn does not make the whole result look like it was about the follow-up.
   */
  private demoSummary(ticket: Ticket, request: string): string {
    const followUp = request && request !== this.store.triggers.get(ticket.origin.triggerId)?.text
      ? `本轮处理的是追问：「${request.replace(/^@\S+\s*/, '').slice(0, 40)}」。`
      : ''
    return `已按「${ticket.title}」交付演示结果，产物见 RESULT.md。${followUp}内建 worker 不修改仓库，接入真实 agent 请配置 workerCommand。`
  }

  private resultText(ticket: Ticket, request: string, summary: string): string {
    return [
      `# ${ticket.title}`,
      '',
      `- 工单：\`${ticket.id}\``,
      `- 授权：${ticket.mandate.strength} · 策略版本 \`${ticket.mandate.policyVersion}\``,
      `- 范围：${ticket.mandate.scope}`,
      `- 规则：${ticket.mandate.basis.rules?.join(', ') || '（无）'}`,
      `- 依据：${reasonText(ticket.mandate.basis.via === 'followup' ? [{ code: 'followup' }] : [])}`,
      '',
      '## 请求',
      request,
      '',
      '## 结果',
      summary,
      '',
      `产出于 ${this.now()}`,
    ].join('\n')
  }

  private assignmentText(ticket: Ticket): string {
    return [
      `# 工单 ${ticket.id}`,
      '',
      `${ticket.title}`,
      '',
      `范围：${ticket.mandate.scope}`,
      `授权强度：${ticket.mandate.strength}（${ticket.mandate.basis.via}）`,
      `策略版本：${ticket.mandate.policyVersion}`,
      ticket.mandate.basis.rules?.length ? `匹配规则：${ticket.mandate.basis.rules.join(', ')}` : '匹配规则：无',
    ].join('\n')
  }

  /** The person's message that raised a question, so the answer goes back where it was asked. */
  private askerOf(ticket: Ticket): string | undefined {
    return ticket.inputs.flatMap(input => input.kind === 'trigger' && input.human ? [input.triggerId] : []).at(-1)
      ?? (this.store.triggers.get(ticket.origin.triggerId)?.human ? ticket.origin.triggerId : undefined)
  }

  /** Run a command in a Ticket's directory, capturing its output. Credentials never appear here. */
  private run(command: string, cwd: string, env?: Record<string, string>, signal?: AbortSignal):
    Promise<{ code: number; stdout: string; stderr: string }> {
    const { promise, resolve, reject } = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>()
    // `detached` on POSIX makes the shell a process-group leader, so abort can kill the whole tree instead of orphaning
    // the command's children. Windows uses `taskkill /T` for the same reason.
    const child = spawn('sh', ['-c', command], {
      cwd, env: workerBaseEnv({ ...process.env, ...env }), detached: process.platform !== 'win32',
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    let aborting = false
    /** Keep a chatty worker from exhausting host memory; the log keeps the useful tail. */
    const append = (current: string, chunk: { toString(): string }): string => {
      const text = String(chunk)
      return current.length >= 512 * 1024 ? current : current + text.slice(0, 512 * 1024 - current.length)
    }
    const writeLog = (code: number | null): void => {
      try {
        const log = [
          `at: ${new Date().toISOString()}`,
          `exit: ${code ?? 'aborted'}`,
          '',
          '[stdout]',
          stdout.slice(-128 * 1024),
          '',
          '[stderr]',
          stderr.slice(-128 * 1024),
        ].join('\n')
        writeFileSync(join(cwd, 'worker.log'), log)
      } catch { /* the report still goes through even if the workspace is read-only */ }
    }
    const settle = (finish: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      finish()
    }
    const onAbort = (): void => {
      if (aborting) return
      aborting = true
      void killTree(child).finally(() => {
        writeLog(null)
        settle(() => {
          const reason = signal?.reason
          reject(reason instanceof Error ? reason : new Error(String(reason ?? 'aborted')))
        })
      })
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
    child.stdout?.on('data', (chunk: { toString(): string }) => { stdout = append(stdout, chunk) })
    child.stderr?.on('data', (chunk: { toString(): string }) => { stderr = append(stderr, chunk) })
    child.on('error', (error: Error) => settle(() => reject(error)))
    child.on('close', (code: number | null) => {
      // An abort waits for `killTree`, so the handler never returns while a descendant still holds the directory.
      if (aborting) return
      writeLog(code)
      settle(() => resolve({ code: code ?? 0, stdout, stderr }))
    })
    return promise
  }
}
