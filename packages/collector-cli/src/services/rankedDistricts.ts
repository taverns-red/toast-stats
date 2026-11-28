/**
 * A date's district scope: the ids its all-districts-rankings.json names.
 * A folder can hold a district that didn't exist on the date (#2439); an
 * in-place rewrite of it would be re-uploaded. Ids match by
 * canonicalDistrictId: 2 never matches 20 or 201, 02 matches 2
 * (FindAClubMergeDistricts.test.ts, FindAClubCarryForward.test.ts).
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { canonicalDistrictId } from '@taverns-red/analytics-core'

/**
 * The canonical ids `<snapshotDir>/all-districts-rankings.json` names, or
 * null when there is no such file or it names none: then nothing is scoped.
 * A file that cannot be parsed throws, so an unreadable scope never quietly
 * lets unranked districts back in.
 */
export async function readRankedDistricts(
  snapshotDir: string
): Promise<ReadonlySet<string> | null> {
  let text: string
  try {
    text = await readFile(join(snapshotDir, 'all-districts-rankings.json'), {
      encoding: 'utf-8',
    })
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  const parsed = JSON.parse(text) as {
    rankings?: Array<{ districtId?: unknown }>
  }
  const ids = (parsed.rankings ?? [])
    .map(r => r.districtId)
    .filter((id): id is string => typeof id === 'string')
    .map(canonicalDistrictId)
  return ids.length > 0 ? new Set(ids) : null
}

/** The ids in `ranked`, or all of them when there is no scope. */
export function onlyRanked(
  ids: readonly string[],
  ranked: ReadonlySet<string> | null
): string[] {
  return ranked
    ? ids.filter(id => ranked.has(canonicalDistrictId(id)))
    : [...ids]
}
