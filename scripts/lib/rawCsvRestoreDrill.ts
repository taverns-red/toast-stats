/**
 * #3080: the raw-CSV restore drill (ADR 0025 in taverns-red/ops).
 *
 * The daily offsite copy (#3478) keeps every staging `raw-csv/<date>/` in
 * the offsite bucket and, once a date checks out, writes
 * `raw-csv-manifests/<date>.json` there. The drill restores the newest
 * manifested date and a few older ones from the offsite bucket into
 * `drill/<run id>/<date>/` in the backup bucket, checks the copies, then
 * deletes them. Everything happens server side: no byte passes through the
 * runner.
 *
 * The drill fails when:
 *   - the newest manifest is more than 7 days old (the daily has stopped
 *     writing them);
 *   - a staging date from the last 14 days has no manifest (its offsite copy
 *     was partial, mismatched or never ran). Reported as a count only;
 *   - a chosen date's manifest does not parse, or the offsite bucket does
 *     not hold exactly its objects at the pinned generations with the same
 *     size, md5 and crc32c;
 *   - a restored copy reports a different md5 or size;
 *   - anything it restored is left under `drill/<run id>/`. Cleanup runs
 *     even after a failure.
 *
 * Outputs hold dates, counts and reason codes built here, never a message
 * from GCS.
 */

import {
  RUN_ID_RE,
  addDays,
  daysBetween,
  failure,
  isDate,
  parseManifest,
  pool,
  sourcePrefixOf,
  type ManifestEntry,
  type ObjectMeta,
} from './offsiteManifest.js'

export const DRILL_PREFIX = 'drill/'
export const DEFAULT_OLDER_DATES = 2
/** The newest manifest may be at most this many days old. */
export const MANIFEST_MAX_AGE_DAYS = 7
/** Every staging date in this many days, today included, needs a manifest. */
export const MANIFEST_LOOKBACK_DAYS = 14

/** The bucket operations the drill needs. */
export interface DrillIo {
  /** Dates with a manifest in the offsite bucket. */
  listManifestDates(): Promise<string[]>
  /** Date folders under staging `raw-csv/`: the dates the daily copied. */
  listSourceDates(): Promise<string[]>
  /** A manifest's bytes, or null when there is none. */
  readManifest(date: string): Promise<Buffer | null>
  /** Every offsite object under `raw-csv/<date>/`. */
  listOffsite(date: string): Promise<ObjectMeta[]>
  /** Server-side copy of that offsite generation to the drill name, create only. */
  restore(
    offsiteName: string,
    generation: string,
    drillName: string
  ): Promise<ObjectMeta>
  /** Delete a drill object, only at that generation. */
  remove(drillName: string, generation: string): Promise<void>
  /** Every object under a drill prefix. */
  listDrill(prefix: string): Promise<ObjectMeta[]>
}

export interface DrillDateRow {
  date: string
  manifestObjects: number
  offsiteObjects: number
  restored: number
  md5Matched: number
  mismatched: number
  missing: number
  extra: number
  passed: boolean
  /** A code built here; never a message from elsewhere. */
  reason: string
}

export interface DrillSummary {
  runId: string
  passed: boolean
  today: string
  newestManifest: string | null
  newestManifestAgeDays: number | null
  /** Staging dates in the last 14 days. */
  recentSourceDates: number
  /** Of those, how many have no manifest. A count only. */
  missingManifests: number
  datesChecked: number
  dates: string[]
  objectsRestored: number
  md5Matched: number
  mismatched: number
  missing: number
  extra: number
  restoreSeconds: number
  cleanupLeft: number
  failures: Record<string, number>
}

export interface DrillResult {
  rows: DrillDateRow[]
  summary: DrillSummary
  markdown: string
}

export interface DrillOptions {
  runId: string
  olderDates: number
  /** UTC date the run treats as today (YYYY-MM-DD). */
  today: string
  /** Milliseconds, for the restore time. */
  clock: () => number
  concurrency?: number
  log: (line: string) => void
}

