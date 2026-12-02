/**
 * Structured reason codes. A Decision, a filtered Trigger and an ended Assignment all say why by code, never by free
 * prose: the panel words each code in its own language, and a fixed code lets a test assert the rule that fired.
 */
export const REASONS = {
  said: '{text}',
  timeout: 'Assessment timed out',
  policyChanged: 'Policy changed during assessment',
  noAdmissible: 'No admissible trigger',
  startedTicket: 'Already started ticket {ticket}',
  acceptedBefore: 'Trigger {trigger} was accepted before',
  routed: 'Routed to ticket {ticket}',
  explicitRouted: 'Explicit request from an allowed sender routed by the orchestrator',
  humanStop: 'A person asked to stop',
  forwarded: 'Forwarded to the worker of the ticket already on this thread',
  senderNotMember: 'The sender is not on the Source\'s list',
  retried: 'Retried by a person',
  hostRestarted: 'superagent restarted',
  stopUnknown: 'Stop target is unknown or already ended',
  stopNotExplicit: 'A stop needs an explicit request from a sender on the list',
  directionUnsettled: 'Implementation intent or target direction is not established, or a design decision is still required',
  noRuleMatched: 'No enabled admission rule matched',
  ignoredFromCard: 'Ignored from its card, without a rule assessment',
  observed: 'Observe mode: would accept ({text})',
  notHuman: 'A machine event came from an unknown bot or a scope that does not observe all messages',
  admissionIgnored: 'The admission table ignores this message',
  noMention: 'The message neither addresses the agent nor names a scope that receives every message',
} as const

export type ReasonCode = keyof typeof REASONS
/** A reason: a code with its values, optionally naming the Trigger of a batch it concerns. */
export interface Reason {
  code: ReasonCode | (string & {})
  values?: Record<string, string>
  triggerId?: string
}

export const said = (text: string): Reason => ({ code: 'said', values: { text } })

/** Format reasons as English, prefixed by `triggerId` when present, for prompt text and logs. */
export function reasonText(reasons: readonly Reason[] | Reason | undefined): string {
  return [reasons ?? []].flat().map(reason => {
    const template: string = (REASONS as Record<string, string>)[reason.code] ?? reason.code
    const text = template.replace(/\{(\w+)\}/g, (match, name: string) => reason.values?.[name] ?? match)
    return reason.triggerId ? `${reason.triggerId}: ${text}` : text
  }).join('; ')
}
