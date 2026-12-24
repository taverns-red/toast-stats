/**
 * The control check of the Distinguished correction: for dates already known
 * to be right, take the count out in memory, recount from the raw CSVs, and
 * report every field that differs from what is published. It is given only
 * list and read (distinguishedCorrection.test.ts, "control mode").
 */

import {
  asPublishedShape,
  countChanges,
  listFields,
  type FieldCounts,
} from './distinguishedFields.js'
import {
  CONCURRENCY,
  Refusal,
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
  type HistoryFile,
  type ReadIo,
  type Rankings,
} from './distinguishedRead.js'
import { failure, pool } from './locationRewrite.js'

/** Dates built with the count already right, and their worldwide totals. */
export const CONTROL_DATES: Readonly<Record<string, number>> = {
  '2025-12-31': 92,
  '2026-02-28': 277,
  '2026-03-31': 2012,
  '2026-11-30': 140,
}

export interface ControlDate {
  date: string
  expected: number
  recomputed?: number
  differences: FieldCounts
  /** Files compared per family. */
  compared: Record<string, number>
  /** Ranked districts a family misses, and fields only some rows hold. */
  incomplete: string[]
  /** Computed fields no published row holds: listed, not a failure. */
  lacked: string[]
  ok: boolean
  reason?: string
}

export interface ControlResult {
  dates: ControlDate[]
  failed: boolean
  markdown: string
}

type FieldTally = Map<string, { held: number; lacked: number }>

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Per computed field, how many published rows hold it. */
function tallyFields(
  published: unknown,
  computed: unknown,
  at: string,
  tally: FieldTally
): void {
  if (!isRecord(published) || !isRecord(computed)) return
  for (const [key, value] of Object.entries(computed)) {
    const name = `${at}.${key}`
    const count = tally.get(name) ?? { held: 0, lacked: 0 }
    tally.set(name, count)
    if (key in published) count.held++
    else count.lacked++
    tallyFields(published[key], value, name, tally)
  }
}

/** A row's flag, or nothing when the row has none, for the tally to judge. */
const flag = <K extends string>(row: Partial<Record<K, unknown>>, key: K) =>
  key in row ? { [key]: row[key] } : {}

async function compare(
  io: ReadIo,
  date: string,
  published: Rankings,
  next: Rankings,
  report: ControlDate
): Promise<void> {
  const seen = (family: string) => {
    report.compared[family] = (report.compared[family] ?? 0) + 1
  }
  const tally: FieldTally = new Map()
  const differ = (before: unknown, after: unknown, at: string) => {
    const computed = JSON.parse(JSON.stringify(after ?? null)) as unknown
    tallyFields(before, computed, at, tally)
    countChanges(
      before,
      asPublishedShape(computed, before),
      at,
      report.differences
    )
  }
  const ranked = published.rankings.map(r => r.districtId)
  const cover = (family: string, held: readonly string[]) => {
    const has = new Set(held)
    const missing = ranked.filter(id => !has.has(id))
    if (missing.length === 0) return
    report.incomplete.push(
      `${family}: ${missing.length} of ${ranked.length} ranked districts missing (${missing.slice(0, 5).join(', ')})`
    )
  }

  seen('rankings')
  countChanges(published, next, '', report.differences)

  const prefix = `snapshots/${date}/analytics/`
  const listed = new Map((await io.list(prefix)).map(o => [o.name, o]))
  const targetsName = (id: string) =>
    `${prefix}district_${id}_performance-targets.json`
  cover(
    'performanceTargets',
    ranked.filter(id => listed.has(targetsName(id)))
  )
  await pool(published.rankings, CONCURRENCY, async ({ districtId }) => {
    const meta = listed.get(targetsName(districtId))
    if (!meta) return
    const doc = await load<{ data: { distinguishedClubsRankings?: unknown } }>(
      io,
      meta
    )
    seen('performanceTargets')
    differ(
      doc.value.data.distinguishedClubsRankings,
      targetsBlock(districtId, next),
      'performance-targets.data.distinguishedClubsRankings'
    )
  })

  const awardsMeta = await find(io, `snapshots/${date}/competitive-awards.json`)
  if (awardsMeta) {
    const { value } = await load<AwardsFile>(io, awardsMeta)
    const computed = awardsFrom(value, date, next)
    seen('competitiveAwards')
    const status = value.distinguishedDistrict ?? {}
    cover('distinguishedDistrict', Object.keys(status))
    for (const [id, entry] of Object.entries(status)) {
      differ(
        entry,
        computed.distinguishedDistrict[id],
        'distinguishedDistrict.*'
      )
    }
    const training = value.officerAwards?.educationTraining ?? []
    cover(
      'officerAwards.educationTraining',
      training.map(r => r.districtId)
    )
    for (const row of training) {
      differ(
        flag(row, 'qualifies'),
        computed.qualifies(row.districtId),
        'officerAwards.educationTraining[]'
      )
    }
    const leadership = value.leadershipExcellenceAward?.allDistricts ?? []
    cover(
      'leadershipExcellenceAward.allDistricts',
      leadership.map(r => r.districtId)
    )
    for (const row of leadership) {
      differ(
        flag(row, 'onTrack'),
        computed.onTrack(row),
        'leadershipExcellenceAward.allDistricts[]'
      )
    }
  }

  const totalsMeta = await find(io, `snapshots/${date}/global-totals.json`)
  if (totalsMeta) {
    const { value } = await load<Record<string, unknown>>(io, totalsMeta)
    seen('globalTotals')
    differ(
      {
        distinguishedClubs: value['distinguishedClubs'],
        distinguishedDistricts: value['distinguishedDistricts'],
      },
      totalsBlocks(date, next),
      'global-totals'
    )
  }

  await pool(
    [...historyPoints(date, next)],
    CONCURRENCY,
    async ([id, computed]) => {
      const meta = await find(io, `v1/rank-history/${id}.json`)
      const doc = meta ? await load<HistoryFile>(io, meta) : null
      const point = doc?.value.history.find(p => p.date === date)
      if (!point) {
        throw new Refusal(`district ${id}: no rank history entry for ${date}`)
      }
      seen('rankHistory')
      // A tie flag on either side counts; an absent one means not tied.
      differ(
        { distinguishedTied: false, ...point },
        { distinguishedTied: false, ...computed },
        'rank-history'
      )
    }
  )

  for (const [name, { held, lacked }] of tally) {
    if (lacked === 0) continue
    if (held === 0) report.lacked.push(name)
    else {
      report.incomplete.push(
        `${name}: missing on ${lacked} of ${held + lacked}`
      )
    }
  }
  report.incomplete.sort()
  report.lacked.sort()
}

