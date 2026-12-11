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
  manifestDates: readonly string[],
  sourceDates: readonly string[],
  today: string
): ManifestCoverage {
  const have = new Set(manifestDates.filter(isDate))
  const sorted = [...have].sort()
  const newest = sorted.length > 0 ? sorted[sorted.length - 1]! : null
  const ageDays = newest === null ? null : daysBetween(newest, today)
  const from = addDays(today, -(MANIFEST_LOOKBACK_DAYS - 1))
  const recent = [...new Set(sourceDates)].filter(
    d => isDate(d) && d >= from && d <= today
  )
  return {
    newest,
    ageDays,
    stale: ageDays === null || ageDays > MANIFEST_MAX_AGE_DAYS,
    recent: recent.length,
    missing: recent.filter(d => !have.has(d)).length,
  }
}

interface Restored {
  name: string
  generation: string
}

async function drillDate(
  io: DrillIo,
  date: string,
  opts: DrillOptions,
  restored: Restored[]
): Promise<DrillDateRow> {
  const row: DrillDateRow = {
    date,
    manifestObjects: 0,
    offsiteObjects: 0,
    restored: 0,
    md5Matched: 0,
    mismatched: 0,
    missing: 0,
    extra: 0,
    passed: false,
    reason: '',
  }
  let body: Buffer | null
  try {
    body = await io.readManifest(date)
  } catch (err) {
    row.reason = failure('manifest-read', err)
    return row
  }
  if (body === null) {
    row.reason = 'manifest-missing'
    return row
  }
  const parsed = parseManifest(body, date)
  if (!parsed.ok) {
    row.reason = 'manifest-invalid'
    return row
  }
  const entries = parsed.manifest.objects
  row.manifestObjects = entries.length

  let listed: ObjectMeta[]
  try {
    listed = await io.listOffsite(date)
  } catch (err) {
    row.reason = failure('list', err)
    return row
  }
  const prefix = sourcePrefixOf(date)
  const offsite = new Map(
    listed
      .filter(o => o.name.startsWith(prefix))
      .map(o => [o.name.slice(prefix.length), o])
  )
  row.offsiteObjects = offsite.size
  const wanted = new Set(entries.map(e => e.name))
  row.extra = [...offsite.keys()].filter(k => !wanted.has(k)).length

  const present: Array<{ entry: ManifestEntry; obj: ObjectMeta }> = []
  for (const entry of entries) {
    const obj = offsite.get(entry.name)
    if (!obj) {
      row.missing++
      continue
    }
    if (
      obj.generation !== entry.offsiteGeneration ||
      obj.md5Hash !== entry.md5Hash ||
      obj.crc32c !== entry.crc32c ||
      obj.size !== entry.size
    ) {
      row.mismatched++
      continue
    }
    present.push({ entry, obj })
  }

  const results = await pool(present, opts.concurrency ?? 8, async p => {
    let target: string
    try {
      target = drillObjectName(opts.runId, date, p.entry.name)
    } catch {
      return 'bad-name'
    }
    try {
      const copy = await io.restore(
        p.obj.name,
        p.entry.offsiteGeneration,
        target
      )
      restored.push({ name: copy.name, generation: copy.generation })
      return copy.md5Hash === p.entry.md5Hash && copy.size === p.entry.size
        ? 'match'
        : 'mismatch'
    } catch (err) {
      return failure('restore', err)
    }
  })
  for (const r of results) {
    if (r === 'match') {
      row.restored++
      row.md5Matched++
    } else if (r === 'mismatch') {
      row.restored++
      row.mismatched++
    } else if (row.reason === '') {
      row.reason = r
    }
  }
  row.passed =
    row.reason === '' &&
    row.missing === 0 &&
    row.extra === 0 &&
    row.mismatched === 0 &&
    row.md5Matched === entries.length
  if (!row.passed && row.reason === '') {
    row.reason =
      row.missing > 0
        ? 'missing'
        : row.extra > 0
          ? 'extra'
          : row.mismatched > 0
            ? 'mismatch'
            : 'incomplete'
  }
  return row
}

