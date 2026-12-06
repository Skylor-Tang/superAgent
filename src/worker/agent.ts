/**
 * The worker agent: one Ticket's turn, done by a model that reads, edits and runs commands in a directory.
 *
 * This is the other side of the `workerCommand` slot. The executor hands a process three facts — the Ticket id, its
 * directory, and the input text — and reads the summary off stdout, so everything here is deliberately plain: a ReAct
 * loop over four tools, no framework, and no state that outlives the process. The domain needs to know nothing about it.
 *
 * The model is a parameter rather than a global, so a test can drive the whole loop with a scripted script of tool calls
 * and assert what happens to a real directory without a network.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { killTree } from './process.ts'

/** One tool the model asked for: its id, its name, and its arguments as the JSON string the model produced. */
export interface ToolCall { id: string; name: string; arguments: string }

/** A message in the loop's transcript, in the shape both the model and a test can read. */
export interface WorkerMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string | null
  toolCalls?: ToolCall[]
  toolCallId?: string
}

/** What a model answers: its prose, and the tools it wants run before it can say more. */
export interface ModelReply { content: string; toolCalls: ToolCall[] }

/** One tool's contract, in the JSON-schema shape a chat-completions endpoint takes. */
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }

/** The model this worker drives. Injectable so the loop is testable without a provider. */
export type WorkerModel = (messages: WorkerMessage[], tools: ToolSpec[]) => Promise<ModelReply>

/** Everything the loop may do to the world. Injectable so a test can count or refuse a call. */
export interface WorkerTools {
  readFile(path: string): string
  writeFile(input: { path: string; text: string }): void
  listDir(path: string): string[]
  shell(command: string): Promise<{ code: number; stdout: string; stderr: string }>
}

export interface WorkerOptions {
  /** The text a person's message carried: what the worker was asked for. */
  input: string
  /** Every tool is confined to this directory; a path that leaves it is refused instead of followed. */
  root: string
  model: WorkerModel
  ticket?: string
  tools?: WorkerTools
  /** Model calls allowed before the worker gives up. A turn that never stops is a failure, not a long report. */
  maxSteps?: number
  /** A shell command is killed after this long, so a hung command cannot hold the worker forever. */
  shellTimeoutMs?: number
  /** The task text is capped before it reaches the model, so one huge Issue cannot blow the task's token budget. */
  maxInputChars?: number
  /** Called after each tool runs, so a caller can log progress. */
  onStep?: (step: { tool: string; result: string }) => void
}

export interface WorkerResult { summary: string; steps: number }

/** Tool output larger than this is cut before it reaches the model, which is not the place to store a repository. */
const OUTPUT_CAP = 8_000
/** A task's own text has a larger cap than one tool result, but it is still bounded. */
const INPUT_CAP = 20_000
const SHELL_TIMEOUT_MS = 60_000

export const WORKER_TOOLS: ToolSpec[] = [
  {
    name: 'read_file',
    description: 'Read a UTF-8 text file inside the working directory. Returns its contents.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Path relative to the working directory' } }, required: ['path'] },
  },
  {
    name: 'write_file',
    description: 'Write a UTF-8 text file inside the working directory, creating parent directories. Returns the path written.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the working directory' },
        text: { type: 'string', description: 'The complete new contents' },
      },
      required: ['path', 'text'],
    },
  },
  {
    name: 'list_dir',
    description: 'List the entries of a directory inside the working directory, one per line, directories marked with a trailing slash.',
    parameters: { type: 'object', properties: { path: { type: 'string', description: 'Path relative to the working directory, "." for its root' } }, required: ['path'] },
  },
  {
    name: 'shell',
    description: 'Run a shell command in the working directory and return its exit code, stdout and stderr. Use it to run tests, search with grep, or inspect git.',
    parameters: { type: 'object', properties: { command: { type: 'string', description: 'A command for `sh -c`' } }, required: ['command'] },
  },
]

/** The instruction that makes the worker a worker: change what was asked for, then say what changed in one paragraph. */
export const systemPrompt = (root: string, ticket?: string): string => [
  'You are a worker agent inside a Ticket. A person asked for a change; you make it in the working directory.',
  `The working directory is ${root}. Every path you pass to a tool is relative to it.`,
  ...ticket ? [`Ticket: ${ticket}`] : [],
  '',
  'Work in small steps: list, read, change, then check your own change with a command or a re-read.',
  'Do not ask the person anything — if a request is ambiguous, make the smallest change that satisfies it and say what you assumed.',
  'When the change is in place, answer with one short paragraph: what you changed, and anything the person should check.',
  'Do not repeat the instructions back. Do not describe your plan without doing it.',
].join('\n')

/** Cut `text` to `cap` characters, marking that it was cut. */
const cut = (value: string): string =>
  value.length <= OUTPUT_CAP ? value : `${value.slice(0, OUTPUT_CAP)}\n… (${value.length} characters, cut)`

/**
 * Tools rooted at `root`: every path is resolved first, and a path that escapes the root is refused rather than followed,
 * so a model that invents `../../etc/passwd` gets an error instead of a file.
 */
