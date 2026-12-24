/**
 * Recount confirmed Distinguished clubs for the listed dates from their raw
 * CSVs, with the pipeline's exported functions. Staging only, five file
 * families, dependent values only, and the rankings last so that a stopped
 * run is finished by running it again (distinguishedCorrection.test.ts).
 * The command line only plans: see parseCorrectionArgs.
 */

import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { gzipSync } from 'node:zlib'
import { validateAllDistrictsRankings } from '@taverns-red/shared-contracts'
import {
  digestDate,
  valueDigest,
} from '../../packages/collector-cli/src/services/SnapshotValueDiff.js'
import {
  CORRECTION_DATES,
  EXCLUDED_DATES,
} from './distinguishedCorrectionDates.js'
import {
  countChanges,
  listFields,
  unexpectedFields,
  type FieldCounts,
} from './distinguishedFields.js'
import { Drift, patchDependent } from './distinguishedPatch.js'
import {
  fileDigest,
  statusChanges,
  type StatusChange,
} from './distinguishedReview.js'
import {
  CONCURRENCY,
  Refusal,
  assertReproducible,
  assertStaging,
  awardsFrom,
  find,
  historyPoints,
  load,
  loadRankings,
  recount,
  targetsBlock,
  total,
  totalsBlocks,
  withCounts,
  type AwardsFile,
  type Doc,
  type HistoryFile,
  type Rankings,
  type ReadIo,
} from './distinguishedRead.js'
import { failure, pool } from './locationRewrite.js'
import {
  preservedWriteMetadata,
  serialize,
  type StoredObjectMeta,
  type WriteMetadata,
} from './stripClubContact.js'

export { CORRECTION_DATES, EXCLUDED_DATES }

export interface CorrectionIo extends ReadIo {
  write(
    name: string,
    bytes: Buffer,
    metadata: WriteMetadata,
    ifGenerationMatch: string
  ): Promise<StoredObjectMeta>
}

export interface FamilyCounts {
  rankings: number
  rankHistory: number
  performanceTargets: number
  competitiveAwards: number
  globalTotals: number
}

export interface DateReport {
  date: string
  status:
    | 'planned'
    | 'corrected'
    | 'no-change'
    | 'already-corrected'
    | 'refused'
    | 'write-failed'
  reason?: string
  confirmedBefore?: number
  confirmedAfter?: number
  /** Districts whose confirmed count changes. */
  districtsChanged?: number
  /** Left at 0 because the date's metadata records no club data for them. */
  notCounted?: string[]
  files?: FamilyCounts
  /** Changed field names with how many values change in each. */
  fields?: FieldCounts
  /** Each ranked district's confirmed count, [before, after]. */
  confirmedByDistrict?: Record<string, [number, number]>
  statusChanges?: StatusChange[]
  /** The value gate's digest of the date's rankings. */
  valueDigest?: { before: string; after: string }
  /** sha256 of each dated file's served bytes, by object name. */
  datedFiles?: Record<string, { before: string; after: string }>
  /**
   * sha256 of this date's point [before, after] in each rank history: the
   * whole file also changes when a daily adds a date.
   */
  historyChanges?: Record<string, string>
}

export interface CorrectionResult {
  dates: DateReport[]
  writeFailures: string[]
  failed: boolean
  markdown: string
}

// ── What may be written ──────────────────────────────────────────────────

const DATED = [
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/all-districts-rankings\.json$/,
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/competitive-awards\.json$/,
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/global-totals\.json$/,
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/analytics\/district_[A-Za-z0-9]+_performance-targets\.json$/,
]
const RANK_HISTORY = /^v1\/rank-history\/[A-Za-z0-9]+\.json$/

/** Throws unless `name` is one of the five families on a selected date. */
export function assertWritable(name: string, dates: readonly string[]): void {
  if (RANK_HISTORY.test(name)) return
  for (const family of DATED) {
    const date = family.exec(name)?.[1]
    if (
      date !== undefined &&
      dates.includes(date) &&
      CORRECTION_DATES.includes(date)
    ) {
      return
    }
  }
  throw new Error(`refused to write ${name}: not a file of this correction`)
}

export interface Pending {
  name: string
  /** As stored. */
  bytes: Buffer
  meta: StoredObjectMeta
  /** sha256 of the served (uncompressed) bytes, before and after. */
  before: string
  after: string
}