async function cleanup(
  io: DrillIo,
  runId: string,
  restored: readonly Restored[],
  opts: DrillOptions
): Promise<{ left: number; reason: string }> {
  let reason = ''
  await pool(restored, opts.concurrency ?? 8, async r => {
    try {
      await io.remove(r.name, r.generation)
    } catch (err) {
      if (reason === '') reason = failure('cleanup', err)
    }
  })
  try {
    const left = await io.listDrill(`${DRILL_PREFIX}${runId}/`)
    return { left: left.length, reason }
  } catch (err) {
    return { left: restored.length, reason: failure('cleanup-list', err) }
  }
}

export async function runDrill(
  io: DrillIo,
  opts: DrillOptions
): Promise<DrillResult> {
  if (!RUN_ID_RE.test(opts.runId)) throw new Error('bad run id')
  if (!isDate(opts.today)) throw new Error('bad today')
  const failures: Record<string, number> = {}
  const count = (reason: string, n = 1) => {
    failures[reason] = (failures[reason] ?? 0) + n
  }
  const rows: DrillDateRow[] = []
  const restored: Restored[] = []
  const started = opts.clock()
  let restoreSeconds = 0
  let chosen: string[] = []
  let cleanupLeft = 0
  let coverage: ManifestCoverage = {
    newest: null,
    ageDays: null,
    stale: true,
    recent: 0,
    missing: 0,
  }

  try {
    let manifestDates: string[] = []
    let manifestsListed = true
    try {
      manifestDates = await io.listManifestDates()
    } catch (err) {
      manifestsListed = false
      count(failure('list-manifests', err))
    }
    let sourceDates: string[] = []
    try {
      sourceDates = await io.listSourceDates()
    } catch (err) {
      count(failure('list-source-dates', err))
    }
    coverage = manifestCoverage(manifestDates, sourceDates, opts.today)
    if (manifestsListed && coverage.newest === null) count('no-manifest')
    else if (manifestsListed && coverage.stale) count('manifest-stale')
    if (coverage.missing > 0) count('manifests-missing', coverage.missing)
    opts.log(
      `[restore-drill] newest manifest ${coverage.newest ?? 'none'} (${coverage.ageDays ?? '-'} days old); ${coverage.missing} of ${coverage.recent} staging dates in the last ${MANIFEST_LOOKBACK_DAYS} days have no manifest`
    )

    chosen = pickDrillDates(manifestDates, opts.olderDates, opts.runId)
    opts.log(
      `[restore-drill] ${manifestDates.length} manifested dates; checking ${chosen.length}: ${chosen.join(', ')}`
    )
    for (const date of chosen) {
      const row = await drillDate(io, date, opts, restored)
      rows.push(row)
      if (!row.passed) count(row.reason)
      opts.log(
        `[restore-drill] ${date}: ${row.passed ? 'pass' : `FAIL (${row.reason})`}, ${row.md5Matched}/${row.manifestObjects} md5 matched`
      )
    }
    restoreSeconds = Math.round((opts.clock() - started) / 100) / 10
  } finally {
    const c = await cleanup(io, opts.runId, restored, opts)
    cleanupLeft = c.left
    if (c.reason !== '') count(c.reason)
    if (c.left > 0) count('cleanup-left')
    opts.log(
      `[restore-drill] cleanup: removed ${restored.length - c.left}, left ${c.left}`
    )
  }

  const sum = (k: keyof DrillDateRow) =>
    rows.reduce((n, r) => n + Number(r[k]), 0)
  const summary: DrillSummary = {
    runId: opts.runId,
    passed:
      rows.length > 0 &&
      rows.every(r => r.passed) &&
      cleanupLeft === 0 &&
      Object.keys(failures).length === 0,
    today: opts.today,
    newestManifest: coverage.newest,
    newestManifestAgeDays: coverage.ageDays,
    recentSourceDates: coverage.recent,
    missingManifests: coverage.missing,
    datesChecked: rows.length,
    dates: chosen,
    objectsRestored: sum('restored'),
    md5Matched: sum('md5Matched'),
    mismatched: sum('mismatched'),
    missing: sum('missing'),
    extra: sum('extra'),
    restoreSeconds,
    cleanupLeft,
    failures,
  }
  return { rows, summary, markdown: renderDrillMarkdown(summary, rows) }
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
