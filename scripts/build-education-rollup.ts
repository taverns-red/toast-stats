/**
 * Education rollup — Runner (#1801, epic #1781)
 *
 * Thin glue around the pure fold in ./lib/educationRollup.js. Two commands:
 *
 *   plan --ledger <dir>
 *     stdin: staged snapshot dates, one per line. stdout: one TSV line per
 *     program year — `<PY>\t<source>\t<rankingsDate|->\t<candidates|->`,
 *     candidates comma-separated, newest first — for the caller to download.
 *     The ledger PYs are the `<dir>/<PY>/` directories the caller synced.
 *
 *   build --ledger <dir> --inputs <dir> --region-history <file> --out <dir>
 *     For every PY directory under <inputs> (one per plan line):
 *       - `ledger-history`: <ledger>/<PY>/district_*.json;
 *       - `reports`: <inputs>/<PY>/reports-date names the snapshot date read,
 *         <inputs>/<PY>/reports/district_*_reports.json the datasets; no
 *         reports-date ⇒ the PY is omitted (named in the index, never zero);
 *       - <inputs>/<PY>/all-districts-rankings.json, if present, lists the
 *         PY's districts, so a district without a file is "not available".
 *     Every input is validated against its shared contract (fail closed: a
 *     contract violation is a bug, and the previous derived/ copy stands);
 *     gzip layers are peeled (gcloud 568 hands back `-Z` bytes as stored).
 *     A missing region-history file ⇒ no region rollups. Writes
 *     <out>/<PY>.json and <out>/index.json (compact JSON), each validated.
 *     Optional --timeline-in <dir> --timeline-current <PY> (#2591): the
 *     education timeline files already published, <dir>/<PY>/<entity>.json
 *     (world.json, region-<n>.json, district-<id>.json). <PY> = the current
 *     PY: every entity's point for its reports date is appended, and ONLY the
 *     files whose data changed are written, to <out>/timeline/<PY>/<file>
 *     (scripts/lib/educationTimeline.ts). The current PY is seeded only if its
 *     <dir>/<PY>/ exists (the caller read the bucket; empty = first run).
 *     Other PYs in <dir> may hold just world.json, to be named in the index
 *     (`timelines`, by PY prefix). A PY whose files fail their contract is
 *     warned about, left as it is and not named: it never stops the rollup.
 *     Optional --timeline-full <PY,...> (#3321): earlier PYs whose whole
 *     prefix the caller read. An earlier PY whose rollup date is newer than
 *     its stored asOf, or at that asOf with other world totals (#3367), is
 *     folded only if listed here. So is the refresh of the current PY's
 *     ghosts when they no longer end at the previous PY's last point
 *     (#3367), or any of them disagrees with the previous PY's rollup
 *     (#3399). Otherwise that PY is named in <out>/needs-full.txt for the
 *     caller to read and build again. A listed PY with files that fail
 *     their contract is folded without them; they are named in an ::error::.
 *
 * Logs go to stderr; stdout is ONE JSON line (R4).
 * Exit codes: 0 written · 1 a missing or invalid input, or a fold error
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import {
  AllDistrictsRankingsDataSchema,
  DistrictRegionHistorySchema,
  DistrictReportsDatasetSchema,
  EDUCATION_TIMELINE_PREFIX,
  EducationLedgerHistoryFileSchema,
  EducationRollupIndexSchema,
  EducationRollupProgramYearSchema,
  EducationTimelineEntitySchema,
  educationTimelineEntityFile,
  type DistrictRegionHistory,
  type DistrictReportsDataset,
  type EducationLedgerHistoryFile,
  type EducationRollupIndex,
  type EducationRollupProgramYear,
  type EducationTimelineEntity,
} from '@taverns-red/shared-contracts'
import type { z } from 'zod'
import {
  MAX_REPORT_CANDIDATES,
  buildEducationRollupIndex,
  planEducationRollup,
  rollUpEducationProgramYear,
  type OmittedProgramYear,
} from './lib/educationRollup.js'
import { planTimelineUpdates } from './lib/educationTimeline.js'
import { timelineRemovalRefusal } from './lib/educationTimelineProdRemovals.js'
import { summarizeZodIssues } from './lib/zodIssueSummary.js'

const PROGRAM_YEAR = /^\d{4}-\d{4}$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function log(msg: string): void {
  process.stderr.write(`${msg}\n`)
}

function fail(msg: string): never {
  log(`::error::build-education-rollup: ${msg}`)
  process.exit(1)
}

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`)
  const value = i >= 0 ? process.argv[i + 1] : undefined
  if (!value) fail(`missing required argument --${name}`)
  return value
}

function optArg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? (process.argv[i + 1] ?? null) : null
}

/** Read a JSON file, peeling every gzip layer first. */
function readJson(file: string): unknown {
  let bytes = fs.readFileSync(file)
  while (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    bytes = gunzipSync(bytes)
  }
  try {
    return JSON.parse(bytes.toString('utf-8'))
  } catch (err) {
    fail(`${file} is not JSON: ${(err as Error).message}`)
  }
}

