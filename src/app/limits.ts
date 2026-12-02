/** The limits of the values a person sets. Settings validation and the panel's fields read them, so both refuse the same. */
export const LIMITS = {
  ruleName: 80,
  ruleInstruction: 2000,
  rules: 20,
  allowed: 200,
  evalTimeoutSeconds: { min: 10, max: 3600 },
  maxWorkers: { min: 1, max: 10 },
  acknowledgementWords: 100,
  noteWords: 100,
  routeItems: 20,
  textPage: 4000,
  chatMessage: 2000,
} as const
