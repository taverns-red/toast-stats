/**
 * The #3650 correction: dates published with 0 confirmed Distinguished clubs
 * in every district (#2221). The reference is the real pipeline run on the
 * same raw CSVs.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@taverns-red/analytics-core'
import { TransformService } from '../../../packages/collector-cli/src/services/TransformService.js'
import {
  CORRECTION_DATES,
  EXCLUDED_DATES,
  assertWritable,
  guardedWrite,
  parseCorrectionArgs,
  runDistinguishedCorrection,
} from '../distinguishedCorrection.js'
import { CONTROL_DATES, runControlCheck } from '../distinguishedControl.js'
import {
  CSP_WORLD,
  FakeBucket,
  OLD_WORLD,
  OTHER_POINT,
  publishedBucket,
  rawFiles,
  runPipeline,
  type WorldSpec,
} from './distinguishedCorrectionWorld.js'

// The program year reaches only the level a club is confirmed at, never
// whether it is, so only the argument shows that the date's own year is used.
vi.mock('@taverns-red/analytics-core', async original => {
  const actual = await original<typeof core>()
  return {
    ...actual,
    countConfirmedDistinguishedClubs: vi.fn(
      actual.countConfirmedDistinguishedClubs
    ),
    rankDistricts: vi.fn(actual.rankDistricts),
  }
})

type Json = Record<string, unknown>

interface Ranking {
  districtId: string
  distinguishedClubs: number
  distinguishedPercent: number
  overallRank: number
  aggregateScore: number
}

const TIMESTAMPS = new Set([
  'calculatedAt',
  'csvFetchedAt',
  'generatedAt',
  'computedAt',
  'collectedAt',
  'checksum',
  'sourceSnapshotChecksum',
])

/** Without timestamps, and with per-district lists keyed by district. */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(comparable)
    const id = (x: unknown) => (x as { districtId?: string })?.districtId
    return items.every(x => typeof id(x) === 'string')
      ? [...items].sort((a, b) => id(a)!.localeCompare(id(b)!))
      : items
  }
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !TIMESTAMPS.has(k))
        .map(([k, v]) => [k, comparable(v)])
    )
  }
  return value
}

interface Built {
  spec: WorldSpec
  published: Record<string, string>
  expected: Record<string, string>
}

async function build(spec: WorldSpec): Promise<Built> {
  return {
    spec,
    published: await runPipeline(spec, false),
    expected: await runPipeline(spec, true),
  }
}

let old: Built
let csp: Built

beforeAll(async () => {
  old = await build(OLD_WORLD)
  csp = await build(CSP_WORLD)
}, 60000)

const rankingsName = (date: string) =>
  `snapshots/${date}/all-districts-rankings.json`

const run = (bucket: FakeBucket, date: string, dryRun = false) =>
  runDistinguishedCorrection(bucket, { dates: [date], dryRun, log: () => {} })

const bucketOf = (b: Built) => publishedBucket(b.spec, b.published)

const rows = (bucket: FakeBucket, date: string) =>
  bucket.json<{ rankings: Ranking[] }>(rankingsName(date)).rankings

describe('the listed dates (#3650)', () => {
  it('are the 81 reviewed dates, and none of the controls', () => {
    expect(CORRECTION_DATES).toHaveLength(81)
    expect(new Set(CORRECTION_DATES).size).toBe(81)
    for (const date of [
      '2017-07-31',
      '2020-02-29',
      '2025-03-31',
      '2026-07-30',
      '2026-09-04',
      '2026-09-11',
    ]) {
      expect(CORRECTION_DATES).toContain(date)
    }
    for (const control of [
      '2025-04-30',
      '2025-12-31',
      '2026-02-28',
      '2026-03-31',
      '2026-11-30',
    ]) {
      expect(CORRECTION_DATES).not.toContain(control)
    }
    const monthEnds = CORRECTION_DATES.filter(d => d <= '2025-03-31')
    expect(monthEnds).toHaveLength(72)
    expect(
      monthEnds.filter(d => ['04', '05', '06'].includes(d.slice(5, 7)))
    ).toEqual([])
  })

  it('leave the three early-2017 dates out, in a list of their own', () => {
    expect(Object.keys(EXCLUDED_DATES)).toEqual([
      '2017-01-31',
      '2017-02-28',
      '2017-03-31',
    ])
    for (const [date, reason] of Object.entries(EXCLUDED_DATES)) {
      expect(CORRECTION_DATES).not.toContain(date)
      expect(reason).toMatch(/District 102/)
    }
  })

  it('refuses an excluded date by name, with the reason', async () => {
    await expect(run(bucketOf(old), '2017-02-28')).rejects.toThrow(
      /2017-02-28.*District 102/
    )
    const parsed = parseCorrectionArgs([
      '--out-dir',
      '/x',
      '--from',
      '2017-01-31',
      '--to',
      '2017-03-31',
    ])
    expect(!parsed.ok && parsed.usage).toMatch(/2017-01-31.*District 102/)
  })
})

