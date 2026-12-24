/**
 * The #3650 correction: dates published with 0 confirmed Distinguished clubs
 * in every district (#2221). The reference is the real pipeline run on the
 * same raw CSVs.
 */

import { beforeAll, describe, expect, it } from 'vitest'
import {
  CORRECTION_DATES,
  assertWritable,
  parseCorrectionArgs,
  runDistinguishedCorrection,
} from '../distinguishedCorrection.js'
import {
  CSP_WORLD,
  FakeBucket,
  OLD_WORLD,
  OTHER_POINT,
  publishedBucket,
  runPipeline,
  type WorldSpec,
} from './distinguishedCorrectionWorld.js'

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
  it('are the 84 reviewed dates, and none of the controls', () => {
    expect(CORRECTION_DATES).toHaveLength(84)
    expect(new Set(CORRECTION_DATES).size).toBe(84)
    for (const date of [
      '2017-01-31',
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
    expect(monthEnds).toHaveLength(75)
    expect(
      monthEnds.filter(d => ['04', '05', '06'].includes(d.slice(5, 7)))
    ).toEqual([])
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

  it('takes no production target and is a dry run by default', () => {
    const ok = parseCorrectionArgs(['--out-dir', '/x'])
    expect(ok.ok && ok.args.execute).toBe(false)
    expect(ok.ok && ok.args.dates).toEqual(CORRECTION_DATES)
    for (const argv of [
      ['--out-dir', '/x', '--bucket', 'prod'],
      ['--out-dir', '/x', '--bucket', 'toast-stats-data-ca'],
      ['--out-dir', '/x', '--execute'],
      ['--out-dir', '/x', '--execute', '--confirm', 'yes'],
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
      '--execute',
      '--confirm',
      'correct distinguished in staging',
    ])
    expect(p.ok && p.args.dates).toEqual(['2025-03-31', '2026-07-30'])
    expect(p.ok && p.args.execute).toBe(true)
  })
})