export interface ManifestCoverage {
  newest: string | null
  ageDays: number | null
  stale: boolean
  /** Staging dates in the lookback window. */
  recent: number
  /** Of those, how many have no manifest. */
  missing: number
}

const SAFE_REL = /^(?!.*(^|\/)\.\.?(\/|$))[^\s\\]+$/

/** `drill/<run id>/<date>/<path under the date>`. */
export function drillObjectName(
  runId: string,
  date: string,
  rel: string
): string {
  if (!RUN_ID_RE.test(runId)) throw new Error('bad run id')
  if (!isDate(date)) throw new Error('bad date')
  if (!SAFE_REL.test(rel) || rel.startsWith('/')) throw new Error('bad path')
  return `${DRILL_PREFIX}${runId}/${date}/${rel}`
}

/** A small deterministic hash, so a run's sample can be repeated. */
function seeded(seed: string): () => number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return () => {
    h ^= h << 13
    h ^= h >>> 17
    h ^= h << 5
    return (h >>> 0) / 4294967296
  }
}

/** The newest date first, then `older` distinct others picked by the seed. */
export function pickDrillDates(
  dates: readonly string[],
  older: number,
  seed: string
): string[] {
  const sorted = [...new Set(dates.filter(isDate))].sort()
  if (sorted.length === 0) return []
  const newest = sorted[sorted.length - 1]!
  const rest = sorted.slice(0, -1)
  const rand = seeded(seed)
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[rest[i], rest[j]] = [rest[j]!, rest[i]!]
  }
  return [newest, ...rest.slice(0, Math.max(0, older))]
}

/** How fresh and complete the manifests are, from the two listings. */
export function manifestCoverage(
  _manifestDates: readonly string[],
  _sourceDates: readonly string[],
  _today: string
): ManifestCoverage {
  throw new Error('not implemented')
}

interface Restored {
  name: string
  generation: string
}

export async function runDrill(
  _io: DrillIo,
  _opts: DrillOptions
): Promise<DrillResult> {
  throw new Error('not implemented')
}

export function renderDrillMarkdown(
  s: DrillSummary,
  rows: readonly DrillDateRow[]
): string {
  const age =
    s.newestManifestAgeDays === null
      ? ''
      : ` (${s.newestManifestAgeDays} days old; the limit is ${MANIFEST_MAX_AGE_DAYS})`
  const lines = [
    `## Raw-CSV restore drill (#3080): ${s.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Newest offsite manifest: ${s.newestManifest ?? 'none'}${age}.`,
    `Staging dates in the last ${MANIFEST_LOOKBACK_DAYS} days without an offsite manifest: ${s.missingManifests} of ${s.recentSourceDates}.`,
    '',
    `Run ${s.runId} restored ${s.objectsRestored} objects from the offsite bucket into \`${DRILL_PREFIX}${s.runId}/\` in the backup bucket in ${s.restoreSeconds} s, then deleted them (${s.cleanupLeft} left).`,
    '',
    '| Date | Manifest | Offsite | Restored | md5 matched | Mismatched | Missing | Extra | Result |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...rows.map(
      r =>
        `| ${r.date} | ${r.manifestObjects} | ${r.offsiteObjects} | ${r.restored} | ${r.md5Matched} | ${r.mismatched} | ${r.missing} | ${r.extra} | ${r.passed ? 'pass' : `fail: ${r.reason}`} |`
    ),
  ]
  const failed = Object.entries(s.failures)
  if (failed.length > 0) {
    lines.push('', '**Failures:**')
    for (const [reason, n] of failed) lines.push(`- ${reason}: ${n}`)
  }
  lines.push(
    '',
    'Runbook: docs/runbooks/data-restore.md, "Raw-CSV restore drill (#3080)".'
  )
  return lines.join('\n') + '\n'
}
