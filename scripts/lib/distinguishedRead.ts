/**
 * The read side of the Distinguished correction: stored JSON, the recount from
 * raw CSVs and the figures the rankings give. Nothing here can write, so the
 * control check builds on this module alone
 * (distinguishedCorrection.test.ts, "has no way to the write code").
 */

import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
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
import type {
  AllDistrictsRankingsData,
  DistrictRanking,
} from '@taverns-red/shared-contracts'
import { TransformService } from '../../packages/collector-cli/src/services/TransformService.js'
import { calculateProgramYear } from '../../packages/collector-cli/src/utils/CachePaths.js'
import { buildRankHistory } from '../manifests/rankHistory.js'
import { STAGING_BUCKET, decodeStored, pool } from './locationRewrite.js'
import {
  detectJsonFormat,
  gzipLevel,
  type JsonFormat,
  type StoredObjectMeta,
} from './stripClubContact.js'

export const CONCURRENCY = 16
/** The undistricted bucket: a ranked row, but not a district. */
const UNDISTRICTED = 'U'

export interface ReadIo {
  readonly bucket: string
  list(prefix: string): Promise<StoredObjectMeta[]>
  read(name: string, generation: string): Promise<Buffer>
}

export type Rankings = AllDistrictsRankingsData

/** A date that cannot be handled safely; the message is the reason. */
export class Refusal extends Error {}

export function assertStaging(io: ReadIo): void {
  if (io.bucket !== STAGING_BUCKET) {
    throw new Error(`only the staging bucket ${STAGING_BUCKET} can be used`)
  }
}

export interface Doc<T> {
  meta: StoredObjectMeta
  value: T
  format: JsonFormat
  layers: number
  level: number
}

export async function find(
  io: ReadIo,
  name: string
): Promise<StoredObjectMeta | null> {
  return (await io.list(name)).find(o => o.name === name) ?? null
}

export async function load<T>(
  io: ReadIo,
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

export async function loadRankings(
  io: ReadIo,
  date: string
): Promise<Doc<Rankings>> {
  const meta = await find(io, `snapshots/${date}/all-districts-rankings.json`)
  if (meta === null) throw new Refusal('no published rankings')
  const doc = await load<Rankings>(io, meta)
  const rows = doc.value.rankings
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Refusal('the rankings list no district')
  }
  return doc
}

export const total = (rows: readonly DistrictRanking[]): number =>
  rows.reduce((sum, r) => sum + r.distinguishedClubs, 0)

// ── The recount ──────────────────────────────────────────────────────────

/** The raw CSVs of one collection date, copied where the transform reads. */
async function materializeRaw(
  io: ReadIo,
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
async function recordedGaps(io: ReadIo, date: string): Promise<Set<string>> {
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

export interface Recount {
  /** Confirmed clubs per ranked district, in all-districts.csv order. */
  counts: Map<string, number>
  /** all-districts.csv's own Distinguished percentage, the value when 0. */
  csvPercent: Map<string, number>
  notCounted: string[]
}

export async function recount(
  io: ReadIo,
  date: string,
  published: Rankings
): Promise<Recount> {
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
    const csvPercent = new Map(
      metrics.map(m => [m.districtId, m.distinguishedPercent])
    )
    return { counts, csvPercent, notCounted }
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true })
  }
}

// ── What the rankings give ───────────────────────────────────────────────

const RANK_FIELDS = [
  'clubsRank',
  'paymentsRank',
  'distinguishedRank',
  'aggregateScore',
  'overallRank',
] as const

/** The rows ranked as the transform ranks them, from all-districts order. */
function ranked(input: DistrictRanking[]): DistrictRanking[] {
  const inputs = new Map(input.map(r => [r.districtId, r]))
  return rankDistricts(input).map(order => {
    const row = { ...inputs.get(order.districtId)! }
    for (const field of RANK_FIELDS) row[field] = order[field]
    return row
  })
}

function inCsvOrder(published: Rankings, r: Recount): DistrictRanking[] {
  const byId = new Map(published.rankings.map(row => [row.districtId, row]))
  return [...r.counts.keys()].map(id => byId.get(id)!)
}

/**
 * Published rows with no count must give the published ranks and row order:
 * then whatever differs after counting comes from the counts.
 */
export function assertReproducible(published: Rankings, r: Recount): void {
  if (
    !isDeepStrictEqual(ranked(inCsvOrder(published, r)), published.rankings)
  ) {
    throw new Refusal(
      'the current code does not reproduce the published ranks from the published figures'
    )
  }
}

/** The rankings with the recounted clubs, whatever count they publish now. */
export function withCounts(published: Rankings, r: Recount): Rankings {
  const rows = inCsvOrder(published, r).map(row => {
    const confirmed = r.counts.get(row.districtId)!
    return {
      ...row,
      distinguishedClubs: confirmed,
      distinguishedPercent:
        confirmed > 0
          ? calculateDistinguishedPercent(confirmed, row.paidClubBase)
          : r.csvPercent.get(row.districtId)!,
    }
  })
  return { ...published, rankings: ranked(rows) }
}

export const targetsBlock = (districtId: string, rankings: Rankings) =>
  new MetricRankingsCalculator().calculateMetricRankings(
    districtId,
    'distinguished',
    rankings
  )

export interface AwardsFile {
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

/** The parts of competitive-awards.json that follow the rankings. */
export function awardsFrom(
  published: AwardsFile,
  date: string,
  rankings: Rankings
) {
  const programYear = calculateProgramYear(date)
  const status = new DistinguishedDistrictCalculator().calculateAll(
    rankings.rankings,
    programYear
  )
  const officer = new OfficerAwardsCalculator().calculate(
    rankings.rankings,
    programYear
  )
  const leadership = new LeadershipExcellenceCalculator()
  return {
    distinguishedDistrict: status,
    qualifies: (districtId: string) => ({
      qualifies: officer.educationTraining.find(
        r => r.districtId === districtId
      )?.qualifies,
    }),
    // No handled date is a June close, so the year is never final and the
    // published streak holds the earlier years only.
    onTrack: (
      row: NonNullable<
        AwardsFile['leadershipExcellenceAward']
      >['allDistricts'][number]
    ) => ({
      onTrack: leadership.calculate([
        {
          districtId: row.districtId,
          districtName: row.districtId,
          region: '',
          yearEndTiers: row.streakDetails,
          currentYear: {
            programYear,
            tier: status[row.districtId]?.currentTier ?? 'NotDistinguished',
            final: false,
          },
        },
      ]).allDistricts[0]!.onTrack,
    }),
    published,
  }
}

/** These two blocks come from the rankings rows alone, so no district file. */
export function totalsBlocks(date: string, rankings: Rankings) {
  const { distinguishedClubs, distinguishedDistricts } = buildGlobalTotals({
    snapshotDate: date,
    districts: [],
    rankings: rankings.rankings,
  })
  return { distinguishedClubs, distinguishedDistricts }
}

export interface HistoryFile {
  history: Array<Record<string, unknown> & { date: string }>
}

/** This date's history point of every district, as the manifest builds it. */
export function historyPoints(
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