describe.each([
  ['before 2025-26, no Club Success Plan column', () => old],
  ['2025-26 rules on, with the Club Success Plan column', () => csp],
])('corrected files match the pipeline: %s (#3650)', (_label, get) => {
  let built: Built
  let bucket: FakeBucket

  beforeAll(async () => {
    built = get()
    bucket = bucketOf(built)
    const result = await run(bucket, built.spec.date)
    expect(result.failed).toBe(false)
  })

  it('starts from a fixture that really is wrong', () => {
    const before = bucketOf(built)
    expect(
      rows(before, built.spec.date).every(r => r.distinguishedClubs === 0)
    ).toBe(true)
    expect(built.expected[rankingsName(built.spec.date)]).not.toEqual(
      built.published[rankingsName(built.spec.date)]
    )
  })

  it('gives rankings equal to a pipeline run, in the same row order', () => {
    const name = rankingsName(built.spec.date)
    const got = bucket.json<{ rankings: Ranking[] }>(name)
    const want = JSON.parse(built.expected[name]!) as { rankings: Ranking[] }
    expect(got.rankings).toEqual(want.rankings)
  })

  it.each([
    'competitive-awards.json',
    'global-totals.json',
    'analytics/district_91_performance-targets.json',
    'analytics/district_92_performance-targets.json',
    'analytics/district_93_performance-targets.json',
    'analytics/district_U_performance-targets.json',
  ])('gives %s equal to a pipeline run', file => {
    const name = `snapshots/${built.spec.date}/${file}`
    expect(comparable(bucket.json(name))).toEqual(
      comparable(JSON.parse(built.expected[name]!))
    )
  })

  it('gives each rank history the pipeline point and keeps the other date', () => {
    for (const id of ['91', '92', '93', '94', 'U']) {
      const name = `v1/rank-history/${id}.json`
      const want = JSON.parse(built.expected[name]!) as { history: Json[] }
      const got = bucket.json<{ history: Json[] }>(name)
      expect(got.history).toEqual([...want.history, OTHER_POINT])
    }
  })

  it('keeps every published timestamp', () => {
    const stamps = (text: string) =>
      text.match(/"(calculatedAt|generatedAt|computedAt)": ?"[^"]+"/g)
    for (const name of Object.keys(built.published)) {
      if (!bucket.objects.has(name)) continue
      expect(stamps(bucket.text(name))).toEqual(stamps(built.published[name]!))
    }
  })

  it('keeps the checksum of a performance-targets file true to its data', async () => {
    const { createHash } = await import('node:crypto')
    const file = bucket.json<{ metadata: Json; data: Json }>(
      `snapshots/${built.spec.date}/analytics/district_91_performance-targets.json`
    )
    expect(file.metadata['checksum']).toBe(
      createHash('sha256').update(JSON.stringify(file.data)).digest('hex')
    )
  })

  it('writes only the five families', () => {
    for (const name of bucket.writes) {
      expect(() => assertWritable(name, [built.spec.date])).not.toThrow()
    }
    expect(bucket.writes.at(-1)).toBe(rankingsName(built.spec.date))
  })
})

