/** Which fields differ between two versions of a stored value, by name. */

import { isDeepStrictEqual } from 'node:util'

export type FieldCounts = Record<string, number>

type Record_ = Record<string, unknown>

const isRecord = (v: unknown): v is Record_ =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const districtIds = (v: unknown): string[] | null =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every(x => typeof (x as Record_)?.['districtId'] === 'string')
    ? v.map(x => (x as Record_)['districtId'] as string)
    : null

/**
 * Add to `out` one count per differing value, named by its path with district
 * ids left out.
 */
export function countChanges(
  before: unknown,
  after: unknown,
  at: string,
  out: FieldCounts
): void {
  if (isDeepStrictEqual(before, after)) return
  const name = (key: string) => (at ? `${at}.${key}` : key)
  const ids = districtIds(before)
  const nextIds = districtIds(after)
  if (ids && nextIds) {
    if (!isDeepStrictEqual(ids, nextIds)) {
      out[`${at} order`] = (out[`${at} order`] ?? 0) + 1
    }
    const next = new Map(nextIds.map((id, i) => [id, (after as unknown[])[i]]))
    ;(before as unknown[]).forEach((row, i) =>
      countChanges(row, next.get(ids[i]!), `${at}[]`, out)
    )
    return
  }
  if (isRecord(before) && isRecord(after)) {
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      const child =
        at === 'distinguishedDistrict' ? 'distinguishedDistrict.*' : name(key)
      countChanges(before[key], after[key], child, out)
    }
    return
  }
  out[at] = (out[at] ?? 0) + 1
}

/** The only names a correction may change. */
const EXPECTED = [
  /^rankings\[\]\.(distinguishedClubs|distinguishedPercent|distinguishedRank|aggregateScore|overallRank)$/,
  /^rankings order$/,
  /^rank-history\.(aggregateScore|distinguishedRank|overallRank|distinguishedTied)$/,
  /^performance-targets\.(data\.distinguishedClubsRankings\.|metadata\.checksum$)/,
  /^distinguishedDistrict\./,
  /^officerAwards\.educationTraining\[\]\.qualifies$/,
  /^leadershipExcellenceAward\.allDistricts\[\]\.onTrack$/,
  /^global-totals\.(distinguishedClubs|distinguishedDistricts)\./,
]

export const unexpectedFields = (fields: FieldCounts): string[] =>
  Object.keys(fields).filter(name => !EXPECTED.some(p => p.test(name)))

export const listFields = (fields: FieldCounts): string =>
  Object.keys(fields)
    .sort()
    .map(name => `${name} ${fields[name]}`)
    .join(', ')

/**
 * `computed`, restricted to the fields `published` has: the correction never
 * adds one. `distinguishedTied` is kept, being present only when true.
 */
export function asPublishedShape(
  computed: unknown,
  published: unknown
): unknown {
  if (isRecord(computed) && isRecord(published)) {
    return Object.fromEntries(
      Object.keys(computed)
        .filter(k => k in published || k === 'distinguishedTied')
        .map(k => [k, asPublishedShape(computed[k], published[k])])
    )
  }
  return computed
}