function readValid<T>(file: string, schema: z.ZodType<T>, what: string): T {
  const parsed = schema.safeParse(readJson(file))
  if (!parsed.success) {
    fail(
      `${file} violates the ${what} contract: ${summarizeZodIssues(parsed.error.issues)}`
    )
  }
  return parsed.data
}

function programYearDirs(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory() && PROGRAM_YEAR.test(e.name))
    .map(e => e.name)
    .sort()
}

function jsonFiles(dir: string, pattern: RegExp): string[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter(f => pattern.test(f))
    .sort()
    .map(f => path.join(dir, f))
}

function plan(): void {
  const ledgerPys = programYearDirs(arg('ledger'))
  const dates = fs
    .readFileSync(0, 'utf-8')
    .split('\n')
    .map(s => s.trim())
  for (const p of planEducationRollup(ledgerPys, dates)) {
    process.stdout.write(
      [
        p.programYear,
        p.source,
        p.rankingsDate ?? '-',
        p.reportCandidates.length > 0 ? p.reportCandidates.join(',') : '-',
      ].join('\t') + '\n'
    )
  }
}

/**
 * The timeline files already published, per PY; PYs with a file that cannot
 * be read, and those files' names. Every file is read, so a PY read in full
 * can be folded without its bad files (#3399).
 */
function readExistingTimelines(full: ReadonlySet<string>): {
  existing: Map<string, Map<string, EducationTimelineEntity>>
  blocked: Set<string>
  unreadable: Map<string, Set<string>>
} {
  const existing = new Map<string, Map<string, EducationTimelineEntity>>()
  const blocked = new Set<string>()
  const unreadable = new Map<string, Set<string>>()
  const dir = optArg('timeline-in')
  if (!dir) return { existing, blocked, unreadable }
  for (const py of programYearDirs(dir)) {
    const files = new Map<string, EducationTimelineEntity>()
    const bad = new Set<string>()
    for (const f of jsonFiles(
      path.join(dir, py),
      /^(world|region-[A-Za-z0-9]+|district-[A-Za-z0-9]+)\.json$/
    )) {
      const name = path.basename(f)
      const parsed = EducationTimelineEntitySchema.safeParse(readJsonOrNull(f))
      const why = !parsed.success
        ? summarizeZodIssues(parsed.error.issues)
        : parsed.data.programYear !== py
          ? `names program year ${parsed.data.programYear}`
          : educationTimelineEntityFile(
                parsed.data.entity.kind,
                parsed.data.entity.id
              ) !== name
            ? `holds ${parsed.data.entity.kind} ${parsed.data.entity.id ?? ''}, not what its name says`
            : null
      if (parsed.success && why === null) files.set(name, parsed.data)
      else {
        blocked.add(py)
        bad.add(name)
        log(
          full.has(py)
            ? `::error::education timeline ${py}/${name} is unreadable (${why}): it is left as it is`
            : `::error::education timeline ${py}/${name} is unreadable (${why}): ${py} is left as it is, not updated; its row in the previous index is kept`
        )
      }
    }
    existing.set(py, files)
    if (bad.size > 0) unreadable.set(py, bad)
  }
  return { existing, blocked, unreadable }
}

function readJsonOrNull(file: string): unknown {
  try {
    let bytes = fs.readFileSync(file)
    while (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
      bytes = gunzipSync(bytes)
    }
    return JSON.parse(bytes.toString('utf-8'))
  } catch {
    return null
  }
}

/** The `timelines` rows of the last published index (`--previous-index`). */
function previousTimelineRows(): NonNullable<
  EducationRollupIndex['timelines']
> {
  const file = optArg('previous-index')
  if (!file || !fs.existsSync(file)) return []
  const parsed = EducationRollupIndexSchema.safeParse(readJsonOrNull(file))
  if (!parsed.success) {
    log(
      `::warning::the previous rollup index is unreadable (${summarizeZodIssues(parsed.error.issues)}): no timeline row is carried forward`
    )
    return []
  }
  return parsed.data.timelines ?? []
}

/**
 * Fold today's reports date into the current PY's entity files; validate.
 * `held`: the files the removal ceiling held back, as `<PY>/<file>`.
 */
