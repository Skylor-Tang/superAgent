/**
 * Prompts in files: a missing file falls back without changing behaviour, a present one changes what the judge reads, and
 * a change is recorded once as a revision the panel can show.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_PROMPTS, loadPrompts, recordPromptLoad, systemMessage } from '../src/app/prompts.ts'
import { llmJudge, type LlmConfig } from '../src/app/assessor.ts'
import { Store } from '../src/app/store.ts'

const withDir = async (run: (dir: string) => Promise<void>): Promise<void> => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-prompts-'))
  try { await run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** A directory with some of the three files in it. */
const promptsIn = (dir: string, files: Record<string, string>): string => {
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, `${name}.md`), text)
  return dir
}

test('a checkout with no prompt files behaves exactly as the built-in text', async () => {
  await withDir(async dir => {
    const state = loadPrompts(join(dir, 'missing'))
    assert.deepEqual(state.from, { admission: 'default', rules: 'default', replies: 'default' })
    assert.deepEqual(state.texts, DEFAULT_PROMPTS)
    assert.deepEqual(state.problems, [], 'a missing directory is a fallback, not a problem')
    assert.equal(systemMessage(state.texts), DEFAULT_PROMPTS.admission.trim(),
      'the two empty sections add nothing, so the instruction is byte-for-byte the one that shipped')
  })
})

test('each file is read on its own, so one missing file does not discard the others', async () => {
  await withDir(async dir => {
    const only = promptsIn(join(dir, 'partial'), { replies: '只回一句话。' })
    const state = loadPrompts(only)
    assert.deepEqual(state.from, { admission: 'default', rules: 'default', replies: 'file' })
    assert.equal(state.texts.replies, '只回一句话。')
    assert.equal(state.texts.admission, DEFAULT_PROMPTS.admission, 'the missing file kept its fallback')

    const edited = promptsIn(join(dir, 'edited'), { admission: '你只判断是否要求修改 README。' })
    assert.equal(loadPrompts(edited).fingerprint === state.fingerprint, false, 'a different text is a different fingerprint')
  })
})

test('the system message is the three sections in order, with the empty ones left out', async () => {
  await withDir(async dir => {
    const full = promptsIn(join(dir, 'full'), {
      admission: '第一段：你是研判者。', rules: '第二段：这是团队的规则。', replies: '第三段：确认语怎么写。',
    })
    const message = systemMessage(loadPrompts(full).texts)
    assert.equal(message, '第一段：你是研判者。\n\n第二段：这是团队的规则。\n\n第三段：确认语怎么写。')
    assert.ok(message.indexOf('第一段') < message.indexOf('第二段'), 'the instruction comes before the sections that narrow it')
  })
})

test('the judge sends the prompt text the caller hands it', async () => {
  const bodies: string[] = []
  const server = createServer((request: IncomingMessage, response) => {
    let body = ''
    request.on('data', chunk => { body += String(chunk) })
    request.on('end', () => {
      bodies.push(body)
      const assessment = {
        decision: 'ignore', rule_assessments: [], direction: { implementation_requested: false, target_basis: 'undetermined', requires_design_decision: false, evidence: '' },
        title: '', scope: '', reason: '不接', intent_evidence: '',
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(assessment) } }] }))
    })
  })
  await new Promise<void>(done => { server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const config: LlmConfig = { baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'stub', model: 'stub' }
  try {
    const judge = llmJudge(config, { prompts: () => ({ admission: '来自文件的研判指令', rules: '团队补充', replies: '' }) })
    assert.equal(judge.name, 'llm')
    // The judge is called by the assessor with a real candidate; a shape with the fields it reads is enough here.
    await judge.judge({
      evalId: 'e1', strength: 'explicit', thread: { ref: { source: 'forum', id: 'general' }, meta: {} },
      tickets: [], triggers: [{
        id: 't1', source: 'forum', threads: [{ source: 'forum', id: 'general' }], actor: { source: 'forum', id: 'mei' },
        human: true, at: '2026-01-01T00:00:00.000Z', text: '请修复 README.md 的错别字',
      }],
    } as never, { policy: { rules: [], sources: {} } } as never)

    assert.equal(bodies.length, 1)
    const sent = JSON.parse(bodies[0] ?? '{}') as { messages?: { role: string; content: string }[] }
    const system = sent.messages?.find(message => message.role === 'system')
    assert.equal(system?.content, '来自文件的研判指令\n\n团队补充', 'the file text reached the provider')
  } finally {
    await new Promise<void>(done => { server.close(() => { done() }) })
  }
})

test('a load is recorded once, and editing a file is the next revision', async () => {
  await withDir(async dir => {
    const store = new Store(join(dir, 'state', 'superagent.sqlite'))
    try {
      const files = promptsIn(join(dir, 'prompts'), { admission: '第一版指令', rules: '规则' })
      const first = recordPromptLoad(store, loadPrompts(files))
      assert.ok(first.revision !== undefined, 'the first load is the baseline a later edit is measured against')
      assert.deepEqual(first.changed, ['admission', 'rules'], 'the files that were found are the ones that took effect')

      const again = recordPromptLoad(store, loadPrompts(files))
      assert.equal(again.revision, undefined, 'the same text is not a new revision')
      assert.deepEqual(again.changed, [])

      writeFileSync(join(files, 'admission.md'), '第二版指令')
      const edited = recordPromptLoad(store, loadPrompts(files))
      assert.ok(edited.revision !== undefined, 'the edit is a revision')
      assert.deepEqual(edited.changed, ['admission'], 'only what changed is named')
      assert.ok(edited.revision > (first.revision ?? 0))

      const history = store.settingsVersions(10)
      assert.equal(history[0]?.origin, 'prompts', 'the panel lists it beside every other change')
      assert.match(String(history[0]?.summary), /admission/, 'the summary says which file')
    } finally { store.close() }
  })
})
