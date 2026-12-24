/**
 * Recount confirmed Distinguished clubs for the listed dates from their raw
 * CSVs, with the pipeline's exported functions. Staging only, five file
 * families, dependent values only, and the rankings last so that a stopped
 * run is finished by running it again (distinguishedCorrection.test.ts).
 */

import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { gzipSync } from 'node:zlib'
import {
  DistinguishedDistrictCalculator,
  LeadershipExcellenceCalculator,
  MetricRankingsCalculator,
  OfficerAwardsCalculator,
  buildGlobalTotals,
  calculateDistinguishedPercent,
  countConfirmedDistinguishedClubs,
  rankDistricts,
} from '@taverns-red/analytics-core'
import {
  validateAllDistrictsRankings,
  type AllDistrictsRankingsData,
  type DistrictRanking,
} from '@taverns-red/shared-contracts'
import { TransformService } from '../../packages/collector-cli/src/services/TransformService.js'
import { calculateProgramYear } from '../../packages/collector-cli/src/utils/CachePaths.js'
import { buildRankHistory } from '../manifests/rankHistory.js'
import { CORRECTION_DATES } from './distinguishedCorrectionDates.js'
import { Drift, patchDependent } from './distinguishedPatch.js'
import {
  STAGING_BUCKET,
  decodeStored,
  failure,
  pool,
} from './locationRewrite.js'
import {
  detectJsonFormat,
  gzipLevel,
  preservedWriteMetadata,
  serialize,
  type JsonFormat,
  type StoredObjectMeta,
  type WriteMetadata,
} from './stripClubContact.js'

export { CORRECTION_DATES }
export const EXCLUDED_DATES: Readonly<Record<string, string>> = {}

export async function guardedWrite(
  _io: CorrectionIo,
  _pending: { name: string; bytes: Buffer; meta: StoredObjectMeta },
  _dates: readonly string[]
): Promise<void> {}

export const CONFIRM_PHRASE = 'correct distinguished in staging'

/** The undistricted bucket: a ranked row, but not a district. */
const UNDISTRICTED = 'U'
const CONCURRENCY = 16