describe('what the fixture exercises (#3650)', () => {
  const awards = (b: Built, which: 'published' | 'expected') =>
    JSON.parse(
      b[which][`snapshots/${b.spec.date}/competitive-awards.json`]!
    ) as {
      distinguishedDistrict: Record<string, { currentTier: string }>
      officerAwards: {
        educationTraining: { districtId: string; qualifies: boolean }[]
      }
    }

  it('moves a district tier and an officer award', () => {
    expect(
      awards(old, 'published').distinguishedDistrict['91']!.currentTier
    ).toBe('NotDistinguished')
    expect(
      awards(old, 'expected').distinguishedDistrict['91']!.currentTier
    ).not.toBe('NotDistinguished')
    expect(
      awards(old, 'expected').officerAwards.educationTraining.find(
        r => r.districtId === '91'
      )!.qualifies
    ).toBe(true)
  })

  it('has a tie on overall rank, and a club held back only by its missing plan', () => {
    const want = (b: Built) =>
      (
        JSON.parse(b.expected[rankingsName(b.spec.date)]!) as {
          rankings: Ranking[]
        }
      ).rankings
    const by = (b: Built, id: string) => want(b).find(r => r.districtId === id)!
    expect(by(old, '92').overallRank).toBe(by(old, '93').overallRank)
    expect(by(old, '94').distinguishedClubs).toBe(2)
    expect(by(csp, '94').distinguishedClubs).toBe(1)
  })
})

describe('older published shapes (#3650)', () => {
  it('adds no field: no distinguishedBasis and no worldTied', async () => {
    const bucket = bucketOf(old)
    const rankings = rankingsName(old.spec.date)
    const targets = `snapshots/${old.spec.date}/analytics/district_91_performance-targets.json`
    const r = bucket.json<{ metadata: Json }>(rankings)
    delete r.metadata['distinguishedBasis']
    bucket.put(rankings, JSON.stringify(r, null, 2))
    const t = bucket.json<{
      data: { distinguishedClubsRankings: Json }
    }>(targets)
    delete t.data.distinguishedClubsRankings['worldTied']
    bucket.put(targets, JSON.stringify(t))

    expect((await run(bucket, old.spec.date)).failed).toBe(false)

    expect(bucket.json<{ metadata: Json }>(rankings).metadata).toEqual(
      r.metadata
    )
    const after = bucket.json<{
      data: { distinguishedClubsRankings: Json }
    }>(targets).data.distinguishedClubsRankings
    expect(Object.keys(after)).toEqual(
      Object.keys(t.data.distinguishedClubsRankings)
    )
  })
})

describe('idempotence and dry run (#3650)', () => {
  it('writes nothing on a dry run and reports what it would do', async () => {
    const bucket = bucketOf(old)
    const before = bucket.dump()
    const result = await run(bucket, old.spec.date, true)
    expect(bucket.writes).toEqual([])
    expect(bucket.dump()).toEqual(before)
    const report = result.dates[0]!
    expect(report.status).toBe('planned')
    expect(report.confirmedBefore).toBe(0)
    expect(report.confirmedAfter).toBeGreaterThan(0)
    expect(report.districtsChanged).toBeGreaterThan(0)
    expect(report.files).toEqual({
      rankings: 1,
      rankHistory: expect.any(Number),
      performanceTargets: expect.any(Number),
      competitiveAwards: 1,
      globalTotals: 1,
    })
    expect(result.markdown).toContain(old.spec.date)
  })

  it('writes nothing on a second run', async () => {
    const bucket = bucketOf(old)
    await run(bucket, old.spec.date)
    const after = bucket.dump()
    bucket.writes.length = 0
    const second = await run(bucket, old.spec.date)
    expect(second.failed).toBe(false)
    expect(second.dates[0]!.status).toBe('already-corrected')
    expect(bucket.writes).toEqual([])
    expect(bucket.dump()).toEqual(after)
  })

  it('leaves a date with TI counts byte for byte', async () => {
    const bucket = bucketOf(old)
    const name = rankingsName(old.spec.date)
    bucket.put(name, old.expected[name]!)
    const before = bucket.dump()
    const result = await run(bucket, old.spec.date)
    expect(result.dates[0]!.status).toBe('already-corrected')
    expect(bucket.dump()).toEqual(before)
  })

  it('holds the rankings back when another write fails, and resumes', async () => {
    const bucket = bucketOf(old)
    const totals = `snapshots/${old.spec.date}/global-totals.json`
    bucket.failWrites.add(totals)
    const first = await run(bucket, old.spec.date)
    expect(first.failed).toBe(true)
    expect(bucket.writes).not.toContain(rankingsName(old.spec.date))

    bucket.failWrites.clear()
    const second = await run(bucket, old.spec.date)
    expect(second.failed).toBe(false)
    expect(bucket.writes).toContain(totals)
    const want = JSON.parse(old.expected[rankingsName(old.spec.date)]!) as {
      rankings: Ranking[]
    }
    expect(rows(bucket, old.spec.date)).toEqual(want.rankings)
  })
})

