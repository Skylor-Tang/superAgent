/**
 * Source credentials are write-only: the panel, the source list and the settings history may say whether one is stored,
 * never what it is. A save that submits an empty value keeps the stored one; `null` clears it.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { heuristicJudge } from '../src/app/assessor.ts'
import { Runtime } from '../src/app/runtime.ts'
import { createViews } from '../src/app/views.ts'

const withRuntime = async (run: (runtime: Runtime) => Promise<void>): Promise<void> => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-secrets-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge })
  try {
    await runtime.start()
    await run(runtime)
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
}

test('with a secret key, source and model keys are encrypted at rest but readable in memory', async () => {
  const stateDir = mkdtempSync(join(tmpdir(), 'superagent-secrets-key-'))
  const runtime = new Runtime({ stateDir, judge: heuristicJudge, secretKey: 'correct horse battery staple' })
  try {
    await runtime.start()
    const token = 'ghp_encrypted_source_token_123456'
    const defaults = runtime.registry.kind('github')!.defaults!().config
    runtime.settings.save('source:github', {
      enabled: true, config: { ...defaults, repo: 'acme/web', token },
    }, runtime.settings.revision(), 'tool')
    runtime.settings.save('llm', {
      judge: { baseUrl: 'https://api.example/v1', model: 'judge', apiKey: 'sk-judge-secret' },
      worker: { baseUrl: '', model: 'worker', apiKey: 'sk-worker-secret' },
    }, runtime.settings.revision(), 'panel')

    const sourceRaw = runtime.store.kvGet('settings-block:source:github')!
    assert.match(sourceRaw, /enc:v1\./)
    assert.ok(!sourceRaw.includes(token), 'the source token is not stored in plaintext')
    assert.equal(runtime.settings.current().sources.github?.config.token, token, 'the in-memory config is decrypted')
    const llmRaw = runtime.store.kvGet('settings-block:llm')!
    assert.match(llmRaw, /enc:v1\./)
    assert.ok(!llmRaw.includes('sk-judge-secret'))
    assert.equal(runtime.settings.current().llm.judge.apiKey, 'sk-judge-secret')
    assert.equal(runtime.settings.current().llm.worker.apiKey, 'sk-worker-secret')

    const view = createViews(runtime).settings()
    assert.equal(view.sources.find(source => source.id === 'github')?.config.token, '')
    assert.equal(view.settings.llm.judge.hasKey, true)
    assert.ok(!JSON.stringify([view, runtime.settings.history()]).includes(token))
    assert.ok(!JSON.stringify([view, runtime.settings.history()]).includes('sk-judge-secret'))
  } finally {
    await runtime.stop()
    rmSync(stateDir, { recursive: true, force: true })
  }
})

test('a source secret never leaves the server, empty keeps it and null clears it', async () => {
  const token = 'ghp_this_must_not_reach_the_panel_123456'
  await withRuntime(async runtime => {
    const defaults = runtime.registry.kind('github')!.defaults!().config
    runtime.settings.save('source:github', {
      enabled: true, config: { ...defaults, repo: 'acme/web', token },
    }, runtime.settings.revision(), 'tool')
    assert.equal(runtime.settings.current().sources.github?.config.token, token, 'the stored value stays whole')

    const views = createViews(runtime)
    const settings = views.settings()
    const github = settings.sources.find(source => source.id === 'github')!
    assert.equal(github.config.token, '', 'the panel receives no token')
    const tokenView = github.secrets.token
    assert.ok(tokenView)
    assert.equal(tokenView.has, true)
    assert.match(tokenView.hint, /…/)
    assert.deepEqual(github.scopes.map(scope => scope.id), ['issue', 'pr', 'comment', 'ci'], 'the admission table knows its rows')
    assert.deepEqual(github.config.rows, { issue: true, pr: true, comment: true, ci: true })
    assert.equal(settings.settings.sources.github?.config.token, '')

    for (const payload of [settings, views.sources(), views.history(), runtime.settings.history()]) {
      assert.ok(!JSON.stringify(payload).includes(token), 'the token is absent from every panel-facing payload')
    }

    runtime.settings.save('source:github', {
      enabled: true, config: { ...github.config, repo: 'acme/other', token: '' },
    }, runtime.settings.revision(), 'panel')
    assert.equal(runtime.settings.current().sources.github?.config.token, token, 'an empty field keeps the secret')
    assert.equal(runtime.settings.current().sources.github?.config.repo, 'acme/other')

    const cleared = createViews(runtime).settings().sources.find(source => source.id === 'github')!
    runtime.settings.save('source:github', {
      enabled: true, config: { ...cleared.config, token: null },
    }, runtime.settings.revision(), 'panel')
    assert.equal(runtime.settings.current().sources.github?.config.token, '', 'null clears it')
    assert.equal(createViews(runtime).settings().sources.find(source => source.id === 'github')?.secrets.token?.has, false)
  })
})