function foldTimelines(
  rollups: readonly EducationRollupProgramYear[]
): ReturnType<typeof planTimelineUpdates> & { held: string[] } {
  const current = optArg('timeline-current')
  if (!current) {
    return {
      written: [],
      rows: [],
      skipped: [],
      needsPrior: [],
      removed: [],
      needsFull: [],
      blockedRefresh: [],
      held: [],
    }
  }
  const full = new Set(
    (optArg('timeline-full') ?? '')
      .split(',')
      .filter(py => PROGRAM_YEAR.test(py))
  )
  const { existing, blocked, unreadable } = readExistingTimelines(full)
  const previousRows = previousTimelineRows()
  const planWith = (held: ReadonlyMap<string, ReadonlySet<string>>) =>
    planTimelineUpdates(
      rollups,
      existing,
      current,
      blocked,
      previousRows,
      full,
      unreadable,
      held
    )
  const first = planWith(new Map())
  // #3387: staging gets the ceiling prod has (#3350), counted against the
  // files this run read of each year it removes from (all of them, since
  // only a year read in full is folded). Over it, the removals are held
  // back, as prod holds them, and the uploads go on: failing the run would
  // stop the daily education data until someone acts.
  const removing = first.removed.flatMap(r =>
    r.files.map(n => `${EDUCATION_TIMELINE_PREFIX}/${r.programYear}/${n}`)
  )
  const holds = new Set(
    first.removed.flatMap(r =>
      [
        ...(existing.get(r.programYear)?.keys() ?? []),
        ...(unreadable.get(r.programYear) ?? []),
      ].map(n => `${EDUCATION_TIMELINE_PREFIX}/${r.programYear}/${n}`)
    )
  )
  const refusal = timelineRemovalRefusal(removing, holds)
  // #3433: held back, the files are planned again as kept, so no ghost is
  // cleared and no world is rebuilt on the removal that did not happen.
  const plan =
    refusal === null
      ? first
      : planWith(
          new Map(first.removed.map(r => [r.programYear, new Set(r.files)]))
        )
  if (refusal !== null) {
    log(
      `::error::education timeline removals held back: ${refusal}. None removed, and they are kept as they are: ${removing.join(', ')}`
    )
  }
  for (const s of plan.skipped) {
    log(
      `::warning::education timeline ${s.programYear} not updated: ${s.reason}`
    )
  }
  for (const b of plan.blockedRefresh) {
    log(`::error::education timeline ${b.programYear}: ${b.reason}`)
  }
  for (const w of plan.written) {
    for (const [name, file] of w.files) {
      const checked = EducationTimelineEntitySchema.safeParse(file)
      if (!checked.success) {
        fail(
          `${w.programYear}/${name} violates its contract: ${summarizeZodIssues(checked.error.issues)}`
        )
      }
    }
  }
  const held = first.removed.flatMap(r =>
    r.files.map(n => `${r.programYear}/${n}`)
  )
  return refusal === null
    ? { ...plan, held: [] }
    : { ...plan, removed: [], held }
}