describe('fails closed (#3650)', () => {
  const refused = async (bucket: FakeBucket, reason: RegExp) => {
    const before = bucket.dump()
    const result = await run(bucket, old.spec.date)
    expect(result.failed).toBe(true)
    expect(result.dates[0]!.status).toBe('refused')
    expect(result.dates[0]!.reason).toMatch(reason)
    expect(bucket.dump()).toEqual(before)
  }
  const raw = (file: string) => `raw-csv/${old.spec.collected}/${file}`

  it.each([
    'district-92/club-performance.csv',
    'district-92/district-performance.csv',
    'district-U/club-performance.csv',
    'all-districts.csv',
  ])('refuses a date whose %s is missing', async file => {
    const bucket = bucketOf(old)
    bucket.objects.delete(raw(file))
    await refused(bucket, /raw CSV/)
  })

  it('refuses a date whose club report is an HTML error page', async () => {
    const bucket = bucketOf(old)
    bucket.put(
      raw('district-92/club-performance.csv'),
      '<!DOCTYPE html><html><body>error</body></html>'
    )
    await refused(bucket, /district 92/)
  })

  it('leaves U at its published 0 only when metadata already records the gap', async () => {
    const bucket = bucketOf(old)
    bucket.objects.delete(raw('district-U/club-performance.csv'))
    const name = `snapshots/${old.spec.date}/metadata.json`
    const md = bucket.json(name)
    md['failedDistricts'] = ['U']
    bucket.put(name, JSON.stringify(md))
    const result = await run(bucket, old.spec.date)
    expect(result.failed).toBe(false)
    expect(result.dates[0]!.notCounted).toEqual(['U'])
    expect(
      rows(bucket, old.spec.date).find(r => r.districtId === 'U')!
        .distinguishedClubs
    ).toBe(0)
  })

  it('does not give a numbered district the same allowance', async () => {
    const bucket = bucketOf(old)
    bucket.objects.delete(raw('district-92/club-performance.csv'))
    const name = `snapshots/${old.spec.date}/metadata.json`
    const md = bucket.json(name)
    md['failedDistricts'] = ['92']
    bucket.put(name, JSON.stringify(md))
    await refused(bucket, /district 92/)
  })

  it('refuses raw CSVs that are not the ones the rankings were built from', async () => {
    const bucket = bucketOf(old)
    const name = raw('all-districts.csv')
    bucket.put(name, bucket.text(name).replace('"10.00%"', '"11.00%"'))
    await refused(bucket, /all-districts\.csv/)
  })

  it('refuses published ranks the current code cannot reproduce', async () => {
    const bucket = bucketOf(old)
    const name = rankingsName(old.spec.date)
    const r = bucket.json<{ rankings: Ranking[] }>(name)
    r.rankings[0]!.aggregateScore += 1
    bucket.put(name, JSON.stringify(r, null, 2))
    await refused(bucket, /reproduce/)
  })

  it('refuses a derived value it cannot account for', async () => {
    const bucket = bucketOf(old)
    const name = `snapshots/${old.spec.date}/competitive-awards.json`
    const a = bucket.json<{
      distinguishedDistrict: Record<string, Json>
    }>(name)
    a.distinguishedDistrict['91']!['distinguishedClubsRemaining'] = 999
    bucket.put(name, JSON.stringify(a, null, 2))
    await refused(bucket, /competitive-awards/)
  })

  it('refuses a ranked district with no rank history', async () => {
    const bucket = bucketOf(old)
    bucket.objects.delete('v1/rank-history/91.json')
    await refused(bucket, /rank.history/)
  })
})