export const rootedTools = (root: string, shellTimeoutMs = SHELL_TIMEOUT_MS): WorkerTools => {
  if (!Number.isFinite(shellTimeoutMs) || shellTimeoutMs < 1) throw new Error('shellTimeoutMs must be a positive number')
  const at = (path: string): string => {
    const full = resolve(root, path)
    const step = relative(resolve(root), full)
    if (step.startsWith('..') || isAbsolute(step)) throw new Error(`refused: "${path}" is outside the working directory`)
    return full
  }
  return {
    readFile: path => cut(readFileSync(at(path), 'utf8')),
    writeFile: ({ path, text }) => {
      const full = at(path)
      mkdirSync(dirname(full), { recursive: true })
      writeFileSync(full, text)
    },
    listDir: path => readdirSync(at(path), { withFileTypes: true })
      .map(entry => entry.isDirectory() ? `${entry.name}/` : entry.name).sort(),
    shell: command => {
      const { promise, resolve, reject } = Promise.withResolvers<{ code: number; stdout: string; stderr: string }>()
      const child = spawn('sh', ['-c', command], { cwd: root, detached: process.platform !== 'win32' })
      let stdout = ''
      let stderr = ''
      let settled = false
      const finish = (): boolean => {
        if (settled) return false
        settled = true
        clearTimeout(timer)
        return true
      }
      const timer = setTimeout(() => {
        if (!finish()) return
        // Wait for the tree to die: a surviving child keeps the directory locked on Windows, and the caller is about to
        // clean that directory up.
        void killTree(child).finally(() => reject(new Error(`shell command timed out after ${shellTimeoutMs}ms`)))
      }, shellTimeoutMs)
      child.stdout?.on('data', (chunk: { toString(): string }) => { stdout += String(chunk) })
      child.stderr?.on('data', (chunk: { toString(): string }) => { stderr += String(chunk) })
      child.on('error', error => { if (finish()) reject(error) })
      child.on('close', code => { if (finish()) resolve({ code: code ?? 0, stdout: cut(stdout), stderr: cut(stderr) }) })
      return promise
    },
  }
}

/** A tool call's arguments, or an empty object when the model wrote something that is not JSON. */
const argsOf = (call: ToolCall): Record<string, unknown> => {
  try {
    const parsed: unknown = JSON.parse(call.arguments || '{}')
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
  } catch { return {} }
}

const text = (value: unknown, name: string): string => {
  if (typeof value !== 'string') throw new Error(`${name} must be a string`)
  return value
}

/**
 * Run one tool call and answer with the result the model reads next. A tool that fails answers with the error instead of
 * ending the turn: a worker that cannot read one path can still do the job another way, and the model is the one that
 * knows which.
 */
export const applyTool = async (tools: WorkerTools, call: ToolCall): Promise<string> => {
  const args = argsOf(call)
  try {
    switch (call.name) {
      case 'read_file': return tools.readFile(text(args.path, 'path'))
      case 'write_file': {
        const path = text(args.path, 'path')
        tools.writeFile({ path, text: text(args.text, 'text') })
        return `wrote ${path}`
      }
      case 'list_dir': return tools.listDir(text(args.path ?? '.', 'path')).join('\n') || '(empty)'
      case 'shell': {
        const result = await tools.shell(text(args.command, 'command'))
        return [`exit ${result.code}`, result.stdout && `--- stdout ---\n${result.stdout}`, result.stderr && `--- stderr ---\n${result.stderr}`]
          .filter(Boolean).join('\n')
      }
      default: return `no such tool: ${call.name}. Use one of ${WORKER_TOOLS.map(tool => tool.name).join(', ')}.`
    }
  } catch (error) {
    return `error: ${error instanceof Error ? error.message : String(error)}`
  }
}

/**
 * Run one turn: ask the model, do what it asks, feed the results back, until it answers without a tool call.
 * @returns the model's own summary, and how many model calls it took.
 * @throws when the model never stops calling tools, or answers with nothing.
 */
export const runWorker = async (options: WorkerOptions): Promise<WorkerResult> => {
  const tools = options.tools ?? rootedTools(options.root, options.shellTimeoutMs)
  const maxSteps = options.maxSteps ?? 8
  if (!Number.isInteger(maxSteps) || maxSteps < 1) throw new Error('maxSteps must be a positive integer')
  const input = options.input.trim() || '(the person sent no text)'
  const maxInput = options.maxInputChars ?? INPUT_CAP
  if (!Number.isInteger(maxInput) || maxInput < 1) throw new Error('maxInputChars must be a positive integer')
  const messages: WorkerMessage[] = [
    { role: 'system', content: systemPrompt(options.root, options.ticket) },
    { role: 'user', content: input.length <= maxInput ? input : `${input.slice(0, maxInput)}\n… (${input.length} characters, cut)` },
  ]
  for (let step = 1; step <= maxSteps; step++) {
    const reply = await options.model(messages, WORKER_TOOLS)
    messages.push({
      role: 'assistant', content: reply.content || null,
      ...reply.toolCalls.length ? { toolCalls: reply.toolCalls } : {},
    })
    if (!reply.toolCalls.length) {
      const summary = reply.content.trim()
      if (!summary) throw new Error('the worker answered without a summary')
      return { summary, steps: step }
    }
    if (step === maxSteps) throw new Error(`the worker was still calling tools after ${maxSteps} steps`)
    for (const call of reply.toolCalls) {
      const result = await applyTool(tools, call)
      options.onStep?.({ tool: call.name, result })
      messages.push({ role: 'tool', content: result, toolCallId: call.id })
    }
  }
  throw new Error('unreachable: the loop returns or throws on its last step')
}

