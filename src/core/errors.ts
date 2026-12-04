/**
 * Fixed refusals. Every refusal a person or an agent can cause is a `UserError` with a code, so the HTTP API can answer
 * 404 for a `missing` code and 400 for the others, and the panel can word each code in its own language.
 */
export const USER_ERRORS = {
  unknownTicket: ['missing', 'Unknown ticket'],
  unknownProblem: ['missing', 'Unavailable Eval not found'],
  unknownTrigger: ['missing', 'Unknown trigger'],
  unknownAssignment: ['missing', 'Unknown assignment'],
  unknownThread: ['missing', 'Unknown thread'],
  ticketEnded: ['refused', 'Ticket has ended'],
  assignmentEnded: ['refused', 'Assignment has ended; a newer assignment owns this ticket'],
  evalFinished: ['refused', 'Eval {eval} has finished or a later eval replaced it; decide the trigger\'s current eval'],
  notAdmissible: ['refused', 'Trigger is not admissible: {reason}'],
  notExplicit: ['refused', 'An accept by hand is for explicit requests from allowed senders; assess proactive candidates with an assessment'],
  ticketStopped: ['refused', 'A person stopped this ticket; new work needs a new accept'],
  mandateRevoked: ['refused', 'The current policy no longer holds this ticket\'s mandate; new work needs a new accept'],
  notRetryable: ['refused', 'Only an open ticket can be retried, and only when its worker last reported failed or blocked with no message since, or when delivering an Input failed'],
  sourceThread: ['refused', 'This is the thread the ticket started on; it stays subscribed'],
  followedThread: ['refused', 'This thread is the ticket\'s own; it stays subscribed'],
  notFollowing: ['refused', 'This ticket does not follow that thread'],
  questionWithResult: ['refused', 'A question for a person cannot also be a ready result or an answer; report it separately'],
  askerWithoutQuestion: ['refused', 'The message that raised a question needs the question it raised'],
  notAsker: ['refused', 'A question must name the person\'s message that raised it, which reached this ticket'],
  notAnswerable: ['refused', 'An answer must name the person\'s question it answers, which reached this ticket'],
  ackEnded: ['refused', 'Ticket ended; do not acknowledge historical requests'],
  ackNoChannel: ['refused', 'An acknowledgement needs a human message that has a channel'],
  resultNotReady: ['refused', 'A result needs a ticket that is ready, completed, merged or dropped'],
  notReached: ['refused', 'Trigger does not belong to this worker'],
  handedBack: ['refused', 'This ticket handed that trigger back already'],
  handedBackHere: ['refused', 'This ticket\'s worker handed that trigger back as beyond it: accept it as new work, attach it elsewhere, or ignore it'],
  workerDecides: ['refused', 'This message reached ticket {tickets} on its thread: its worker decides whether it belongs there and hands back what does not. Only a stop goes through routing, as a stop'],
  unknownDecision: ['missing', 'Unknown decision'],
  notUnavailable: ['refused', 'Only an unavailable decision can be dismissed'],
  noChannel: ['refused', 'This message has no channel to answer on'],
  noModel: ['refused', 'No model endpoint is configured for this role'],
} as const

export type UserErrorCode = keyof typeof USER_ERRORS

/** A refusal with a fixed code and its values. */
export class UserError extends Error {
  readonly code: UserErrorCode
  readonly values: Record<string, string>
  readonly missing: boolean

  constructor(code: UserErrorCode, values: Record<string, string> = {}) {
    const [kind, template] = USER_ERRORS[code]
    super(template.replace(/\{(\w+)\}/g, (match, name: string) => values[name] ?? match))
    this.name = 'UserError'
    this.code = code
    this.values = values
    this.missing = kind === 'missing'
  }
}