/** The one place an object is written. */
export async function guardedWrite(
  io: CorrectionIo,
  pending: Pick<Pending, 'name' | 'bytes' | 'meta'>,
  dates: readonly string[]
): Promise<void> {
  assertWritable(pending.name, dates)
  await io.write(
    pending.name,
    pending.bytes,
    preservedWriteMetadata(pending.meta),
    pending.meta.generation
  )
}

// ── Arguments ────────────────────────────────────────────────────────────

export interface CorrectionArgs {
  outDir: string
  control: boolean
  dates: readonly string[]
  /** Excluded dates inside --from/--to, to be named in the log. */
  excluded: readonly string[]
}

const USAGE =
  'usage: correct-distinguished.ts --out-dir <dir> [--from YYYY-MM-DD] ' +
  '[--to YYYY-MM-DD] [--bucket staging] [--control]'

export const WRITES_BLOCKED =
  'writing is blocked here (#3650): only the promotion path writes, from a ' +
  'reviewed report (distinguished-promotion.yml)'

export function parseCorrectionArgs(
  argv: readonly string[]
): { ok: true; args: CorrectionArgs } | { ok: false; usage: string } {
  const refuse = (why: string) =>
    ({ ok: false, usage: `${why}; ${USAGE}` }) as const
  const values = new Map<string, string>()
  let control = false
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!
    if (flag === '--execute' || flag === '--confirm') {
      return refuse(WRITES_BLOCKED)
    }
    if (flag === '--control') {
      control = true
    } else if (['--out-dir', '--from', '--to', '--bucket'].includes(flag)) {
      values.set(flag, argv[++i] ?? '')
    } else {
      return refuse('unknown argument')
    }
  }
  const outDir = values.get('--out-dir')
  if (!outDir) return refuse('--out-dir is required')
  if ((values.get('--bucket') ?? 'staging') !== 'staging') {
    return refuse('only staging can be corrected')
  }
  const from = values.get('--from') || '0000-00-00'
  const to = values.get('--to') || '9999-99-99'
  for (const bound of [values.get('--from'), values.get('--to')]) {
    if (bound && !/^\d{4}-\d{2}-\d{2}$/.test(bound)) {
      return refuse('--from and --to are YYYY-MM-DD')
    }
  }
  const within = (d: string) => d >= from && d <= to
  const dates = CORRECTION_DATES.filter(within)
  const excluded = Object.keys(EXCLUDED_DATES).filter(within)
  if (!control && dates.length === 0) {
    return refuse(
      [
        'no listed date in that range',
        ...excluded.map(d => `${d} is excluded: ${EXCLUDED_DATES[d]}`),
      ].join('; ')
    )
  }
  return { ok: true, args: { outDir, control, dates, excluded } }
}

// ── One date ─────────────────────────────────────────────────────────────

function encode<T>(doc: Doc<T>, value: T): Pending {
  const served = serialize(value, doc.format)
  let bytes = Buffer.from(served, 'utf-8')
  for (let i = 0; i < doc.layers; i++) {
    bytes = gzipSync(bytes, { level: doc.level })
  }
  return {
    name: doc.meta.name,
    bytes,
    meta: doc.meta,
    // load() refuses a file that serialize() cannot reproduce.
    before: fileDigest(serialize(doc.value, doc.format)),
    after: fileDigest(served),
  }
}

interface RankHistoryDoc {
  doc: Doc<HistoryFile>
  value: HistoryFile
  /** digest of [published, patched] point, on the date that changes it. */
  change?: string
}

interface Plan {
  report: DateReport
  derived: Pending[]
  rankings: Pending | null
  /** Rank-history values this date changes, applied only if it is accepted. */
  histories: Map<string, RankHistoryDoc>
}

const sha256 = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

interface TargetsFile {
  metadata: { checksum?: string }
  data: { distinguishedClubsRankings?: unknown }
}