function build(): void {
  const ledgerDir = arg('ledger')
  const inputsDir = arg('inputs')
  const regionFile = arg('region-history')
  const outDir = arg('out')

  let regionHistory: DistrictRegionHistory | null = null
  if (fs.existsSync(regionFile)) {
    regionHistory = readValid(
      regionFile,
      DistrictRegionHistorySchema,
      'district-region-history'
    )
  } else {
    log(`no region history at ${regionFile}: no region rollups this run`)
  }

  const ledgerPys = new Set(programYearDirs(ledgerDir))
  const rollups: EducationRollupProgramYear[] = []
  const omitted: OmittedProgramYear[] = []

  for (const programYear of programYearDirs(inputsDir)) {
    const dir = path.join(inputsDir, programYear)
    const rankingsFile = path.join(dir, 'all-districts-rankings.json')
    const districtIds = fs.existsSync(rankingsFile)
      ? readValid(
          rankingsFile,
          AllDistrictsRankingsDataSchema,
          'all-districts-rankings'
        ).rankings.map(r => r.districtId)
      : []

    let ledgerFiles: EducationLedgerHistoryFile[] = []
    let reports: DistrictReportsDataset[] = []
    let sourceDate: string | null = null
    const source = ledgerPys.has(programYear) ? 'ledger-history' : 'reports'
    if (source === 'ledger-history') {
      ledgerFiles = jsonFiles(
        path.join(ledgerDir, programYear),
        /^district_[A-Za-z0-9]+\.json$/
      ).map(f =>
        readValid(
          f,
          EducationLedgerHistoryFileSchema,
          'education-ledger-history'
        )
      )
    } else {
      const dateFile = path.join(dir, 'reports-date')
      if (!fs.existsSync(dateFile)) {
        omitted.push({
          programYear,
          reason: `no reports at any of the program year's last ${MAX_REPORT_CANDIDATES} snapshot dates`,
        })
        log(`::warning::education rollup: ${programYear} omitted (no reports)`)
        continue
      }
      sourceDate = fs.readFileSync(dateFile, 'utf-8').trim()
      if (!ISO_DATE.test(sourceDate)) {
        fail(`${dateFile} is not a YYYY-MM-DD date: "${sourceDate}"`)
      }
      reports = jsonFiles(
        path.join(dir, 'reports'),
        /^district_[A-Za-z0-9]+_reports\.json$/
      ).map(f => readValid(f, DistrictReportsDatasetSchema, 'district-reports'))
    }

    const rollup = rollUpEducationProgramYear({
      programYear,
      source,
      sourceDate,
      ledgerFiles,
      reports,
      districtIds,
      regionHistory,
    })
    const checked = EducationRollupProgramYearSchema.safeParse(rollup)
    if (!checked.success) {
      fail(
        `${programYear} rollup violates its contract: ${summarizeZodIssues(checked.error.issues)}`
      )
    }
    rollups.push(rollup)
  }

  if (rollups.length === 0) fail('no program year could be rolled up')

  const { written, rows, needsPrior, removed, needsFull, held } =
    foldTimelines(rollups)
  const index = buildEducationRollupIndex(rollups, omitted, rows)
  const checkedIndex = EducationRollupIndexSchema.safeParse(index)
  if (!checkedIndex.success) {
    fail(
      `the index violates its contract: ${summarizeZodIssues(checkedIndex.error.issues)}`
    )
  }

  fs.mkdirSync(outDir, { recursive: true })
  let rawBytes = 0
  let gzipBytes = 0
  let maxGzipBytes = 0
  const write = (name: string, value: unknown): void => {
    const body = Buffer.from(JSON.stringify(value), 'utf-8')
    fs.writeFileSync(path.join(outDir, name), body)
    const gz = gzipSync(body).length
    rawBytes += body.length
    gzipBytes += gz
    maxGzipBytes = Math.max(maxGzipBytes, gz)
  }
  for (const r of rollups) write(`${r.programYear}.json`, r)
  for (const w of written) {
    fs.mkdirSync(path.join(outDir, 'timeline', w.programYear), {
      recursive: true,
    })
    for (const [name, file] of w.files) {
      write(`timeline/${w.programYear}/${name}`, file)
    }
  }
  write('index.json', index)
  // Not an upload: the entity files still without a ghost, for the caller to
  // fetch from the prior year's prefix (those that exist there) and rebuild.
  fs.writeFileSync(
    path.join(outDir, 'needs-prior.txt'),
    needsPrior.map(n => `${n}\n`).join('')
  )
  // Not an upload: the earlier program years whose late close (#3321) needs
  // their whole prefix read, for the caller to fetch and rebuild.
  fs.writeFileSync(
    path.join(outDir, 'needs-full.txt'),
    needsFull.map(py => `${py}\n`).join('')
  )
  // Not an upload: `<PY>/<file>` per stored entity file the fold left with no
  // point (#3320), for the caller to remove from staging.
  fs.writeFileSync(
    path.join(outDir, 'timeline-removed.txt'),
    removed.flatMap(r => r.files.map(n => `${r.programYear}/${n}\n`)).join('')
  )
  // Not an upload: `<PY>/<file>` per removal the ceiling held back (#3433),
  // so the caller's no-region-history refusal (#3350) still sees them.
  fs.writeFileSync(
    path.join(outDir, 'timeline-held.txt'),
    held.map(n => `${n}\n`).join('')
  )

  for (const r of rollups) {
    log(
      `education rollup ${r.programYear} (${r.source}${r.sourceDate ? ` @ ${r.sourceDate}` : ''}): ` +
        `${r.world.totals.awards} awards, ${r.world.districtsAvailable.length} districts available, ` +
        `${r.world.districtsNotAvailable.length} not available, ` +
        `${r.regions ? Object.keys(r.regions).length : 0} regions`
    )
  }
  process.stdout.write(
    `${JSON.stringify({
      programYears: rollups.length,
      omitted: omitted.length,
      timelinesWritten: written.reduce((n, w) => n + w.files.size, 0),
      timelinesRemoved: removed.reduce((n, r) => n + r.files.length, 0),
      first: rollups[0]?.programYear,
      last: rollups.at(-1)?.programYear,
      asOf: index.asOf,
      rawBytes,
      gzipBytes,
      maxGzipBytes,
    })}\n`
  )
}

const command = process.argv[2]
if (command === 'plan') plan()
else if (command === 'build') build()
else fail(`unknown command '${command ?? ''}' (want plan | build)`)