export interface CorrectionIo {
  readonly bucket: string
  list(prefix: string): Promise<StoredObjectMeta[]>
  read(name: string, generation: string): Promise<Buffer>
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
  /** Changed field names with how many values change in each. */
  fields?: Record<string, number>
  reason?: string
  confirmedBefore?: number
  confirmedAfter?: number
  /** Districts whose confirmed count changes. */
  districtsChanged?: number
  /** Left at 0 because the date's metadata records no club data for them. */
  notCounted?: string[]
  files?: FamilyCounts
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

// ── Arguments ────────────────────────────────────────────────────────────

export interface CorrectionArgs {
  outDir: string
  execute: boolean
  dates: readonly string[]
}

const USAGE =
  'usage: correct-distinguished.ts --out-dir <dir> [--from YYYY-MM-DD] ' +
  `[--to YYYY-MM-DD] [--bucket staging] [--execute --confirm "${CONFIRM_PHRASE}"]`

export function parseCorrectionArgs(
  argv: readonly string[]
): { ok: true; args: CorrectionArgs } | { ok: false; usage: string } {
  const refuse = (why: string) =>
    ({ ok: false, usage: `${why}; ${USAGE}` }) as const
  const values = new Map<string, string>()
  let execute = false
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!
    if (flag === '--execute') {
      execute = true
    } else if (
      ['--out-dir', '--from', '--to', '--bucket', '--confirm'].includes(flag)
    ) {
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
  if (execute && values.get('--confirm') !== CONFIRM_PHRASE) {
    return refuse('--execute needs the confirmation phrase')
  }
  const from = values.get('--from') || '0000-00-00'
  const to = values.get('--to') || '9999-99-99'
  for (const bound of [values.get('--from'), values.get('--to')]) {
    if (bound && !/^\d{4}-\d{2}-\d{2}$/.test(bound)) {
      return refuse('--from and --to are YYYY-MM-DD')
    }
  }
  const dates = CORRECTION_DATES.filter(d => d >= from && d <= to)
  if (dates.length === 0) return refuse('no listed date in that range')
  return { ok: true, args: { outDir, execute, dates } }
}

// ── Stored JSON ──────────────────────────────────────────────────────────

/** A date that cannot be corrected safely; the message is the reason. */
class Refusal extends Error {}

interface Doc<T> {
  meta: StoredObjectMeta
  value: T
  format: JsonFormat
  layers: number
  level: number
}

async function find(
  io: CorrectionIo,
  name: string
): Promise<StoredObjectMeta | null> {
  return (await io.list(name)).find(o => o.name === name) ?? null
}

async function load<T>(
  io: CorrectionIo,
  meta: StoredObjectMeta
): Promise<Doc<T>> {
  const stored = await io.read(meta.name, meta.generation)
  const decoded = decodeStored(stored)
  const format = decoded === null ? null : detectJsonFormat(decoded.data)
  if (decoded === null || format === null) {
    throw new Refusal(`${meta.name}: cannot be rewritten byte for byte`)
  }
  return {
    meta,
    value: JSON.parse(decoded.text) as T,
    format,
    layers: decoded.layers,
    level: gzipLevel(stored),
  }
}

interface Pending {
  name: string
  bytes: Buffer
  meta: StoredObjectMeta
}

function encode<T>(doc: Doc<T>, value: T): Pending {
  let bytes = Buffer.from(serialize(value, doc.format), 'utf-8')
  for (let i = 0; i < doc.layers; i++) {
    bytes = gzipSync(bytes, { level: doc.level })
  }
  return { name: doc.meta.name, bytes, meta: doc.meta }
}

// ── One date ─────────────────────────────────────────────────────────────

type Rankings = AllDistrictsRankingsData

interface Plan {
  report: DateReport
  derived: Pending[]
  rankings: Pending | null
  /** Rank-history values this date changes, applied only if it is accepted. */
  histories: Map<string, RankHistoryDoc>
}

interface HistoryFile {
  history: Array<Record<string, unknown> & { date: string }>
}

interface RankHistoryDoc {
  doc: Doc<HistoryFile>
  value: HistoryFile
}

/** The raw CSVs of one collection date, copied where the transform reads. */
async function materializeRaw(
  io: CorrectionIo,
  cacheDir: string,
  collected: string
): Promise<void> {
  const wanted =
    /^raw-csv\/[^/]+\/(all-districts\.csv|district-[A-Za-z0-9]+\/(club|district)-performance\.csv)$/
  const listed = (await io.list(`raw-csv/${collected}/`)).filter(o =>
    wanted.test(o.name)
  )
  await pool(listed, CONCURRENCY, async meta => {
    const decoded = decodeStored(await io.read(meta.name, meta.generation))
    if (decoded === null) {
      throw new Refusal(`raw CSV ${meta.name} cannot be decompressed`)
    }
    const file = path.join(cacheDir, meta.name)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, decoded.data)
  })
}

/** District ids the date's own metadata records as having no usable data. */
async function recordedGaps(
  io: CorrectionIo,
  date: string
): Promise<Set<string>> {
  const meta = await find(io, `snapshots/${date}/metadata.json`)
  if (meta === null) return new Set()
  const decoded = decodeStored(await io.read(meta.name, meta.generation))
  const failed = (
    decoded === null
      ? {}
      : (JSON.parse(decoded.text) as { failedDistricts?: unknown })
  ).failedDistricts
  return new Set(Array.isArray(failed) ? failed.map(String) : [])
}

/** The confirmed count of every ranked district, in the transform's order. */
async function confirmedCounts(
  io: CorrectionIo,
  date: string,
  published: Rankings
): Promise<{ counts: Map<string, number>; notCounted: string[] }> {
  const collected = published.metadata.sourceCsvDate
  if (!/^\d{4}-\d{2}-\d{2}$/.test(collected ?? '')) {
    throw new Refusal('the rankings name no raw CSV date')
  }
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'correct-3650-'))
  try {
    await materializeRaw(io, cacheDir, collected)
    const service = new TransformService({ cacheDir })
    const metrics = await service.readRankingMetrics(collected)
    if (metrics === null) {
      throw new Refusal('raw CSV all-districts.csv is missing')
    }

    const rows = new Map(published.rankings.map(r => [r.districtId, r]))
    if (metrics.length !== rows.size) {
      throw new Refusal(
        'all-districts.csv does not list the districts the rankings do'
      )
    }
    for (const metric of metrics) {
      const row = rows.get(metric.districtId)
      if (
        !row ||
        metric.distinguishedClubs !== 0 ||
        metric.paidClubBase !== row.paidClubBase ||
        metric.clubGrowthPercent !== row.clubGrowthPercent ||
        metric.paymentGrowthPercent !== row.paymentGrowthPercent
      ) {
        throw new Refusal(
          `all-districts.csv does not match the published rankings (district ${metric.districtId})`
        )
      }
    }

    const gaps = await recordedGaps(io, date)
    const programYear = calculateProgramYear(date)
    const counts = new Map<string, number>()
    const notCounted: string[] = []
    for (const { districtId } of metrics) {
      const reports = await service.readDistrictReportRows(
        collected,
        districtId
      )
      if (reports?.clubs && reports.districtRows) {
        counts.set(
          districtId,
          countConfirmedDistinguishedClubs(
            reports.clubs,
            reports.districtRows,
            programYear
          )
        )
      } else if (districtId === UNDISTRICTED && gaps.has(districtId)) {
        counts.set(districtId, 0)
        notCounted.push(districtId)
      } else {
        throw new Refusal(
          `district ${districtId}: raw CSV is missing or unusable`
        )
      }
    }
    return { counts, notCounted }
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true })
  }
}

