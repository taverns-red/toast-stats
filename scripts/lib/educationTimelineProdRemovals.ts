/**
 * Which education timeline files promotion removes from prod (#3350): only
 * names staging removed in this run, prod still holds and staging does not.
 * Promotion copies, never deletes, so without this prod keeps stale points.
 * The COO's conditions and the ceiling are in runbooks/data-restore.md
 * ("Education timeline removals"); educationTimelineProdRemovals.test.ts.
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

/**
 * Why removing `paths` in one run is refused, or null: more than
 * TIMELINE_REMOVAL_MAX in all, or more than TIMELINE_REMOVAL_MAX_PERCENT of
 * one year's files in `holds`. Staging (build-education-rollup.ts) and prod
 * share it, so the two ceilings cannot drift apart (#3387).
 */
export function timelineRemovalRefusal(
  paths: readonly string[],
  holds: ReadonlySet<string>,
  what = 'timeline files'
): string | null {
  const n = paths.length
  if (n > TIMELINE_REMOVAL_MAX) {
    return `${n} timeline files to remove, more than the ${TIMELINE_REMOVAL_MAX} one run may remove`
  }
  const years = new Set(
    paths.map(removableTimelineYear).filter((y): y is string => y !== null)
  )
  // Each year against its own files, so a small year cannot hide behind a
  // big one (the per-year ceiling test).
  for (const year of [...years].sort()) {
    const inYear = (p: string) =>
      p.startsWith(`${EDUCATION_TIMELINE_PREFIX}/${year}/`)
    const k = paths.filter(inYear).length
    const base = [...holds].filter(inYear).length
    if (k * 100 > base * TIMELINE_REMOVAL_MAX_PERCENT) {
      return `${k} of the ${base} ${what} of ${year}, more than ${TIMELINE_REMOVAL_MAX_PERCENT}%`
    }
  }
  return null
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
  const candidates = inputs.staged.filter(p => {
    const year = removableTimelineYear(p)
    if (year === null) return false
    if (!promoted.has(`${EDUCATION_TIMELINE_PREFIX}/${year}/world.json`)) {
      return false
    }
    return !inputs.stagingHolds.has(p) && inputs.prodHolds.has(p)
  })
  const refused = timelineRemovalRefusal(
    candidates,
    inputs.prodHolds,
    'prod timeline files'
  )
  const sorted = [...candidates].sort()
  return refused === null
    ? { remove: sorted, held: [], refused: null }
    : { remove: [], held: sorted, refused }
}
