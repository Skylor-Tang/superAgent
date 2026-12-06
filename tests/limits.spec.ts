/**
 * The limits a person's settings declare, asserted where they are enforced: an acknowledgement and a note are capped in
 * words by the domain, a Trigger's text is read one page at a time by the panel, and one routing pass carries at most
 * `routeItems` Triggers. Each test fails if the limit is declared but not applied, which is the state this file fixes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Runtime } from '../src/app/runtime.ts'
import { heuristicJudge } from '../src/app/assessor.ts'
import { LIMITS } from '../src/app/limits.ts'
import { validateBlock } from '../src/app/policy.ts'
import { Router } from '../src/app/router.ts'
import type { Store } from '../src/app/store.ts'
import { createViews } from '../src/app/views.ts'
import { countWords } from '../src/core/caps.ts'
import { threadKey } from '../src/core/model.ts'
import type { AssessmentOutcome } from '../src/core/ports.ts'
import { accept, harness, message } from './support.ts'

/** An accept that carries `acknowledgement` verbatim, so a test can hand the domain a message of a chosen length. */
const accepting = (acknowledgement: string): AssessmentOutcome => ({
  kind: 'accept', title: 'Fix the copy', scope: 'typo in the header', reason: 'The message asks for a clear fix',
  acknowledgement, rules: ['copy'],
})

/** `count` words made of letters, so the count is unambiguous whatever the tokenizer does with CJK. */
const words = (count: number, prefix = 'word'): string =>
  Array.from({ length: count }, (_unused, index) => `${prefix}${index}`).join(' ')

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-limits-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

test('an absolute executor directory follows this platform, not a leading slash', () => {
  const directory = join(tmpdir(), 'superagent-work')
  const result = validateBlock('executor', { maxWorkers: 1, directory, prepare: '', workerCommand: '' })
  assert.equal(result.ok, true, result.errors.join('; '))
  const relativeResult = validateBlock('executor', { maxWorkers: 1, directory: 'work', prepare: '', workerCommand: '' })
  assert.equal(relativeResult.ok, false, 'a relative directory is still refused')
})

test('an acknowledgement longer than the word cap is cut, and a short one is left alone', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  h.decide(accepting(words(150, 'ack')))

  const acknowledgement = h.replies.find(reply => reply.kind === 'acknowledgement')
  assert.ok(acknowledgement, 'the accept carried an acknowledgement')
  assert.equal(countWords(acknowledgement.text), LIMITS.acknowledgementWords, 'cut to the declared cap')
  assert.ok(acknowledgement.text.endsWith('…'), 'a cut message says it was cut')

  const short = harness()
  short.receive(message({ text: '@agent 请修复标题的错别字' }))
  short.engine.evaluateDue()
  short.decide(accepting('收到，我来改。'))
  assert.equal(short.replies.find(reply => reply.kind === 'acknowledgement')?.text, '收到，我来改。',
    'a message inside the cap is delivered as written')
})

test('a note longer than the word cap is cut when it reaches the Ticket', () => {
  const h = harness()
  h.receive(message({ text: '@agent 请修复标题的错别字' }))
  h.engine.evaluateDue()
  const ticketId = h.decide(accept()).ticketId!
  h.engine.note(ticketId, words(150, 'note'))

  const note = h.repo.tickets.get(ticketId)!.inputs.find(input => input.kind === 'note')
  assert.ok(note, 'the note reached the Ticket as an Input')
  assert.equal(countWords(note.text), LIMITS.noteWords, 'cut to the declared cap')
  assert.ok(note.text.endsWith('…'), 'a cut note says it was cut')
})

test('a Trigger text longer than one page is read as a page, with its full length', async () => {
  await withRuntime(async runtime => {
    const long = 'x'.repeat(LIMITS.textPage + 1_234)
    await runtime.registry.post('forum', { scope: 'general', actor: 'mei', actorName: 'Mei', human: true, text: long })
    const views = createViews(runtime)
    const row = views.thread(threadKey({ source: 'forum', id: 'general' })).triggers.at(-1)

    assert.ok(row, 'the Trigger is in the Thread view')
    assert.equal(row.text.length, LIMITS.textPage, 'the text is read one page long')
    assert.equal(row.chars, long.length, 'the row still reports how long the whole text is')
  })
})

test('one routing pass carries at most the declared number of Triggers', () => {
  const h = harness()
  const ids = Array.from({ length: LIMITS.routeItems + 1 }, (_unused, index) => `trigger-${index}`)
  assert.equal(LIMITS.routeItems, 20, 'the prototype routes 1–20 items per call')

  const router = new Router(h.engine, {} as Store)
  const taken = router.take(ids)
  assert.equal(taken.length, LIMITS.routeItems, 'the extra Trigger is refused this pass')
  assert.equal(taken.at(-1), ids.at(-2), 'what is taken is the front of the queue, in order')
})