const RANK_FIELDS = [
  'clubsRank',
  'paymentsRank',
  'distinguishedRank',
  'aggregateScore',
  'overallRank',
] as const

/**
 * The corrected rankings. First the published figures, in the transform's
 * order, must give the published ranks and row order: then whatever differs
 * afterwards comes from the counts.
 */
function rerank(
  published: Rankings,
  counts: Map<string, number>
): Rankings['rankings'] {
  const byId = new Map(published.rankings.map(r => [r.districtId, r]))
  // `counts` iterates in the order of all-districts.csv.
  const inOrder = [...counts.keys()].map(id => byId.get(id)!)
  const apply = (input: DistrictRanking[]): DistrictRanking[] => {
    const inputs = new Map(input.map(r => [r.districtId, r]))
    return rankDistricts(input).map(ranked => {
      const row = { ...inputs.get(ranked.districtId)! }
      for (const field of RANK_FIELDS) row[field] = ranked[field]
      return row
    })
  }
  if (!isDeepStrictEqual(apply(inOrder), published.rankings)) {
    throw new Refusal(
      'the current code does not reproduce the published ranks from the published figures'
    )
  }
  return apply(
    inOrder.map(row => {
      const confirmed = counts.get(row.districtId)!
      return confirmed > 0
        ? {
            ...row,
            distinguishedClubs: confirmed,
            distinguishedPercent: calculateDistinguishedPercent(
              confirmed,
              row.paidClubBase
            ),
          }
        : row
    })
  )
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
  next: Rankings
): Promise<Pending[]> {
  const prefix = `snapshots/${date}/analytics/`
  const listed = new Map((await io.list(prefix)).map(o => [o.name, o]))
  const calculator = new MetricRankingsCalculator()
  const planned = await pool(old.rankings, CONCURRENCY, async row => {
    const id = row.districtId
    const meta = listed.get(`${prefix}district_${id}_performance-targets.json`)
    if (!meta) return null
    const doc = await load<TargetsFile>(io, meta)
    const { data, metadata } = doc.value
    const block = patchDependent(
      data.distinguishedClubsRankings,
      calculator.calculateMetricRankings(id, 'distinguished', old),
      calculator.calculateMetricRankings(id, 'distinguished', next),
      { at: `${meta.name} distinguishedClubsRankings` }
    )
    if (isDeepStrictEqual(block, data.distinguishedClubsRankings)) return null
    const nextData = { ...data, distinguishedClubsRankings: block }
    return encode(doc, {
      ...doc.value,
      metadata:
        metadata.checksum === sha256(data)
          ? { ...metadata, checksum: sha256(nextData) }
          : metadata,
      data: nextData,
    })
  })
  return planned.filter(p => p !== null)
}

interface AwardsFile {
  distinguishedDistrict: Record<string, unknown>
  officerAwards?: {
    educationTraining: Array<{ districtId: string; qualifies: boolean }>
  }
  leadershipExcellenceAward?: {
    allDistricts: Array<{
      districtId: string
      onTrack?: boolean
      streakDetails: Array<{ programYear: string; tier: 'Distinguished' }>
    }>
  }
}