const FAMILIES = [
  'rankings',
  'rankHistory',
  'performanceTargets',
  'competitiveAwards',
  'globalTotals',
]

function markdownFor(dates: ControlDate[]): string {
  return (
    [
      '## Confirmed Distinguished control check (#3650)',
      '',
      '| Date | Expected | Recounted | Files compared | Result |',
      '| --- | --- | --- | --- | --- |',
      ...dates.map(d => {
        const compared = FAMILIES.map(f => d.compared[f] ?? 0).join('/')
        const problems = [listFields(d.differences), ...d.incomplete]
        const result = d.ok
          ? 'no difference'
          : (d.reason ??
            (problems.filter(Boolean).join('; ') || 'count differs'))
        return `| ${d.date} | ${d.expected} | ${d.recomputed ?? ''} | ${compared} | ${result} |`
      }),
      '',
      `Files compared are ${FAMILIES.join('/')}.`,
      ...dates
        .filter(d => d.lacked.length > 0)
        .map(
          d =>
            `${d.date}: not in any published row, so not compared: ${d.lacked.join(', ')}.`
        ),
    ].join('\n') + '\n'
  )
}

export async function runControlCheck(
  io: ReadIo,
  opts: {
    controls: Readonly<Record<string, number>>
    log: (line: string) => void
    onProgress?: (partial: ControlResult) => Promise<void>
  }
): Promise<ControlResult> {
  assertStaging(io)
  const dates: ControlDate[] = []
  const result = (): ControlResult => ({
    dates,
    failed: dates.some(d => !d.ok),
    markdown: markdownFor(dates),
  })
  for (const [date, expected] of Object.entries(opts.controls)) {
    const report: ControlDate = {
      date,
      expected,
      differences: {},
      compared: {},
      incomplete: [],
      lacked: [],
      ok: false,
    }
    try {
      const published = (await loadRankings(io, date)).value
      // The recount starts from the CSVs, not from the published counts.
      const next = withCounts(published, await recount(io, date, published))
      report.recomputed = total(next.rankings)
      await compare(io, date, published, next, report)
      const missing = FAMILIES.filter(f => !report.compared[f])
      if (missing.length > 0) {
        report.reason = `nothing to compare for ${missing.join(', ')}`
      }
      report.ok =
        missing.length === 0 &&
        report.incomplete.length === 0 &&
        report.recomputed === expected &&
        Object.keys(report.differences).length === 0
    } catch (err) {
      report.reason =
        err instanceof Refusal ? err.message : failure('read', err)
    }
    dates.push(report)
    opts.log(
      `[correct-distinguished] control ${date}: ${report.ok ? 'ok' : 'FAILED'}`
    )
    await opts.onProgress?.(result())
  }
  return result()
}
