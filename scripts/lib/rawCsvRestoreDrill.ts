/**
 * #3080: the raw-CSV restore drill (ADR 0025 in taverns-red/ops).
 *
 * Restores the newest archived date and a few older ones from
 * `raw-csv-archive/` into `drill/<run id>/<date>/` in the same backup bucket,
 * checks the copy, then deletes it. Everything happens server side: no byte
 * passes through the runner.
 *
 * A date passes when:
 *   - its manifest parses;
 *   - the archive holds exactly the manifest's objects (none missing, none
 *     extra), each with the manifest's size and md5;
 *   - every restored copy reports the manifest's md5 and size.
 * The drill passes when every chosen date passes and nothing it restored is
 * left under `drill/<run id>/`. Cleanup runs even after a failure.
 *
 * Outputs hold dates, counts and reason codes built here, never a message
 * from GCS.
 */

import {
  ARCHIVE_PREFIX,
  RUN_ID_RE,
  archivePrefixOf,
  failure,
  isDate,
  parseManifest,
  pool,
  type ManifestEntry,
  type ObjectMeta,
} from './offsiteManifest.js'

export const DRILL_PREFIX = 'drill/'
export const DEFAULT_OLDER_DATES = 2

/** The bucket operations the drill needs. */
export interface DrillIo {
  /** Date folders under `raw-csv-archive/`. */
  listArchiveDates(): Promise<string[]>
  readManifest(date: string): Promise<Buffer | null>
  /** Every archive object under `raw-csv-archive/<date>/`, manifest included. */
  listArchive(date: string): Promise<ObjectMeta[]>
  /** Server-side copy into the drill name, create only. */
  restore(
    archiveName: string,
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
  archiveObjects: number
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
  /** Milliseconds, for the restore time. */
  clock: () => number
  concurrency?: number
  log: (line: string) => void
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
    archiveObjects: 0,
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
    listed = await io.listArchive(date)
  } catch (err) {
    row.reason = failure('list', err)
    return row
  }
  const prefix = archivePrefixOf(date)
  const manifestName = `${prefix}manifest.json`
  const archive = new Map(
    listed
      .filter(o => o.name.startsWith(prefix) && o.name !== manifestName)
      .map(o => [o.name.slice(prefix.length), o])
  )
  row.archiveObjects = archive.size
  const wanted = new Set(entries.map(e => e.name))
  row.extra = [...archive.keys()].filter(k => !wanted.has(k)).length

  const present: Array<{ entry: ManifestEntry; obj: ObjectMeta }> = []
  for (const entry of entries) {
    const obj = archive.get(entry.name)
    if (!obj) {
      row.missing++
      continue
    }
    if (obj.md5Hash !== entry.md5Hash || obj.size !== entry.size) {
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
      const copy = await io.restore(p.obj.name, p.obj.generation, target)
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
            ? 'md5-mismatch'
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
  const failures: Record<string, number> = {}
  const count = (reason: string) => {
    failures[reason] = (failures[reason] ?? 0) + 1
  }
  const rows: DrillDateRow[] = []
  const restored: Restored[] = []
  const started = opts.clock()
  let restoreSeconds = 0
  let chosen: string[] = []
  let cleanupLeft = 0

  try {
    let dates: string[] = []
    try {
      dates = await io.listArchiveDates()
    } catch (err) {
      count(failure('list-dates', err))
    }
    chosen = pickDrillDates(dates, opts.olderDates, opts.runId)
    if (chosen.length === 0 && Object.keys(failures).length === 0) {
      count('no-archive')
    }
    opts.log(
      `[restore-drill] ${dates.length} archived dates; checking ${chosen.length}: ${chosen.join(', ')}`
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
  const lines = [
    `## Raw-CSV restore drill (#3080): ${s.passed ? 'PASS' : 'FAIL'}`,
    '',
    `Run ${s.runId} restored ${s.objectsRestored} objects from \`${ARCHIVE_PREFIX}\` into \`${DRILL_PREFIX}${s.runId}/\` in ${s.restoreSeconds} s, then deleted them (${s.cleanupLeft} left).`,
    '',
    '| Date | Manifest | Archive | Restored | md5 matched | Mismatched | Missing | Extra | Result |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |',
    ...rows.map(
      r =>
        `| ${r.date} | ${r.manifestObjects} | ${r.archiveObjects} | ${r.restored} | ${r.md5Matched} | ${r.mismatched} | ${r.missing} | ${r.extra} | ${r.passed ? 'pass' : `fail: ${r.reason}`} |`
    ),
  ]
  const failed = Object.entries(s.failures)
  if (failed.length > 0) {
    lines.push('', '**Failures:**')
    for (const [reason, n] of failed) lines.push(`- ${reason}: ${n}`)
  }
  lines.push(
    '',
    'Runbook: docs/runbooks/data-restore.md, "Raw-CSV archive and restore drill (#3080)".'
  )
  return lines.join('\n') + '\n'
}