async function planAwards(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings
): Promise<Pending[]> {
  const name = `snapshots/${date}/competitive-awards.json`
  const meta = await find(io, name)
  if (meta === null) return []
  const doc = await load<AwardsFile>(io, meta)
  const published = doc.value
  const programYear = calculateProgramYear(date)
  const district = new DistinguishedDistrictCalculator()
  const oldStatus = district.calculateAll(old.rankings, programYear)
  const newStatus = district.calculateAll(next.rankings, programYear)
  const officer = new OfficerAwardsCalculator()
  const oldOfficer = officer.calculate(old.rankings, programYear)
  const newOfficer = officer.calculate(next.rankings, programYear)
  const qualifies = (
    standings: typeof oldOfficer,
    id: string
  ): { qualifies: boolean | undefined } => ({
    qualifies: standings.educationTraining.find(r => r.districtId === id)
      ?.qualifies,
  })
  const leadership = new LeadershipExcellenceCalculator()

  const value: AwardsFile = {
    ...published,
    distinguishedDistrict: patchDependent(
      published.distinguishedDistrict,
      oldStatus,
      newStatus,
      { at: `${name} distinguishedDistrict` }
    ),
  }
  if (published.officerAwards) {
    value.officerAwards = {
      ...published.officerAwards,
      educationTraining: published.officerAwards.educationTraining.map(row =>
        patchDependent(
          row,
          qualifies(oldOfficer, row.districtId),
          qualifies(newOfficer, row.districtId),
          { at: `${name} officerAwards ${row.districtId}` }
        )
      ),
    }
  }
  if (published.leadershipExcellenceAward) {
    value.leadershipExcellenceAward = {
      ...published.leadershipExcellenceAward,
      allDistricts: published.leadershipExcellenceAward.allDistricts.map(
        row => {
          // No listed date is a June close, so the year is never final and
          // the published streak holds the earlier years only.
          const onTrack = (status: typeof oldStatus) => ({
            onTrack: leadership.calculate([
              {
                districtId: row.districtId,
                districtName: row.districtId,
                region: '',
                yearEndTiers: row.streakDetails,
                currentYear: {
                  programYear,
                  tier:
                    status[row.districtId]?.currentTier ?? 'NotDistinguished',
                  final: false,
                },
              },
            ]).allDistricts[0]!.onTrack,
          })
          return patchDependent(row, onTrack(oldStatus), onTrack(newStatus), {
            at: `${name} leadershipExcellenceAward ${row.districtId}`,
          })
        }
      ),
    }
  }
  return isDeepStrictEqual(value, published) ? [] : [encode(doc, value)]
}

interface TotalsFile {
  distinguishedClubs: unknown
  distinguishedDistricts: unknown
}

async function planTotals(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings
): Promise<Pending[]> {
  const name = `snapshots/${date}/global-totals.json`
  const meta = await find(io, name)
  if (meta === null) return []
  const doc = await load<TotalsFile>(io, meta)
  // These two blocks come from the rankings rows alone, so no district file.
  const dependent = (data: Rankings) => {
    const { distinguishedClubs, distinguishedDistricts } = buildGlobalTotals({
      snapshotDate: date,
      districts: [],
      rankings: data.rankings,
    })
    return { distinguishedClubs, distinguishedDistricts }
  }
  const value = patchDependent(doc.value, dependent(old), dependent(next), {
    at: name,
  })
  return isDeepStrictEqual(value, doc.value) ? [] : [encode(doc, value)]
}

/** This date's history point of every district, as the manifest builds it. */
function historyPoints(
  date: string,
  data: Rankings
): Map<string, Record<string, unknown>> {
  const built = buildRankHistory(
    [{ name: `${date}.json`, read: () => JSON.stringify(data) }],
    message => {
      throw new Refusal(`rank history cannot be built: ${message}`)
    }
  )
  return new Map(
    built.entries.map(e => [
      e.districtId,
      (JSON.parse(e.json) as HistoryFile).history[0]!,
    ])
  )
}

