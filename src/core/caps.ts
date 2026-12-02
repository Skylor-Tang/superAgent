/**
 * Caps the domain enforces on the text it stores, so a rule holds whatever caller reaches it.
 *
 * The values live here rather than in `app/limits.ts` because `core/` may not import `app/`: a cap that only the
 * transport enforces is a cap a new caller can skip. `app/limits.ts` re-exports these, so settings validation and the
 * panel still read one source of truth.
 */

/** Word caps the Engine applies to the text it writes for a person. */
export const DOMAIN_CAPS = { acknowledgementWords: 100, noteWords: 100 } as const

/**
 * CJK characters count as one word each: Chinese, Japanese and Korean prose carries no spaces, so a
 * whitespace-only count would let a thousand-character message pass a hundred-word cap.
 */
const WIDE = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/u

/** One character of CJK, which stands as a word on its own. */
const wide = (char: string): boolean => WIDE.test(char)

/** The width of `text` in words: a run of other characters counts once, each CJK character counts alone. */
export const countWords = (text: string): number => {
  let words = 0
  let inRun = false
  for (const char of text) {
    if (wide(char)) { words++; inRun = false; continue }
    if (/\s/.test(char)) { inRun = false; continue }
    if (!inRun) { words++; inRun = true }
  }
  return words
}

/**
 * `text` cut down to at most `max` words, marked with an ellipsis when it had to be cut. Cutting happens on a word
 * boundary, so the last word survives whole; the ellipsis is a fact about the message, not a word of its own.
 */
export const truncateWords = (text: string, max: number): string => {
  if (countWords(text) <= max) return text
  let words = 0
  let inRun = false
  let cut = 0
  for (const char of text) {
    if (wide(char)) {
      if (words === max) break
      words++
      inRun = false
    } else if (!/\s/.test(char)) {
      if (!inRun) {
        if (words === max) break
        words++
        inRun = true
      }
    } else {
      inRun = false
    }
    cut += char.length
  }
  return `${text.slice(0, cut).trimEnd()}…`
}
