/**
 * The panel's language: one provider, one hook, two tables. No i18n library, because there is nothing here a library would
 * decide for us — the keys are a closed union, the tables are checked by the compiler, and a missing translation is a type
 * error rather than a runtime fallback.
 *
 * The choice is remembered in local storage and defaults to the browser's language, so an English-speaking reader does not
 * have to find the switch before reading anything.
 */
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { en } from './locales/en.ts'
import { zh, type MessageKey } from './locales/zh.ts'

export type Lang = 'zh' | 'en'

/** A language is named in its own script, which is the only place this panel writes text it is not displaying. */
export const LANGUAGE_NAME: Record<Lang, string> = { zh: '中文', en: 'English' }

const TABLES: Record<Lang, Record<MessageKey, string>> = { zh, en }
const STORAGE_KEY = 'superagent.lang'

/** `{count}` style placeholders, filled from the values a caller passes. */
export interface Vars { [name: string]: string | number }

export interface Locale {
  lang: Lang
  setLang(lang: Lang): void
  /** The word for `key` in the current language, with `vars` filled in. */
  t(key: MessageKey, vars?: Vars): string
  /** The same, but for a `Localized {zh,en}` value the API already sends. */
  pick(value: { zh: string; en: string }): string
}

const initial = (): Lang => {
  const stored = window.localStorage.getItem(STORAGE_KEY)
  if (stored === 'zh' || stored === 'en') return stored
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en'
}

const fill = (text: string, vars?: Vars): string =>
  vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? String(vars[name]) : whole)) : text

const LocaleContext = createContext<Locale | undefined>(undefined)

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<Lang>(initial)

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, lang)
    document.documentElement.lang = lang
  }, [lang])

  const locale: Locale = {
    lang,
    setLang,
    t: (key, vars) => fill(TABLES[lang][key], vars),
    pick: value => lang === 'en' ? value.en : value.zh,
  }
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>
}

/** The current language and its words. Throws rather than quietly rendering Chinese when the provider is missing. */
export function useLocale(): Locale {
  const locale = useContext(LocaleContext)
  if (!locale) throw new Error('useLocale must be used inside <LocaleProvider>')
  return locale
}
