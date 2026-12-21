/**
 * Numbers read from a raw CSV row, where absent or blank is null. The
 * published district file keeps numeric 0 for those, so readers that rank
 * ask the raw row whether a 0 was reported (clubStanding.test.ts "reads a 0
 * the raw row does not report as no figure").
 */

import type { ScrapedRecord } from '@taverns-red/shared-contracts'

export const MEMBERS_COLUMNS = [
  'Active Members',
  'Membership',
  'Members',
] as const

export const BASE_COLUMNS = ['Mem. Base', 'Membership Base', 'Base'] as const

export function readNumber(
  record: ScrapedRecord,
  keys: readonly string[]
): number | null {
  for (const key of keys) {
    const value = record[key]
    if (value === null || value === undefined) continue
    if (typeof value === 'number') return value
    const parsed = parseInt(String(value), 10)
    if (!isNaN(parsed)) return parsed
  }
  return null
}

/** A club's count, or null when its 0 only stands in for a missing cell. */
export function reportedCount(
  count: number,
  rawRow: ScrapedRecord | null | undefined,
  keys: readonly string[]
): number | null {
  if (!Number.isFinite(count)) return null
  if (count === 0 && rawRow && readNumber(rawRow, keys) === null) return null
  return count
}