async function planTargets(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings,
  fields: FieldCounts
): Promise<Pending[]> {
  const prefix = `snapshots/${date}/analytics/`
  const listed = new Map((await io.list(prefix)).map(o => [o.name, o]))
  const planned = await pool(old.rankings, CONCURRENCY, async row => {
    const id = row.districtId
    const meta = listed.get(`${prefix}district_${id}_performance-targets.json`)
    if (!meta) return null
    const doc = await load<TargetsFile>(io, meta)
    const { data, metadata } = doc.value
    const block = patchDependent(
      data.distinguishedClubsRankings,
      targetsBlock(id, old),
      targetsBlock(id, next),
      { at: `${meta.name} distinguishedClubsRankings` }
    )
    if (isDeepStrictEqual(block, data.distinguishedClubsRankings)) return null
    const nextData = { ...data, distinguishedClubsRankings: block }
    const value = {
      ...doc.value,
      metadata:
        metadata.checksum === sha256(data)
          ? { ...metadata, checksum: sha256(nextData) }
          : metadata,
      data: nextData,
    }
    countChanges(doc.value, value, 'performance-targets', fields)
    return encode(doc, value)
  })
  return planned.filter(p => p !== null)
}

async function planAwards(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings,
  fields: FieldCounts
): Promise<{ pending: Pending[]; statuses: StatusChange[] }> {
  const name = `snapshots/${date}/competitive-awards.json`
  const meta = await find(io, name)
  if (meta === null) return { pending: [], statuses: [] }
  const doc = await load<AwardsFile>(io, meta)
  const published = doc.value
  const before = awardsFrom(published, date, old)
  const after = awardsFrom(published, date, next)

  const value: AwardsFile = {
    ...published,
    distinguishedDistrict: patchDependent(
      published.distinguishedDistrict,
      before.distinguishedDistrict,
      after.distinguishedDistrict,
      { at: `${name} distinguishedDistrict` }
    ),
  }
  if (published.officerAwards) {
    value.officerAwards = {
      ...published.officerAwards,
      educationTraining: published.officerAwards.educationTraining.map(row =>
        patchDependent(
          row,
          before.qualifies(row.districtId),
          after.qualifies(row.districtId),
          { at: `${name} officerAwards ${row.districtId}` }
        )
      ),
    }
  }
  if (published.leadershipExcellenceAward) {
    value.leadershipExcellenceAward = {
      ...published.leadershipExcellenceAward,
      allDistricts: published.leadershipExcellenceAward.allDistricts.map(row =>
        patchDependent(row, before.onTrack(row), after.onTrack(row), {
          at: `${name} leadershipExcellenceAward ${row.districtId}`,
        })
      ),
    }
  }
  const statuses = statusChanges(published, value)
  if (isDeepStrictEqual(value, published)) return { pending: [], statuses }
  countChanges(published, value, '', fields)
  return { pending: [encode(doc, value)], statuses }
}

async function planTotals(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings,
  fields: FieldCounts
): Promise<Pending[]> {
  const name = `snapshots/${date}/global-totals.json`
  const meta = await find(io, name)
  if (meta === null) return []
  const doc = await load<Record<string, unknown>>(io, meta)
  const value = patchDependent(
    doc.value,
    totalsBlocks(date, old),
    totalsBlocks(date, next),
    { at: name }
  )
  if (isDeepStrictEqual(value, doc.value)) return []
  countChanges(doc.value, value, 'global-totals', fields)
  return [encode(doc, value)]
}

async function planHistories(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings,
  cache: Map<string, RankHistoryDoc>,
  fields: FieldCounts
): Promise<Map<string, RankHistoryDoc>> {
  const before = historyPoints(date, old)
  const after = historyPoints(date, next)
  const changed = [...before.keys()].filter(
    id => !isDeepStrictEqual(before.get(id), after.get(id))
  )
  const out = new Map<string, RankHistoryDoc>()
  await pool(changed, CONCURRENCY, async id => {
    const name = `v1/rank-history/${id}.json`
    let held = cache.get(name)
    if (!held) {
      const meta = await find(io, name)
      if (meta === null) {
        throw new Refusal(`district ${id} has no rank history file`)
      }
      const doc = await load<HistoryFile>(io, meta)
      held = { doc, value: doc.value }
      cache.set(name, held)
    }
    const at = held.value.history.findIndex(p => p.date === date)
    if (at < 0) {
      throw new Refusal(`district ${id}: rank history has no entry for ${date}`)
    }
    const point = held.value.history[at]!
    const patched = patchDependent(point, before.get(id), after.get(id), {
      at: `${name} ${date}`,
      // A flag present only when true: untied once counted.
      removable: ['distinguishedTied'],
    })
    if (isDeepStrictEqual(patched, point)) return
    countChanges(point, patched, 'rank-history', fields)
    const history = [...held.value.history]
    history[at] = patched
    out.set(name, {
      doc: held.doc,
      value: { ...held.value, history },
      change: sha256([point, patched]),
    })
  })
  return out
}