describe('what it refuses to touch (#3650)', () => {
  it.each([
    'snapshots/2025-03-31/district_91.json',
    'snapshots/2025-03-31/metadata.json',
    'snapshots/2025-03-31/analytics/district_91_analytics.json',
    'snapshots/2026-03-31/all-districts-rankings.json',
    'snapshots/2025-02-28/all-districts-rankings.json',
    'snapshots/2025-03-31/revisions/2025-04-01/all-districts-rankings.json',
    'v1/rank-history/../latest.json',
    'v1/rankings.json',
    'raw-csv/2025-04-11/all-districts.csv',
  ])('refuses to write %s', name => {
    expect(() => assertWritable(name, ['2025-03-31'])).toThrow(/refused/)
  })

  it('refuses an unlisted date even when asked for it', () => {
    expect(() =>
      assertWritable('snapshots/2026-03-31/global-totals.json', ['2026-03-31'])
    ).toThrow(/refused/)
  })

  it('refuses to run on an unlisted date', async () => {
    await expect(run(bucketOf(old), '2026-03-31')).rejects.toThrow(/listed/)
  })

  it.each(['toast-stats-data-ca', 'toast-stats-backups-ca', 'other'])(
    'refuses the bucket %s before reading it',
    async name => {
      const bucket = publishedBucket(
        old.spec,
        old.published,
        new FakeBucket(name)
      )
      await expect(run(bucket, old.spec.date, true)).rejects.toThrow(/staging/)
    }
  )

  it('takes no production target', () => {
    const ok = parseCorrectionArgs(['--out-dir', '/x'])
    expect(ok.ok && ok.args.dates).toEqual(CORRECTION_DATES)
    for (const argv of [
      ['--out-dir', '/x', '--bucket', 'prod'],
      ['--out-dir', '/x', '--bucket', 'toast-stats-data-ca'],
      ['--out-dir', '/x', '--from', '2027-01-01'],
      ['--out-dir', '/x', '--from', 'March'],
      [],
    ]) {
      expect(parseCorrectionArgs(argv).ok, argv.join(' ')).toBe(false)
    }
  })

  it('narrows the listed dates with --from and --to', () => {
    const p = parseCorrectionArgs([
      '--out-dir',
      '/x',
      '--from',
      '2025-03-31',
      '--to',
      '2026-07-30',
    ])
    expect(p.ok && p.args.dates).toEqual(['2025-03-31', '2026-07-30'])
  })

  it.each([
    ['--execute'],
    ['--execute', '--confirm', 'correct distinguished in staging'],
  ])('refuses %s: there is no promotion path yet', (...flags) => {
    const p = parseCorrectionArgs(['--out-dir', '/x', ...flags])
    expect(p.ok).toBe(false)
    expect(!p.ok && p.usage).toMatch(/#3650.*promotion path/)
  })
})

describe('report (#3650)', () => {
  it('names the changed fields with counts, and nothing unexpected', async () => {
    const result = await run(bucketOf(old), old.spec.date, true)
    const fields = result.dates[0]!.fields!
    expect(fields['rankings[].distinguishedClubs']).toBe(2)
    expect(
      fields['global-totals.distinguishedClubs.distinguishedOrBetter']
    ).toBe(1)
    expect(fields['rank-history.distinguishedRank']).toBeGreaterThan(0)
    expect(result.markdown).toContain('rankings[].distinguishedClubs 2')
    expect(result.markdown).toContain(
      'Nothing outside the expected fields differs.'
    )
  })

  it('reports a date with nothing to change as no-change', async () => {
    const bucket = bucketOf(old)
    for (const d of old.spec.districts) {
      const name = `raw-csv/${old.spec.collected}/district-${d.id}/district-performance.csv`
      const none = rawFiles(old.spec, false)[name]!
      bucket.put(name, none)
    }
    const result = await run(bucket, old.spec.date)
    expect(result.failed).toBe(false)
    expect(result.dates[0]!.status).toBe('no-change')
    expect(bucket.writes).toEqual([])
  })

  it('hands on the report after every date', async () => {
    const seen: string[] = []
    await runDistinguishedCorrection(bucketOf(old), {
      dates: ['2025-02-28', old.spec.date],
      dryRun: true,
      log: () => {},
      onProgress: async partial => {
        seen.push(partial.dates.map(d => d.date).join())
      },
    })
    expect(seen).toEqual(['2025-02-28', `2025-02-28,${old.spec.date}`])
  })
})

describe('what a mistake would break (#3650)', () => {
  it.each([
    ['2025-03-31', () => old, '2024-2025'],
    ['2026-09-04', () => csp, '2026-2027'],
  ])('counts %s under its own program year', async (date, get, year) => {
    const count = vi.mocked(core.countConfirmedDistinguishedClubs)
    count.mockClear()
    await run(bucketOf(get()), date, true)
    expect(new Set(count.mock.calls.map(c => c[2]))).toEqual(new Set([year]))
  })

  it('checks the path again at the write itself', async () => {
    const bucket = bucketOf(old)
    const name = `snapshots/${old.spec.date}/district_91.json`
    const before = bucket.dump()
    const [meta] = await bucket.list(name)
    await expect(
      guardedWrite(bucket, { name, bytes: Buffer.from('{}'), meta: meta! }, [
        old.spec.date,
      ])
    ).rejects.toThrow(/refused/)
    expect(bucket.dump()).toEqual(before)
  })

  it.each([
    ['Paid Club Base', '"21","20","0.00%"'],
    ['% Club Growth', '"20","20","1.00%"'],
  ])('refuses a raw %s that differs from the rankings', async (_c, cells) => {
    const bucket = bucketOf(old)
    const name = `raw-csv/${old.spec.collected}/all-districts.csv`
    const text = bucket.text(name)
    expect(text).toContain('"20","20","0.00%"')
    bucket.put(name, text.replace('"20","20","0.00%"', cells))
    const result = await run(bucket, old.spec.date, true)
    expect(result.dates[0]!.reason).toMatch(/all-districts\.csv does not match/)
  })

  it('moves leadership onTrack with the district tier', async () => {
    const bucket = bucketOf(old)
    const name = `snapshots/${old.spec.date}/competitive-awards.json`
    interface Row {
      districtId: string
      onTrack: boolean
      consecutiveYears: number
      streakDetails: unknown[]
    }
    const awards = bucket.json<{
      leadershipExcellenceAward: { allDistricts: Row[] }
    }>(name)
    const row = awards.leadershipExcellenceAward.allDistricts.find(
      r => r.districtId === '91'
    )!
    row.consecutiveYears = 2
    row.onTrack = false
    row.streakDetails = [
      { programYear: '2022-2023', tier: 'Distinguished' },
      { programYear: '2023-2024', tier: 'Distinguished' },
    ]
    bucket.put(name, JSON.stringify(awards, null, 2))
    expect((await run(bucket, old.spec.date)).failed).toBe(false)
    expect(
      bucket
        .json<{ leadershipExcellenceAward: { allDistricts: Row[] } }>(name)
        .leadershipExcellenceAward.allDistricts.find(
          r => r.districtId === '91'
        )!.onTrack
    ).toBe(true)
  })

  it('treats a district report that cannot be parsed as unknown', async () => {
    const bucket = bucketOf(old)
    const name = `raw-csv/${old.spec.collected}/district-92/district-performance.csv`
    bucket.put(name, `${bucket.text(name)}\n"unterminated`)
    const result = await run(bucket, old.spec.date, true)
    expect(result.dates[0]!.reason).toMatch(/district 92: raw CSV/)

    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join, dirname } = await import('node:path')
    const cache = await mkdtemp(join(tmpdir(), 'parse-3650-'))
    try {
      for (const file of [name, name.replace('district-perf', 'club-perf')]) {
        await mkdir(dirname(join(cache, file)), { recursive: true })
        await writeFile(join(cache, file), bucket.text(file))
      }
      const rows = await new TransformService({
        cacheDir: cache,
      }).readDistrictReportRows(old.spec.collected, '92')
      expect(rows?.clubs).toHaveLength(2)
      expect(rows?.districtRows).toBeNull()
    } finally {
      await rm(cache, { recursive: true, force: true })
    }
  })
})

