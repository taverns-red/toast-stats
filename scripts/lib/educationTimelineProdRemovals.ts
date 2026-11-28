/**
 * Which education timeline files promotion removes from prod (#3350). Pure;
 * the I/O is in ./promoteRunManifestRunner.ts (`--education-rollup`).
 *
 * build-education-rollup.sh removes from staging the current year's region
 * and district files a re-fold left with no point (#3320), and logs each in
 * the run's staging record, runs/<id>/removed-a<attempt>.jsonl. Promotion
 * only copies what staging holds, so without this prod would keep serving
 * the stale point. The COO's conditions (2026-11-28), each enforced by
 * educationTimelineProdRemovals.test.ts:
 *   - only names staging removed in this run (stage `education-rollup`, a
 *     region or district file), matched exactly against prod's listing,
 *     never one staging holds again, and only for a year whose timeline set
 *     this promote carried (its world.json is in the manifest);
 *   - more than TIMELINE_REMOVAL_MAX files, or more than
 *     TIMELINE_REMOVAL_MAX_PERCENT of the year's prod files, refuses all of
 *     them: Ron decides.
 */

import { EDUCATION_TIMELINE_PREFIX } from '@taverns-red/shared-contracts'
import { EDUCATION_ROLLUP_STAGE } from './educationRollupPlan.js'

export const TIMELINE_REMOVAL_MAX = 20
export const TIMELINE_REMOVAL_MAX_PERCENT = 5

/** A file build-education-rollup.sh may remove (its REMOVABLE pattern). */
const REMOVABLE = new RegExp(
  `^${EDUCATION_TIMELINE_PREFIX}/(\\d{4}-\\d{4})/(?:region|district)-[A-Za-z0-9]+\\.json$`
)

/** The program year a removable timeline path names, or null. */
export function removableTimelineYear(path: string): string | null {
  return REMOVABLE.exec(path)?.[1] ?? null
}

/**
 * The timeline files a staging removal record names (gcs-remove.sh lines,
 * every attempt of the run concatenated). A line that is not a record
 * throws: read as "nothing removed", prod would keep a stale file silently.
 */
export function stagedTimelineRemovals(jsonl: string): string[] {
  const out = new Set<string>()
  jsonl.split('\n').forEach((line, i) => {
    if (line.trim() === '') return
    let v: unknown
    try {
      v = JSON.parse(line)
    } catch {
      throw new Error(`staging removal record line ${i + 1} is not JSON`)
    }
    const rec = v as { path?: unknown; stage?: unknown } | null
    if (typeof rec?.path !== 'string' || typeof rec.stage !== 'string') {
      throw new Error(
        `staging removal record line ${i + 1} has no path or stage`
      )
    }
    if (rec.stage !== EDUCATION_ROLLUP_STAGE) return
    if (removableTimelineYear(rec.path) === null) return
    out.add(rec.path)
  })
  return [...out].sort()
}

export interface TimelineRemovalPlan {
  /** The prod objects to remove, sorted; empty when refused. */
  remove: string[]
  /** The ones the ceiling held back, for the alert. */
  held: string[]
  /** Why the ceiling refused them, or null. */
  refused: string | null
}

export function planTimelineProdRemovals(inputs: {
  /** From stagedTimelineRemovals. */
  staged: readonly string[]
  /** Every path this promote's manifest carries. */
  promoted: readonly string[]
  /** Timeline files staging holds now, under the staged years. */
  stagingHolds: ReadonlySet<string>
  /** Timeline files prod holds now, under the staged years. */
  prodHolds: ReadonlySet<string>
}): TimelineRemovalPlan {
  const promoted = new Set(inputs.promoted)
  const years = new Set<string>()
  const candidates = inputs.staged.filter(p => {
    const year = removableTimelineYear(p)
    if (year === null) return false
    if (!promoted.has(`${EDUCATION_TIMELINE_PREFIX}/${year}/world.json`)) {
      return false
    }
    if (inputs.stagingHolds.has(p) || !inputs.prodHolds.has(p)) return false
    years.add(year)
    return true
  })
  const base = [...inputs.prodHolds].filter(p =>
    [...years].some(y => p.startsWith(`${EDUCATION_TIMELINE_PREFIX}/${y}/`))
  ).length
  const n = candidates.length
  let refused: string | null = null
  if (n > TIMELINE_REMOVAL_MAX) {
    refused = `${n} timeline files to remove, more than the ${TIMELINE_REMOVAL_MAX} one run may remove`
  } else if (n * 100 > base * TIMELINE_REMOVAL_MAX_PERCENT) {
    refused = `${n} of the ${base} prod timeline files of ${[...years].sort().join(', ')}, more than ${TIMELINE_REMOVAL_MAX_PERCENT}%`
  }
  const sorted = [...candidates].sort()
  return refused === null
    ? { remove: sorted, held: [], refused: null }
    : { remove: [], held: sorted, refused }
}
