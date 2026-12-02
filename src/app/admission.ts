/**
 * The admission table: per receiving scope, whether a message from a listed or unlisted sender, addressed to the agent or
 * not, makes an explicit request, an inferred candidate, or nothing at all.
 *
 * A listed sender who addresses the agent is always an explicit request and uses no cell. An unaddressed message can never
 * be explicit. These defaults reproduce the pre-table behaviour, which is a good default: a listed person's aside becomes a
 * candidate, an unlisted person's aside is ignored.
 */
import type { AdmissionCell } from '../core/model.ts'

export type { AdmissionCell }
export type Admission = 'explicit' | 'inferred' | 'ignore'

export const ADMISSION_OPTIONS = {
  listedUnaddressed: ['inferred', 'ignore'],
  unlistedAddressed: ['explicit', 'inferred', 'ignore'],
  unlistedUnaddressed: ['inferred', 'ignore'],
} as const satisfies Record<AdmissionCell, readonly Admission[]>

export type AdmissionRow = { [C in AdmissionCell]?: (typeof ADMISSION_OPTIONS)[C][number] }

export const ADMISSION_DEFAULTS: Readonly<Record<AdmissionCell, Admission>> = {
  listedUnaddressed: 'inferred',
  unlistedAddressed: 'ignore',
  unlistedUnaddressed: 'ignore',
}

export const ADMISSION_LABELS: Record<AdmissionCell, { zh: string; en: string }> = {
  listedUnaddressed: { zh: '名单内，未点名', en: 'On the list, not addressing the agent' },
  unlistedAddressed: { zh: '名单外，点名', en: 'Not on the list, addressing the agent' },
  unlistedUnaddressed: { zh: '名单外，未点名', en: 'Not on the list, not addressing the agent' },
}
