/**
 * The panel's words, in English. Typed as `Record<MessageKey, string>`: adding a key to `zh.ts` without translating it here
 * fails the type check, so "English mode still shows one Chinese heading" cannot reach a build.
 */
import type { MessageKey } from './zh.ts'

export const en = {
  'app.mark': 'Superagent',
  'app.sub': 'Supervision desk · proactive agents',
  'app.nav': 'Main navigation',
  'app.language': 'Language',

  'rail.policyVersion': 'Policy',
  'rail.judge': 'Judge',
  'rail.pendingEffects': 'Pending effects',

  'nav.overview': 'Overview',
  'nav.overview.lede': 'The tickets that need you first, then health and recent movement',
  'nav.source': 'Sources',
  'nav.source.lede': 'Where each event came from, who read it, and where the reply goes',
  'nav.trigger': 'Triggers',
  'nav.trigger.lede': 'Events in a thread, where they went, and who follows it',
  'nav.eval': 'Judgements',
  'nav.eval.lede': 'Every decision, its reason, and the rules it matched',
  'nav.execution': 'Execution',
  'nav.execution.lede': "A ticket's mandate, stage, deliveries and actions",
  'nav.settings': 'Settings',
  'nav.settings.lede': 'Policy, eval, execution and sources — every save keeps a version',

  'search.placeholder': 'Search triggers, threads, tickets',
  'search.aria': 'Search',
  'search.tickets': 'Tickets',
  'search.threads': 'Threads',
  'search.triggers': 'Triggers',
  'search.empty': 'No matching records',

  'status.paused': 'Paused',
  'status.running': 'Running',
  'status.pausedHint': 'Pausing stops launching, evaluating and replying; triggers are still recorded',
  'status.mode': 'Mode',
  'status.modeHint': 'The accept mode decides whether inferred candidates are taken up',
  'status.problems': '{count} problem(s)',
  'status.ok': 'No problems',
  'status.problemsHint': 'One part keeps failing and needs a look',
  'status.okHint': 'Nothing is failing',

  'offline': 'Cannot reach the service',
  'retry': 'Retry',
} satisfies Record<MessageKey, string>
