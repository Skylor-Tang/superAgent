/**
 * The two rules that keep English mode from shipping half-translated: the English table answers every Chinese key, and no
 * migrated panel file carries a Chinese literal.
 *
 * The second rule needs an allowlist, which is the honest form of "not done yet": each page still to migrate is named here,
 * so the gap is visible in one place and shrinks by deleting a line. A page that is migrated and then regresses fails.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { en } from '../src/web/locales/en.ts'
import { zh } from '../src/web/locales/zh.ts'

/**
 * Panel files that still hold Chinese copy. Empty: every page is migrated. Deleting a line is how a page moves out of this
 * list, so a page added later is either translated or named here — never silently Chinese in English mode.
 */
const NOT_YET_MIGRATED: string[] = []

/**
 * `ui.tsx` is the domain glossary: what a Decision's reason, a stage, a rule match and an event kind are called. Those are
 * the system's words about its own concepts, and two vocabularies for one domain is worse than one language for them.
 */
const DOMAIN_GLOSSARY = ['ui.tsx']

/**
 * `locale.tsx` names a language in its own script (`中文`), which is the one place the panel writes text it is not
 * displaying. Every other file must get its words from a table.
 */
const NAMES_A_LANGUAGE = ['locale.tsx']

const WEB = join(import.meta.dirname, '..', 'src', 'web')
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/

/** A source with its comments removed, so a Chinese comment is not mistaken for Chinese copy. */
const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map(line => line.replace(/\/\/.*$/, '')).join('\n')

/** Every `.tsx`/`.ts` under `src/web`, as paths relative to it, skipping the locale tables themselves. */
const panelFiles = (dir = WEB, prefix = ''): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) return path === 'locales' ? [] : panelFiles(join(dir, entry.name), path)
    return /\.tsx?$/.test(entry.name) && entry.name !== 'types.ts' ? [path] : []
  })

test('every Chinese key has an English answer, and the answer is not Chinese', () => {
  for (const key of Object.keys(zh)) {
    const translated = en[key as keyof typeof en]
    assert.equal(typeof translated, 'string', `${key} has no English text`)
    assert.ok(translated.length > 0, `${key} is empty in English`)
    assert.ok(!CJK.test(translated), `${key} is still Chinese in English mode: ${translated}`)
  }
  assert.equal(Object.keys(en).length, Object.keys(zh).length, 'the two tables describe the same screen')
})

test('a migrated panel file carries no Chinese copy', () => {
  const offenders = panelFiles()
    .filter(file => !NOT_YET_MIGRATED.includes(file) && !NAMES_A_LANGUAGE.includes(file) && !DOMAIN_GLOSSARY.includes(file))
    .flatMap(file => withoutComments(readFileSync(join(WEB, file), 'utf8')).split('\n')
      .map((line, index) => ({ file, line: index + 1, text: line }))
      .filter(found => CJK.test(found.text))
      .map(found => `${found.file}:${found.line} ${found.text.trim()}`))
  assert.deepEqual(offenders, [],
    'these lines still print Chinese in English mode; move the words into locales/zh.ts and locales/en.ts')
})

test('the allowlist names files that exist, so a rename cannot silently widen the gap', () => {
  const files = new Set(panelFiles())
  for (const file of [...NOT_YET_MIGRATED, ...DOMAIN_GLOSSARY, ...NAMES_A_LANGUAGE]) {
    assert.ok(files.has(file), `${file} is listed as exempt but does not exist`)
  }
})