const noFiles = (): FamilyCounts => ({
  rankings: 0,
  rankHistory: 0,
  performanceTargets: 0,
  competitiveAwards: 0,
  globalTotals: 0,
})

async function planDate(
  io: CorrectionIo,
  date: string,
  cache: Map<string, RankHistoryDoc>
): Promise<Plan> {
  const doc = await loadRankings(io, date)
  const old = doc.value
  if (old.rankings.some(r => r.distinguishedClubs !== 0)) {
    const confirmed = total(old.rankings)
    return {
      derived: [],
      rankings: null,
      histories: new Map(),
      report: {
        date,
        status: 'already-corrected',
        confirmedBefore: confirmed,
        confirmedAfter: confirmed,
        districtsChanged: 0,
        files: noFiles(),
        fields: {},
      },
    }
  }

  const counted = await recount(io, date, old)
  assertReproducible(old, counted)
  const next = withCounts(old, counted)
  if (
    validateAllDistrictsRankings(old).success &&
    !validateAllDistrictsRankings(next).success
  ) {
    throw new Refusal('the corrected rankings fail their contract')
  }

  const fields: FieldCounts = {}
  countChanges(old, next, '', fields)
  const targets = await planTargets(io, date, old, next, fields)
  const awards = await planAwards(io, date, old, next, fields)
  const totals = await planTotals(io, date, old, next, fields)
  const histories = await planHistories(io, date, old, next, cache, fields)
  const unexpected = unexpectedFields(fields)
  if (unexpected.length > 0) {
    throw new Refusal(
      `unexpected fields would change: ${unexpected.join(', ')}`
    )
  }
  const rankings = isDeepStrictEqual(next, old) ? null : encode(doc, next)
  const derived = [...targets, ...awards.pending, ...totals]
  const changedFiles = rankings ? [...derived, rankings] : derived
  return {
    derived,
    rankings,
    histories,
    report: {
      date,
      status:
        rankings === null && derived.length === 0 && histories.size === 0
          ? 'no-change'
          : 'planned',
      confirmedBefore: 0,
      confirmedAfter: total(next.rankings),
      districtsChanged: [...counted.counts.values()].filter(n => n > 0).length,
      ...(counted.notCounted.length > 0 && { notCounted: counted.notCounted }),
      files: {
        rankings: rankings ? 1 : 0,
        rankHistory: histories.size,
        performanceTargets: targets.length,
        competitiveAwards: awards.pending.length,
        globalTotals: totals.length,
      },
      fields,
      confirmedByDistrict: Object.fromEntries(
        old.rankings.map(r => [
          r.districtId,
          [r.distinguishedClubs, counted.counts.get(r.districtId)!],
        ])
      ),
      statusChanges: awards.statuses,
      valueDigest: {
        before: valueDigest(digestDate(date, old)),
        after: valueDigest(digestDate(date, next)),
      },
      datedFiles: Object.fromEntries(
        changedFiles.map(p => [p.name, { before: p.before, after: p.after }])
      ),
      historyChanges: Object.fromEntries(
        [...histories].map(([name, h]) => [name, h.change!])
      ),
    },
  }
}

// ── The run ──────────────────────────────────────────────────────────────