describe('control mode (#3650)', () => {
  /** A date the pipeline already got right, and only list and read. */
  const correct = (b: Built) => {
    const bucket = publishedBucket(b.spec, b.expected)
    const io = {
      bucket: bucket.bucket,
      list: bucket.list.bind(bucket),
      read: bucket.read.bind(bucket),
    }
    return { bucket, io }
  }
  const total = (b: Built) =>
    (
      JSON.parse(b.expected[rankingsName(b.spec.date)]!) as {
        rankings: Ranking[]
      }
    ).rankings.reduce((n, r) => n + r.distinguishedClubs, 0)
  const check = (io: Parameters<typeof runControlCheck>[0], n?: number) =>
    runControlCheck(io, {
      controls: { [old.spec.date]: n ?? total(old) },
      log: () => {},
    })

  it('covers the four control dates and their worldwide counts', () => {
    expect(CONTROL_DATES).toEqual({
      '2025-12-31': 92,
      '2026-02-28': 277,
      '2026-03-31': 2012,
      '2026-11-30': 140,
    })
  })

  it.each([
    ['before 2025-26', () => old],
    ['2025-26 rules', () => csp],
  ])('recounts a right date with no difference: %s', async (_l, get) => {
    const b = get()
    const result = await runControlCheck(correct(b).io, {
      controls: { [b.spec.date]: total(b) },
      log: () => {},
    })
    expect(result.dates[0]).toMatchObject({
      recomputed: total(b),
      differences: {},
      ok: true,
    })
    expect(result.failed).toBe(false)
  })

  it('fails when the count is not the expected one', async () => {
    const result = await check(correct(old).io, total(old) + 1)
    expect(result.failed).toBe(true)
  })

  it.each([
    ['all-districts-rankings.json', 'rankings[].distinguishedPercent'],
    [
      'global-totals.json',
      'global-totals.distinguishedClubs.distinguishedOrBetter',
    ],
    ['competitive-awards.json', 'distinguishedDistrict'],
    ['analytics/district_91_performance-targets.json', 'performance-targets'],
    ['v1/rank-history/91.json', 'rank-history.aggregateScore'],
  ])('reports a published figure that differs in %s', async (file, field) => {
    const { bucket, io } = correct(old)
    const name = file.startsWith('v1/')
      ? file
      : `snapshots/${old.spec.date}/${file}`
    const doc = bucket.json<any>(name)
    if (file.startsWith('all-')) doc.rankings[0].distinguishedPercent += 1
    else if (file.startsWith('global'))
      doc.distinguishedClubs.distinguishedOrBetter += 1
    else if (file.startsWith('competitive'))
      doc.distinguishedDistrict['91'].currentTier = 'NotDistinguished'
    else if (file.startsWith('analytics'))
      doc.data.distinguishedClubsRankings.worldRank += 1
    else
      doc.history.find(
        (p: { date: string }) => p.date === old.spec.date
      ).aggregateScore += 1
    bucket.put(name, JSON.stringify(doc))
    const result = await check(io)
    expect(result.failed).toBe(true)
    expect(Object.keys(result.dates[0]!.differences).join()).toContain(field)
    expect(bucket.writes).toEqual([])
  })

  const name = (file: string) => `snapshots/${old.spec.date}/${file}`
  const targetsName = (id: string) =>
    name(`analytics/district_${id}_performance-targets.json`)
  const awardsName = () => name('competitive-awards.json')
  const ids = ['91', '92', '93', '94', 'U']

  const edit = (
    bucket: FakeBucket,
    file: string,
    change: (doc: any) => void
  ) => {
    const doc = bucket.json<any>(file)
    change(doc)
    bucket.put(file, JSON.stringify(doc))
  }

  const failedOn = async (
    change: (bucket: FakeBucket) => void,
    text: string
  ) => {
    const { bucket, io } = correct(old)
    change(bucket)
    const result = await check(io)
    expect(result.failed).toBe(true)
    expect(result.markdown).toContain(text)
    expect(bucket.writes).toEqual([])
  }

  it.each(['91', 'U'])(
    'fails when district %s has no targets file',
    async id => {
      await failedOn(
        b => void b.objects.delete(targetsName(id)),
        'performanceTargets: 1 of 5 ranked districts missing'
      )
    }
  )

  it('fails when a ranked district has no distinguishedDistrict entry', async () => {
    await failedOn(
      b =>
        edit(b, awardsName(), d => {
          delete d.distinguishedDistrict['92']
        }),
      'distinguishedDistrict: 1 of 5 ranked districts missing (92)'
    )
  })

  it.each([
    ['officerAwards', 'educationTraining'],
    ['leadershipExcellenceAward', 'allDistricts'],
  ])('fails when the %s rows are gone', async (award, list) => {
    await failedOn(
      b =>
        edit(b, awardsName(), d => {
          d[award][list] = []
        }),
      `${award}.${list}: 5 of 5 ranked districts missing`
    )
  })

  it.each([
    ['competitive-awards.json', 'competitiveAwards'],
    ['global-totals.json', 'globalTotals'],
  ])('fails when there is no %s to compare', async (file, family) => {
    await failedOn(
      b => void b.objects.delete(name(file)),
      `nothing to compare for ${family}`
    )
  })

  it('fails on a field missing from one file that the others have', async () => {
    await failedOn(
      b =>
        edit(b, targetsName('91'), d => {
          delete d.data.distinguishedClubsRankings.worldRank
        }),
      'performance-targets.data.distinguishedClubsRankings.worldRank: missing on 1 of 5'
    )
  })

  it('lists a field no published row has, without failing', async () => {
    const { bucket, io } = correct(old)
    for (const id of ids) {
      edit(bucket, targetsName(id), d => {
        delete d.data.distinguishedClubsRankings.worldPercentile
      })
    }
    const result = await check(io)
    expect(result.dates[0]).toMatchObject({
      ok: true,
      lacked: [
        'performance-targets.data.distinguishedClubsRankings.worldPercentile',
      ],
    })
    expect(result.markdown).toContain('worldPercentile')
  })

  it.each([
    ['officerAwards', 'educationTraining', 'qualifies'],
    ['leadershipExcellenceAward', 'allDistricts', 'onTrack'],
  ])('reports a flipped flag in %s', async (award, list, flag) => {
    const { bucket, io } = correct(old)
    edit(bucket, awardsName(), d => {
      d[award][list][0][flag] = !d[award][list][0][flag]
    })
    const result = await check(io)
    expect(result.failed).toBe(true)
    expect(result.dates[0]!.differences).toEqual({
      [`${award}.${list}[].${flag}`]: 1,
    })
  })

  const historyPoint = (doc: any) =>
    doc.history.find((p: { date: string }) => p.date === old.spec.date)
  const TIE_ONLY = { 'rank-history.distinguishedTied': 1 }

  it('reports a published tie flag that the recount does not give', async () => {
    const { bucket, io } = correct(old)
    edit(bucket, 'v1/rank-history/91.json', d => {
      historyPoint(d).distinguishedTied = true
    })
    const result = await check(io)
    expect(result.failed).toBe(true)
    expect(result.dates[0]!.differences).toEqual(TIE_ONLY)
  })

  it('reports a tie flag the recount gives and the file lacks', async () => {
    // No April renewals anywhere: every district ties on 0, rightly.
    const bucket = publishedBucket(old.spec, old.published)
    for (const [file, text] of Object.entries(rawFiles(old.spec, false))) {
      bucket.put(file, text)
    }
    const controls = { controls: { [old.spec.date]: 0 }, log: () => {} }
    expect((await runControlCheck(bucket, controls)).failed).toBe(false)

    edit(bucket, 'v1/rank-history/91.json', d => {
      delete historyPoint(d).distinguishedTied
    })
    const result = await runControlCheck(bucket, controls)
    expect(result.dates[0]!.differences).toEqual(TIE_ONLY)
  })

  it('has no way to the write code', async () => {
    const { readFileSync } = await import('node:fs')
    for (const module of ['distinguishedControl', 'distinguishedRead']) {
      const source = readFileSync(`scripts/lib/${module}.ts`, 'utf-8')
      expect(source).not.toMatch(/\.write\(|distinguishedCorrection\.js/)
    }
  })
})

describe('the write loop and the field list (#3650)', () => {
  // Every planned name is a listed one, so the list is emptied between the
  // plan and the writes: the guard is then all that stands before a dated file.
  it('sends every write through the guard', async () => {
    const bucket = bucketOf(old)
    const dates = [old.spec.date]
    const result = await runDistinguishedCorrection(bucket, {
      dates,
      dryRun: false,
      log: () => {},
      onProgress: async () => {
        dates.length = 0
      },
    })
    expect(result.writeFailures.length).toBeGreaterThan(0)
    expect(bucket.writes.filter(n => n.startsWith('snapshots/'))).toEqual([])
  })

  it('refuses a date whose recount would move another column', async () => {
    const actual = await vi.importActual<typeof core>(
      '@taverns-red/analytics-core'
    )
    vi.mocked(core.rankDistricts)
      .mockImplementationOnce(actual.rankDistricts)
      .mockImplementationOnce(rows =>
        actual
          .rankDistricts(rows)
          .map(r => ({ ...r, clubsRank: r.clubsRank + 1 }))
      )
    const bucket = bucketOf(old)
    const result = await run(bucket, old.spec.date, true)
    expect(result.dates[0]!.status).toBe('refused')
    expect(result.dates[0]!.reason).toMatch(
      /unexpected fields would change: .*rankings\[\]\.clubsRank/
    )
  })
})