async function planHistories(
  io: CorrectionIo,
  date: string,
  old: Rankings,
  next: Rankings,
  cache: Map<string, RankHistoryDoc>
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
    const history = [...held.value.history]
    history[at] = patched
    out.set(name, { doc: held.doc, value: { ...held.value, history } })
  })
  return out
}

const total = (rows: Rankings['rankings']): number =>
  rows.reduce((sum, r) => sum + r.distinguishedClubs, 0)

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
  const empty = { derived: [], rankings: null, histories: new Map() }
  const meta = await find(io, `snapshots/${date}/all-districts-rankings.json`)
  if (meta === null) throw new Refusal('no published rankings')
  const doc = await load<Rankings>(io, meta)
  const old = doc.value
  if (!Array.isArray(old.rankings) || old.rankings.length === 0) {
    throw new Refusal('the rankings list no district')
  }
  if (old.rankings.some(r => r.distinguishedClubs !== 0)) {
    const confirmed = total(old.rankings)
    return {
      ...empty,
      report: {
        date,
        status: 'already-corrected',
        confirmedBefore: confirmed,
        confirmedAfter: confirmed,
        districtsChanged: 0,
        files: noFiles(),
      },
    }
  }

  const { counts, notCounted } = await confirmedCounts(io, date, old)
  const next: Rankings = { ...old, rankings: rerank(old, counts) }
  if (
    validateAllDistrictsRankings(old).success &&
    !validateAllDistrictsRankings(next).success
  ) {
    throw new Refusal('the corrected rankings fail their contract')
  }

  const targets = await planTargets(io, date, old, next)
  const awards = await planAwards(io, date, old, next)
  const totals = await planTotals(io, date, old, next)
  const histories = await planHistories(io, date, old, next, cache)
  const rankings = isDeepStrictEqual(next, old) ? null : encode(doc, next)
  return {
    derived: [...targets, ...awards, ...totals],
    rankings,
    histories,
    report: {
      date,
      status: 'planned',
      confirmedBefore: 0,
      confirmedAfter: total(next.rankings),
      districtsChanged: [...counts.values()].filter(n => n > 0).length,
      ...(notCounted.length > 0 && { notCounted }),
      files: {
        rankings: rankings ? 1 : 0,
        rankHistory: histories.size,
        performanceTargets: targets.length,
        competitiveAwards: awards.length,
        globalTotals: totals.length,
      },
    },
  }
}

// ── The run ──────────────────────────────────────────────────────────────

function markdownFor(
  dates: DateReport[],
  writeFailures: string[],
  dryRun: boolean
): string {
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
    onProgress?: (partial: CorrectionResult) => Promise<void>
  }
): Promise<CorrectionResult> {
  if (io.bucket !== STAGING_BUCKET) {
    throw new Error(`only the staging bucket ${STAGING_BUCKET} can be used`)
  }
  const unlisted = opts.dates.filter(d => !CORRECTION_DATES.includes(d))
  if (unlisted.length > 0) {
    throw new Error(`not a listed date: ${unlisted.join(', ')}`)
  }

  const histories = new Map<string, RankHistoryDoc>()
  const changedHistories = new Set<string>()
  const plans: Plan[] = []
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
  }

  const writeFailures: string[] = []
  if (!opts.dryRun) {
    const write = async (p: Pending): Promise<boolean> => {
      assertWritable(p.name, opts.dates)
      try {
        await io.write(
          p.name,
          p.bytes,
          preservedWriteMetadata(p.meta),
          p.meta.generation
        )
        return true
      } catch (err) {
        writeFailures.push(`${p.name}: ${failure('write', err)}`)
        return false
      }
    }
    await pool(
      plans.flatMap(p => p.derived),
      CONCURRENCY,
      write
    )
    await pool([...changedHistories], CONCURRENCY, name => {
      const held = histories.get(name)!
      return write(encode(held.doc, held.value))
    })
    const stopped = writeFailures.length > 0
    for (const plan of plans) {
      if (plan.report.status !== 'planned') continue
      const written =
        !stopped && (plan.rankings === null || (await write(plan.rankings)))
      plan.report.status = written ? 'corrected' : 'write-failed'
    }
  }

  const dates = plans.map(p => p.report)
  return {
    dates,
    writeFailures,
    failed: writeFailures.length > 0 || dates.some(d => d.status === 'refused'),
    markdown: markdownFor(dates, writeFailures, opts.dryRun),
  }
}