function markdownFor(
  dates: DateReport[],
  writeFailures: string[],
  dryRun: boolean
): string {
  const changed = dates.filter(
    d => d.fields && Object.keys(d.fields).length > 0
  )
  const lines = [
    `## Confirmed Distinguished correction (#3650)${dryRun ? ', dry run' : ''}`,
    '',
    '| Date | Status | Confirmed before | after | Districts | Rankings | Histories | Targets | Awards | Totals | Note |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...dates.map(d => {
      const f = d.files
      const note =
        d.reason ??
        (d.notCounted ? `not counted: ${d.notCounted.join(', ')}` : '')
      return `| ${[
        d.date,
        d.status,
        d.confirmedBefore ?? '',
        d.confirmedAfter ?? '',
        d.districtsChanged ?? '',
        f?.rankings ?? '',
        f?.rankHistory ?? '',
        f?.performanceTargets ?? '',
        f?.competitiveAwards ?? '',
        f?.globalTotals ?? '',
        note,
      ].join(' | ')} |`
    }),
    '',
    '### Changed fields',
    '',
    ...changed.map(d => `- ${d.date}: ${listFields(d.fields!)}`),
    '',
    // A date with any other difference is refused, with the names in its note.
    dates.some(d => d.reason?.startsWith('unexpected fields'))
      ? 'Some dates would change unexpected fields; see their notes.'
      : 'Nothing outside the expected fields differs.',
    '',
    '### Status changes',
    '',
    ...dates.flatMap(d =>
      (d.statusChanges ?? []).map(
        c =>
          `- ${d.date} district ${c.districtId} ${c.field}: ${c.from} -> ${c.to}`
      )
    ),
  ]
  if (writeFailures.length > 0) {
    lines.push('', 'Writes that failed:', ...writeFailures.map(w => `- ${w}`))
  }
  return lines.join('\n') + '\n'
}

export async function runDistinguishedCorrection(
  io: CorrectionIo,
  opts: {
    dates: readonly string[]
    dryRun: boolean
    log: (line: string) => void
    /** Called after each date, so a stopped run still leaves a report. */
    onProgress?: (partial: CorrectionResult) => Promise<void>
    /**
     * Called once, with everything about to be written and before any of it
     * is. A throw writes nothing.
     */
    approve?: (planned: {
      result: CorrectionResult
      files: Pending[]
    }) => Promise<void>
  }
): Promise<CorrectionResult> {
  assertStaging(io)
  for (const date of opts.dates) {
    if (date in EXCLUDED_DATES) {
      throw new Error(`${date} is excluded: ${EXCLUDED_DATES[date]}`)
    }
    if (!CORRECTION_DATES.includes(date)) {
      throw new Error(`not a listed date: ${date}`)
    }
  }

  const histories = new Map<string, RankHistoryDoc>()
  const changedHistories = new Set<string>()
  const plans: Plan[] = []
  const writeFailures: string[] = []
  const result = (): CorrectionResult => {
    const dates = plans.map(p => p.report)
    return {
      dates,
      writeFailures,
      failed:
        writeFailures.length > 0 || dates.some(d => d.status === 'refused'),
      markdown: markdownFor(dates, writeFailures, opts.dryRun),
    }
  }

  for (const date of opts.dates) {
    let plan: Plan
    try {
      plan = await planDate(io, date, histories)
    } catch (err) {
      const reason =
        err instanceof Refusal || err instanceof Drift
          ? err.message
          : failure('read', err)
      plan = {
        report: { date, status: 'refused', reason },
        derived: [],
        rankings: null,
        histories: new Map(),
      }
    }
    for (const [name, held] of plan.histories) {
      histories.set(name, held)
      changedHistories.add(name)
    }
    plans.push(plan)
    opts.log(
      `[correct-distinguished] ${date}: ${plan.report.status}` +
        (plan.report.reason ? `, ${plan.report.reason}` : '')
    )
    await opts.onProgress?.(result())
  }

  if (!opts.dryRun) {
    const derived = plans.flatMap(p => p.derived)
    const historyFiles = [...changedHistories].map(name => {
      const held = histories.get(name)!
      return encode(held.doc, held.value)
    })
    await opts.approve?.({
      result: result(),
      files: [
        ...derived,
        ...historyFiles,
        ...plans.flatMap(p => (p.rankings ? [p.rankings] : [])),
      ],
    })
    const write = async (p: Pending): Promise<boolean> => {
      try {
        await guardedWrite(io, p, opts.dates)
        return true
      } catch (err) {
        writeFailures.push(`${p.name}: ${failure('write', err)}`)
        return false
      }
    }
    await pool(derived, CONCURRENCY, write)
    await pool(historyFiles, CONCURRENCY, write)
    const stopped = writeFailures.length > 0
    for (const plan of plans) {
      if (plan.report.status !== 'planned') continue
      const written =
        !stopped && (plan.rankings === null || (await write(plan.rankings)))
      plan.report.status = written ? 'corrected' : 'write-failed'
    }
  }

  return result()
}
