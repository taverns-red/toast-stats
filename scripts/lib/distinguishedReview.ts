/**
 * What the correction report gives a reviewer (#3650): digests of what would
 * change and every status that moves. It is the report artifact only; no
 * published file carries any of it.
 */

import { createHash } from 'node:crypto'
import { Refusal, type AwardsFile } from './distinguishedRead.js'

export const fileDigest = (bytes: Buffer | string): string =>
  createHash('sha256').update(bytes).digest('hex')

export type StatusField =
  | 'distinguishedDistrict.currentTier'
  | 'officerAwards.educationTraining.qualifies'
  | 'leadershipExcellenceAward.onTrack'

export interface StatusChange {
  districtId: string
  field: StatusField
  from: string | boolean
  to: string | boolean
}

// Lowest first. 'Unknown' says only that the tier could not be worked out.
const TIERS = [
  'NotDistinguished',
  'Unknown',
  'Distinguished',
  'Select',
  'Presidents',
  'Smedley',
]

const rank = (value: unknown): number =>
  typeof value === 'boolean' ? Number(value) : TIERS.indexOf(value as string)

function statuses(file: AwardsFile): Map<string, Map<StatusField, unknown>> {
  const out = new Map<string, Map<StatusField, unknown>>()
  const set = (id: string, field: StatusField, value: unknown) => {
    if (value === undefined) return
    const row = out.get(id) ?? new Map<StatusField, unknown>()
    out.set(id, row.set(field, value))
  }
  for (const [id, row] of Object.entries(file.distinguishedDistrict ?? {})) {
    set(
      id,
      'distinguishedDistrict.currentTier',
      (row as { currentTier?: unknown }).currentTier
    )
  }
  for (const row of file.officerAwards?.educationTraining ?? []) {
    set(
      row.districtId,
      'officerAwards.educationTraining.qualifies',
      row.qualifies
    )
  }
  for (const row of file.leadershipExcellenceAward?.allDistricts ?? []) {
    set(row.districtId, 'leadershipExcellenceAward.onTrack', row.onTrack)
  }
  return out
}

/**
 * The statuses that move. Counting clubs can only raise one, so anything
 * else is refused (distinguishedReview.test.ts).
 */
export function statusChanges(
  published: AwardsFile,
  next: AwardsFile
): StatusChange[] {
  const after = statuses(next)
  const out: StatusChange[] = []
  for (const [districtId, fields] of statuses(published)) {
    for (const [field, from] of fields) {
      const to = after.get(districtId)?.get(field)
      if (to === from) continue
      if (rank(from) < 0 || rank(to) <= rank(from)) {
        throw new Refusal(
          `district ${districtId}: ${field} would go down or is unknown, ${String(from)} to ${String(to)}`
        )
      }
      out.push({
        districtId,
        field,
        from: from as string | boolean,
        to: to as string | boolean,
      })
    }
  }
  return out
}
