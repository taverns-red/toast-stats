/**
 * Pre-promotion content gate (#1715, plan S1-4).
 *
 * Fixtures model what the reader gets from a staging object: the stored bytes
 * plus its Content-Encoding. The gate peels exactly the one layer a browser
 * peels, then requires JSON of the right shape. Each failure class from the
 * #1702 / #1704 incidents has a fixture, and so does the good case: a gate
 * that false-holds legitimate data is as harmful as one that misses bad data.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import { gzipSync } from 'node:zlib'
import type { ClubRaceStoreData } from '@taverns-red/shared-contracts'
import { foldClubDistrictHistory } from '../clubDistrictHistory.js'
import { buildClosedClubNameIndex } from '../closedClubNames.js'
import {
  buildContentGateSummary,
  checkLatestAgreesWithIndex,
  checkObject,
  classifyObject,
  diffChangedObjects,
  evaluateContentGate,
  planContentChecks,
  type CheckContext,
  type GcsObjectMeta,
  type StoredObject,
} from '../promotionContentGate.js'

const enc = (s: string) => new TextEncoder().encode(s)

/** A stored object: JSON wrapped in `layers` gzip layers. */
function stored(
  value: unknown,
  opts: { layers?: number; contentEncoding?: string } = {}
): StoredObject {
  let bytes: Uint8Array = enc(
    typeof value === 'string' ? value : JSON.stringify(value)
  )
  const layers = opts.layers ?? 1
  for (let i = 0; i < layers; i++) bytes = gzipSync(bytes)
  return {
    bytes,
    contentEncoding: opts.contentEncoding ?? (layers > 0 ? 'gzip' : undefined),
  }
}

const plain = (value: unknown) => stored(value, { layers: 0 })

// Modelled on the real prod payloads (D61, 2026-10-09).
const metadata = {
  districtId: '61',
  lastUpdated: '2026-10-09T12:12:11.680Z',
  availableProgramYears: ['2024-2025', '2025-2026', '2026-2027'],
  totalDataPoints: 247,
}

function point(date: string) {
  return {
    date,
    snapshotId: date,
    membership: 2160,
    payments: 3355,
    dcpGoals: 269,
    distinguishedTotal: 5,
    clubCounts: {
      total: 161,
      thriving: 29,
      vulnerable: 46,
      interventionRequired: 86,
    },
  }
}

function programYearFile(...dates: string[]) {
  return {
    districtId: '61',
    programYear: '2026-2027',
    startDate: '2026-07-01',
    endDate: '2027-06-30',
    lastUpdated: '2026-10-09T12:12:11.676Z',
    dataPoints: dates.map(point),
    summary: {
      totalDataPoints: dates.length,
      membershipStart: 2937,
      membershipEnd: 2160,
      membershipPeak: 3067,
      membershipLow: 2160,
    },
  }
}

function awards(priorYearAvgClubSizes: Array<number | null>) {
  const allDistricts = priorYearAvgClubSizes.map((prior, i) => ({
    districtId: String(i + 1),
    districtName: `District ${i + 1}`,
    region: '1',
    currentAvgClubSize: 20,
    priorYearAvgClubSize: prior,
    growthPercent: prior === null ? null : 0,
    qualifies: false,
  }))
  return {
    metadata: {
      snapshotId: '2026-10-08',
      calculatedAt: '2026-10-09T12:00:00.000Z',
      totalDistricts: allDistricts.length,
    },
    clubStrengthAward: { qualifyingDistricts: [], allDistricts },
  }
}

const analytics = {
  metadata: {
    schemaVersion: '1.0.0',
    computedAt: '2026-10-09T12:00:00.000Z',
    snapshotDate: '2026-10-08',
    districtId: '61',
  },
  data: { districtId: '61' },
}

const snapshotIndex = {
  generatedAt: '2026-10-09T12:19:08.103Z',
  districts: { '61': ['2026-09-30', '2026-10-08'], '86': ['2026-10-08'] },
}

const latest = (date: string) => ({
  _format: { version: '1.0.0', type: 'manifest' },
  latestSnapshotDate: date,
  generatedAt: '2026-10-09T12:20:00.000Z',
})

// The shards the fold of the recorded club-race stores writes (below).
const CLUB_SHARDS = ['02', '07', '45', '68', '77', '99']

const CTX: CheckContext = {
  latestSnapshotDate: '2026-10-08',
  availableDates: ['2025-06-30', '2025-10-08', '2026-09-30', '2026-10-08'],
  clubHistoryShards: { staging: CLUB_SHARDS, prod: [] },
}

const PY_PATH = 'time-series/district_61/2026-2027.json'
const META_PATH = 'time-series/district_61/index-metadata.json'
const AWARDS_PATH = 'snapshots/2026-10-08/competitive-awards.json'
const ANALYTICS_PATH =
  'snapshots/2026-10-08/analytics/district_61_analytics.json'
const REVISION_INDEX_PATH = 'snapshots/2026-10-31/revisions/index.json'
const REVISION_RANKINGS_PATH =
  'snapshots/2026-10-31/revisions/2026-11-02/all-districts-rankings.json'

const check = (
  path: string,
  object: StoredObject,
  ctx: CheckContext = CTX,
  prod: StoredObject | null = null
) => checkObject({ path, kind: classifyObject(path)! }, object, prod, ctx)

// ---------------------------------------------------------------------------

describe('classifyObject', () => {
  it.each([
    [META_PATH, 'time-series-metadata'],
    [PY_PATH, 'time-series-program-year'],
    [AWARDS_PATH, 'competitive-awards'],
    [ANALYTICS_PATH, 'district-analytics'],
    [
      'snapshots/2026-10-08/analytics/district_61_membership.json',
      'district-analytics',
    ],
    ['snapshots/2026-10-08/analytics/manifest.json', 'json'],
    ['config/district-snapshot-index.json', 'snapshot-index'],
    ['config/district-region-history.json', 'district-region-history'],
    ['config/club-district-history/index.json', 'club-district-history-index'],
    ['config/club-district-history/77.json', 'club-district-history-shard'],
    ['config/club-district-history/00.json', 'club-district-history-shard'],
    ['config/club-district-history/777.json', 'json'],
    [
      'config/charter-cohort-survival/district_61.json',
      'charter-cohort-survival',
    ],
    [
      'config/charter-cohort-survival/district_F.json',
      'charter-cohort-survival',
    ],
    ['config/charter-cohort-survival/61.json', 'json'],
    [
      'config/charter-cohort-survival/region_09.json',
      'charter-cohort-survival-rollup',
    ],
    [
      'config/charter-cohort-survival/world.json',
      'charter-cohort-survival-rollup',
    ],
    ['config/charter-cohort-survival/region_9.json', 'json'],
    ['config/closed-club-names.json', 'closed-club-name-index'],
    ['derived/club-district-history/77.json', 'json'],
    ['v1/latest.json', 'latest'],
    ['snapshots/2026-10-08/district_61.json', 'json'],
    ['club-trends/district_61/2026-2027.json', 'json'],
  ])('%s → %s', (path, kind) => {
    expect(classifyObject(path)).toBe(kind)
  })

  it('does not content-check non-JSON objects', () => {
    expect(classifyObject('snapshots/2026-10-08/raw.csv')).toBeNull()
  })
})

describe('diffChangedObjects — only what promotion would copy', () => {
  const meta = (name: string, crc32c: string, size = 10): GcsObjectMeta => ({
    name,
    crc32c,
    size,
  })

  it('keeps new objects and objects whose bytes differ; drops identical ones', () => {
    const changed = diffChangedObjects(
      [meta('a.json', 'X'), meta('b.json', 'Y'), meta('c.json', 'Z')],
      [meta('a.json', 'X'), meta('b.json', 'OLD')]
    )
    expect(changed.map(o => o.name)).toEqual(['b.json', 'c.json'])
  })

  it('treats a size change as a change even when no hash is listed', () => {
    const changed = diffChangedObjects(
      [{ name: 'a.json', size: 11 }],
      [{ name: 'a.json', size: 10 }]
    )
    expect(changed.map(o => o.name)).toEqual(['a.json'])
  })
})

describe('checkObject — decode (#1702)', () => {
  it('passes a single-gzip time-series file (the healthy -Z upload)', () => {
    expect(check(PY_PATH, stored(programYearFile('2026-10-08')))).toBeNull()
  })

  it('passes a plain, unencoded JSON object', () => {
    expect(check(META_PATH, plain(metadata))).toBeNull()
  })

  it('fails a double-gzipped time-series file', () => {
    const failure = check(
      PY_PATH,
      stored(programYearFile('2026-10-08'), { layers: 2 })
    )
    expect(failure).toMatch(/gzip/)
  })

  it('fails a double-gzipped store object of any kind', () => {
    const failure = check(
      'club-trends/district_61/2026-2027.json',
      stored({ ok: true }, { layers: 2 })
    )
    expect(failure).toMatch(/gzip/)
  })

  it('fails gzip bytes stored without Content-Encoding (a browser gets gzip)', () => {
    const failure = check(
      META_PATH,
      stored(metadata, { layers: 1, contentEncoding: '' })
    )
    expect(failure).toMatch(/gzip/)
  })

  it('fails truncated JSON', () => {
    const text = JSON.stringify(programYearFile('2026-10-08'))
    const failure = check(PY_PATH, plain(text.slice(0, text.length / 2)))
    expect(failure).toMatch(/invalid JSON/)
  })
})

describe('checkObject — time-series shape', () => {
  it('fails a program-year file with no data points', () => {
    expect(check(PY_PATH, stored(programYearFile()))).toMatch(/no data points/)
  })

  it('fails a program-year file whose last point has no valid date', () => {
    const file = programYearFile('2026-10-08')
    file.dataPoints[0]!.date = '2026-02-30'
    expect(check(PY_PATH, stored(file))).toMatch(/invalid date/)
  })

  it('fails a last point older than the one production already serves', () => {
    const failure = check(
      PY_PATH,
      stored(programYearFile('2026-09-30')),
      CTX,
      stored(programYearFile('2026-09-30', '2026-10-08'))
    )
    expect(failure).toMatch(/2026-09-30.*2026-10-08/)
  })

  it('passes a last point equal to production (a no-new-point run)', () => {
    const failure = check(
      PY_PATH,
      stored(programYearFile('2026-10-08')),
      CTX,
      stored(programYearFile('2026-10-08'))
    )
    expect(failure).toBeNull()
  })

  it('does not compare against a production copy that is itself corrupt', () => {
    const failure = check(
      PY_PATH,
      stored(programYearFile('2026-10-08')),
      CTX,
      stored(programYearFile('2026-10-09'), { layers: 10 })
    )
    expect(failure).toBeNull()
  })

  // #2070: a #1671 gap date's 0 point is removed and the date recorded in
  // sourceGapDates. The record accounts for the date, so a file whose gap
  // dates reach prod's last point has lost nothing.
  it('passes a file whose last point became a recorded source gap (#2070)', () => {
    const file = {
      ...programYearFile('2026-09-30'),
      sourceGapDates: ['2026-10-08'],
    }
    const failure = check(
      PY_PATH,
      stored(file),
      CTX,
      stored(programYearFile('2026-09-30', '2026-10-08'))
    )
    expect(failure).toBeNull()
  })

  it('passes a file every date of which is a recorded source gap (#2070)', () => {
    const file = {
      ...programYearFile(),
      sourceGapDates: ['2026-09-30', '2026-10-08'],
    }
    const failure = check(
      PY_PATH,
      stored(file),
      CTX,
      stored(programYearFile('2026-09-30', '2026-10-08'))
    )
    expect(failure).toBeNull()
  })

  it('still fails a lost last point that no source gap accounts for (#2070)', () => {
    const file = {
      ...programYearFile('2026-09-30'),
      sourceGapDates: ['2026-09-15'],
    }
    const failure = check(
      PY_PATH,
      stored(file),
      CTX,
      stored(programYearFile('2026-09-30', '2026-10-08'))
    )
    expect(failure).toMatch(/2026-09-30.*2026-10-08/)
  })

  it('fails an index-metadata file that does not match the schema', () => {
    expect(check(META_PATH, plain({ districtId: '61' }))).toMatch(/schema/)
  })
})

describe('checkObject — competitive-awards (#1704)', () => {
  it('passes when prior-year club sizes are present', () => {
    expect(check(AWARDS_PATH, plain(awards([20, null, 18])))).toBeNull()
  })

  it('passes a file carrying the membershipRetentionAward key (#1614)', () => {
    const withRetention = {
      ...awards([20, 18]),
      membershipRetentionAward: {
        status: 'in-progress',
        baselineDate: '2026-03-31',
        standings: [
          {
            districtId: '1',
            districtName: 'District 1',
            region: '1',
            rank: 1,
            value: 80,
            isWinner: true,
            retained: 400,
            base: 500,
          },
        ],
      },
    }
    expect(check(AWARDS_PATH, plain(withRetention))).toBeNull()
  })

  it('fails when priorYearAvgClubSize is null for every district', () => {
    expect(check(AWARDS_PATH, plain(awards([null, null, null])))).toMatch(
      /priorYearAvgClubSize/
    )
  })

  it('fails when clubStrengthAward.allDistricts is missing or empty', () => {
    expect(check(AWARDS_PATH, plain(awards([])))).toMatch(/allDistricts/)
    expect(check(AWARDS_PATH, plain({ metadata: {} }))).toMatch(/allDistricts/)
  })

  it('allows all-null for an older program year (history may not reach back)', () => {
    const path = 'snapshots/2025-10-08/competitive-awards.json'
    expect(check(path, plain(awards([null, null])))).toBeNull()
  })

  it('allows all-null when the dataset has no prior-program-year dates', () => {
    const ctx = { ...CTX, availableDates: ['2026-09-30', '2026-10-08'] }
    expect(check(AWARDS_PATH, plain(awards([null, null])), ctx)).toBeNull()
  })
})

describe('checkObject — other shapes', () => {
  it('passes a district analytics file with metadata and data', () => {
    expect(check(ANALYTICS_PATH, plain(analytics))).toBeNull()
  })

  it('fails a district analytics file without data', () => {
    expect(
      check(ANALYTICS_PATH, plain({ metadata: analytics.metadata }))
    ).toMatch(/data/)
  })

  it('passes a valid snapshot index and latest manifest', () => {
    expect(
      check('config/district-snapshot-index.json', plain(snapshotIndex))
    ).toBeNull()
    expect(check('v1/latest.json', plain(latest('2026-10-08')))).toBeNull()
  })

  it('fails a latest manifest without a valid date', () => {
    expect(check('v1/latest.json', plain({ latestSnapshotDate: 'x' }))).toMatch(
      /latestSnapshotDate/
    )
  })
})

describe('checkObject — no club contact fields (#2026)', () => {
  // Synthetic placeholders only. The failure names the path, never the value.
  const SNAPSHOT_PATH = 'snapshots/2026-10-08/district_61.json'
  const snapshot = (club: Record<string, unknown>) => ({
    districtId: '61',
    data: {
      clubPerformance: [{ 'Club Number': '00000180' }],
      clubs: [{ clubId: '180', meetingDay: 'Tuesday' }, club],
      prospectiveClubs: [],
    },
  })

  it('holds a district snapshot whose clubs[] carry an email', () => {
    const failure = check(
      SNAPSHOT_PATH,
      plain(snapshot({ clubId: '2', email: 'club-1@example.com' }))
    )
    expect(failure).toMatch(/data\.clubs\[1\]\.email/)
    expect(failure).toMatch(/#2026/)
    expect(failure).not.toContain('example.com')
  })

  it('holds a snapshot whose prospectiveClubs[] carry a phone', () => {
    const value = snapshot({ clubId: '2' })
    value.data.prospectiveClubs = [
      { clubId: '88888', phone: '+15550100001' },
    ] as never[]
    expect(check(SNAPSHOT_PATH, plain(value))).toMatch(
      /prospectiveClubs\[0\]\.phone/
    )
  })

  it('holds a district analytics file whose ClubTrend carries a phone', () => {
    const value = {
      ...analytics,
      data: { allClubs: [{ clubId: '1', phone: '+15550100001' }] },
    }
    const failure = check(ANALYTICS_PATH, plain(value))
    expect(failure).toMatch(/data\.allClubs\[0\]\.phone/)
    expect(failure).not.toContain('15550100001')
  })

  it('passes records with no contact key, or an empty one', () => {
    expect(check(SNAPSHOT_PATH, plain(snapshot({ clubId: '2' })))).toBeNull()
    expect(
      check(SNAPSHOT_PATH, plain(snapshot({ clubId: '2', email: '' })))
    ).toBeNull()
    expect(check(ANALYTICS_PATH, plain(analytics))).toBeNull()
  })

  // The parsed schedule is not a contact field, so the contact check passes
  // it, and still holds an email/phone beside it. `location` is no longer
  // published (#3460): these objects carry no manifest hash, so only the
  // contact check runs on them. The location rule is in
  // promotionContentGateLocation.test.ts.
  const facFields = {
    location: 'Community Centre, Room 2',
    meetingSchedule: [
      {
        day: 'Tuesday',
        cadence: 'weekly',
        startTime: '19:00',
        endTime: '20:30',
        mode: 'hybrid',
      },
    ],
  }

  it('does not hold location + meetingSchedule on an object with no manifest hash', () => {
    expect(
      check(SNAPSHOT_PATH, plain(snapshot({ clubId: '2', ...facFields })))
    ).toBeNull()
    const value = {
      ...analytics,
      data: { allClubs: [{ clubId: '1', ...facFields }] },
    }
    expect(check(ANALYTICS_PATH, plain(value))).toBeNull()
  })

  it('still holds an email next to location + meetingSchedule (#1789)', () => {
    expect(
      check(
        SNAPSHOT_PATH,
        plain(
          snapshot({ clubId: '2', ...facFields, email: 'club-1@example.com' })
        )
      )
    ).toMatch(/data\.clubs\[1\]\.email/)
  })
})

describe('checkObject — district-region history (#1820)', () => {
  const REGION_PATH = 'config/district-region-history.json'
  // The history the identity-history builder wrote from the staged
  // rankings (shared with the education-rollup fixtures).
  const history = JSON.parse(
    readFileSync(
      'scripts/lib/__tests__/fixtures/education-rollup/config/district-region-history.json',
      'utf-8'
    )
  ) as {
    districts: Record<string, { spans: unknown[] }>
  }

  it('passes the recorded history', () => {
    expect(check(REGION_PATH, plain(history))).toBeNull()
  })

  it('fails a history that breaks the shared-contracts schema', () => {
    const broken = structuredClone(history)
    const first = Object.values(broken.districts)[0]!
    first.spans = []
    expect(check(REGION_PATH, plain(broken))).toMatch(/schema/)
  })

  it('fails a history with no districts (a fold over nothing)', () => {
    expect(check(REGION_PATH, plain({ ...history, districts: {} }))).toMatch(
      /no districts/
    )
  })
})

describe('checkObject — charter cohort survival (#2061)', () => {
  const D61_PATH = 'config/charter-cohort-survival/district_61.json'
  // The pipeline fold's output over the recorded prod history (#2061).
  const d61 = JSON.parse(
    readFileSync(
      'frontend/src/__tests__/fixtures/charter-cohort-survival-d61.json',
      'utf-8'
    )
  ) as {
    districtId: string
    programYears: string[]
    byThroughProgramYear: Record<string, unknown>
  }

  it('passes the recorded D61 file', () => {
    expect(check(D61_PATH, plain(d61))).toBeNull()
  })

  it('fails a file that breaks the shared-contracts schema', () => {
    expect(check(D61_PATH, plain({ ...d61, asOf: 'yesterday' }))).toMatch(
      /schema/
    )
  })

  it('fails a file served under another district', () => {
    expect(
      check('config/charter-cohort-survival/district_01.json', plain(d61))
    ).toMatch(/district 61.*district_01/)
  })

  it('fails a file missing the curves of a program year it lists', () => {
    const broken = structuredClone(d61)
    delete broken.byThroughProgramYear[broken.programYears.at(-1)!]
    expect(check(D61_PATH, plain(broken))).toMatch(/no curves/)
  })
})

describe('checkObject — region and world cohort survival (#1818)', () => {
  const R09_PATH = 'config/charter-cohort-survival/region_09.json'
  const WORLD_PATH = 'config/charter-cohort-survival/world.json'
  // The pipeline fold's output over the recorded prod histories (#1818).
  const read = (name: string) =>
    JSON.parse(
      readFileSync(`frontend/src/__tests__/fixtures/${name}`, 'utf-8')
    ) as {
      scope: unknown
      programYears: string[]
      byThroughProgramYear: Record<string, unknown>
    }
  const r09 = read('charter-cohort-survival-region-09.json')
  const world = read('charter-cohort-survival-world.json')

  it('passes the recorded Region 09 and world files', () => {
    expect(check(R09_PATH, plain(r09))).toBeNull()
    expect(check(WORLD_PATH, plain(world))).toBeNull()
  })

  it('fails a file that breaks the shared-contracts schema', () => {
    expect(check(R09_PATH, plain({ ...r09, asOf: 'yesterday' }))).toMatch(
      /schema/
    )
  })

  it('fails a file served under another scope', () => {
    expect(
      check('config/charter-cohort-survival/region_05.json', plain(r09))
    ).toMatch(/region 09.*region_05/)
    expect(check(WORLD_PATH, plain(r09))).toMatch(/region 09.*world/)
    expect(check(R09_PATH, plain(world))).toMatch(/world.*region_09/)
  })

  it('fails a file missing the curves of a program year it lists', () => {
    const broken = structuredClone(world)
    delete broken.byThroughProgramYear[broken.programYears.at(-1)!]
    expect(check(WORLD_PATH, plain(broken))).toMatch(/no curves/)
  })
})

describe('checkObject — closed-club name index (#2062)', () => {
  const CLOSED_PATH = 'config/closed-club-names.json'
  // Built from the fold of the recorded club-race stores, exactly what
  // build-identity-history.sh uploads.
  const STORES = path.resolve(__dirname, 'fixtures/identity-history/club-race')
  const closed = buildClosedClubNameIndex(
    foldClubDistrictHistory(
      readdirSync(STORES).map(
        py =>
          JSON.parse(
            readFileSync(path.join(STORES, py, 'first-reached.json'), 'utf-8')
          ) as ClubRaceStoreData
      )
    )
  )

  it('passes the recorded index', () => {
    expect(check(CLOSED_PATH, plain(closed))).toBeNull()
  })

  it('fails an index that breaks the shared-contracts schema', () => {
    const broken = structuredClone(closed) as unknown as {
      programYears: Record<string, Record<string, unknown[][]>>
    }
    const rows = Object.values(Object.values(broken.programYears)[0]!)[0]!
    rows[0]!.push('extra')
    expect(check(CLOSED_PATH, plain(broken))).toMatch(/schema/)
  })

  it('fails an index whose totalClubs disagrees with its rows', () => {
    expect(check(CLOSED_PATH, plain({ ...closed, totalClubs: 99 }))).toMatch(
      /totalClubs is 99.*2 rows/
    )
  })

  it('fails a club listed twice (one club closes once)', () => {
    const twice = structuredClone(closed)
    const [py, byDistrict] = Object.entries(twice.programYears)[0]!
    const [district, rows] = Object.entries(byDistrict)[0]!
    twice.programYears[py]![district] = [...rows, rows[0]!]
    twice.totalClubs += 1
    expect(check(CLOSED_PATH, plain(twice))).toMatch(/listed twice/)
  })
})

describe('checkObject — club-district history (#1782)', () => {
  const INDEX_PATH = 'config/club-district-history/index.json'
  const SHARD_PATH = 'config/club-district-history/77.json'
  // The fold of the recorded club-race stores (the identity-history
  // fixtures), exactly what build-identity-history.sh uploads.
  const STORES = path.resolve(__dirname, 'fixtures/identity-history/club-race')
  const artifact = foldClubDistrictHistory(
    readdirSync(STORES).map(
      py =>
        JSON.parse(
          readFileSync(path.join(STORES, py, 'first-reached.json'), 'utf-8')
        ) as ClubRaceStoreData
    )
  )
  const index = artifact.index
  const shard = artifact.shards['77']!

  it('the fixture is the six recorded shards', () => {
    expect(index.shards).toEqual(CLUB_SHARDS)
    expect(Object.keys(shard.clubs)).toContain('977')
  })

  it('passes the recorded index and shard', () => {
    expect(check(INDEX_PATH, plain(index))).toBeNull()
    expect(check(SHARD_PATH, plain(shard))).toBeNull()
  })

  it('fails an index or shard that breaks the shared-contracts schema', () => {
    expect(check(INDEX_PATH, plain({ ...index, granularity: 'day' }))).toMatch(
      /schema/
    )
    const broken = structuredClone(shard)
    broken.clubs['977']!.spans = []
    expect(check(SHARD_PATH, plain(broken))).toMatch(/schema/)
  })

  it('fails an index that folded nothing (no clubs or no shards)', () => {
    expect(check(INDEX_PATH, plain({ ...index, totalClubs: 0 }))).toMatch(
      /no clubs/
    )
    expect(check(INDEX_PATH, plain({ ...index, shards: [] }))).toMatch(
      /no clubs/
    )
  })

  it('fails an index naming a shard staging does not hold (it would dangle)', () => {
    const ctx = {
      ...CTX,
      clubHistoryShards: { staging: CLUB_SHARDS.slice(1), prod: [] },
    }
    expect(check(INDEX_PATH, plain(index), ctx)).toMatch(
      /names shard 02.*not in staging/
    )
  })

  it('fails an index that drops a shard prod already serves (a key never disappears)', () => {
    const ctx = {
      ...CTX,
      clubHistoryShards: { staging: CLUB_SHARDS, prod: [...CLUB_SHARDS, '50'] },
    }
    expect(check(INDEX_PATH, plain(index), ctx)).toMatch(/drops shard 50.*prod/)
  })

  it('fails a shard whose key does not match its path', () => {
    expect(check(SHARD_PATH, plain({ ...shard, shard: '76' }))).toMatch(
      /shard 76.*77\.json/
    )
  })

  it('fails a shard holding a club from another shard', () => {
    const moved = structuredClone(shard)
    moved.clubs['1234'] = moved.clubs['977']!
    expect(check(SHARD_PATH, plain(moved))).toMatch(/club 1234.*shard 34/)
  })

  it('fails an empty shard (the writer only writes shards with clubs)', () => {
    expect(check(SHARD_PATH, plain({ ...shard, clubs: {} }))).toMatch(
      /no clubs/
    )
  })
})

describe('checkLatestAgreesWithIndex', () => {
  it('passes when some district lists the latest date', () => {
    expect(
      checkLatestAgreesWithIndex(
        plain(latest('2026-10-08')),
        plain(snapshotIndex)
      )
    ).toBeNull()
  })

  it('fails when no district in the index lists the latest date', () => {
    expect(
      checkLatestAgreesWithIndex(
        plain(latest('2026-10-09')),
        plain(snapshotIndex)
      )
    ).toMatch(/2026-10-09/)
  })
})

describe('planContentChecks — bounded, change-driven sampling', () => {
  const meta = (name: string): GcsObjectMeta => ({ name, crc32c: 'x', size: 1 })

  it('checks every changed time-series district: metadata + newest program year', () => {
    const plan = planContentChecks(
      [
        meta('time-series/district_61/index-metadata.json'),
        meta('time-series/district_61/2025-2026.json'),
        meta('time-series/district_61/2026-2027.json'),
        meta('time-series/district_86/2026-2027.json'),
      ],
      { random: () => 0 }
    )
    const prodCompared = plan.checks
      .filter(c => c.compareWithProd)
      .map(c => c.path)
    expect(prodCompared.sort()).toEqual([
      'time-series/district_61/2026-2027.json',
      'time-series/district_86/2026-2027.json',
    ])
    expect(plan.checks.map(c => c.path)).toContain(
      'time-series/district_61/index-metadata.json'
    )
  })

  it('always checks latest and the snapshot index when either changed', () => {
    const plan = planContentChecks([meta('v1/latest.json')], {
      random: () => 0,
    })
    expect(plan.crossCheckLatest).toBe(true)
  })

  it('always checks the district-region history, never sampling it out', () => {
    const plan = planContentChecks(
      [
        ...Array.from({ length: 20 }, (_, i) =>
          meta(`snapshots/2026-10-08/district_${i + 100}.json`)
        ),
        meta('config/district-region-history.json'),
      ],
      { random: () => 0, caps: { generic: 0 } }
    )
    expect(plan.checks.map(c => c.path)).toEqual([
      'config/district-region-history.json',
    ])
  })

  it('always checks every changed charter cohort survival file (#2061)', () => {
    const files = ['61', '01', 'F'].map(
      d => `config/charter-cohort-survival/district_${d}.json`
    )
    const plan = planContentChecks(
      [meta('snapshots/2026-10-08/district_100.json'), ...files.map(meta)],
      { random: () => 0, caps: { generic: 0 } }
    )
    expect(plan.checks.map(c => c.path).sort()).toEqual([...files].sort())
  })

  it('always checks every changed region and world survival file (#1818)', () => {
    const files = [
      ...['01', '09', '14'].map(
        r => `config/charter-cohort-survival/region_${r}.json`
      ),
      'config/charter-cohort-survival/world.json',
    ]
    const plan = planContentChecks(
      [meta('snapshots/2026-10-08/district_100.json'), ...files.map(meta)],
      { random: () => 0, caps: { generic: 0 } }
    )
    expect(plan.checks.map(c => c.path).sort()).toEqual([...files].sort())
  })

  it('always checks the closed-club name index, never sampling it out (#2062)', () => {
    const plan = planContentChecks(
      [
        meta('snapshots/2026-10-08/district_100.json'),
        meta('config/closed-club-names.json'),
      ],
      { random: () => 0, caps: { generic: 0 } }
    )
    expect(plan.checks.map(c => c.path)).toEqual([
      'config/closed-club-names.json',
    ])
  })

  it('always checks the club-district history index and every changed shard', () => {
    const shards = Array.from(
      { length: 100 },
      (_, i) =>
        `config/club-district-history/${String(i).padStart(2, '0')}.json`
    )
    const plan = planContentChecks(
      [
        meta('snapshots/2026-10-08/district_100.json'),
        ...shards.map(meta),
        meta('config/club-district-history/index.json'),
      ],
      { random: () => 0, caps: { generic: 0 } }
    )
    expect(plan.checks.map(c => c.path).sort()).toEqual(
      [...shards, 'config/club-district-history/index.json'].sort()
    )
  })

  it('caps the generic sample, keeps D61, and skips non-JSON', () => {
    const changed = [
      meta('snapshots/2026-10-08/raw.csv'),
      meta('snapshots/2026-10-08/district_61.json'),
      ...Array.from({ length: 500 }, (_, i) =>
        meta(`snapshots/2026-10-08/district_${i + 100}.json`)
      ),
    ]
    const plan = planContentChecks(changed, {
      random: () => 0.5,
      caps: { generic: 50 },
    })
    expect(plan.checks).toHaveLength(50)
    expect(plan.checks.map(c => c.path)).toContain(
      'snapshots/2026-10-08/district_61.json'
    )
    expect(plan.notJson).toBe(1)
    expect(plan.sampledOut).toBe(451)
  })

  // #2486: a closing day writes ~94 revision files next to the month-end
  // files. They get their own small sample so they cannot displace the
  // month-end objects from the generic budget.
  describe('reconciliation revisions (#2486)', () => {
    const monthEnd = Array.from({ length: 150 }, (_, i) =>
      meta(`snapshots/2026-10-31/district_${i + 100}.json`)
    )
    const revisions = Array.from({ length: 94 }, (_, i) =>
      meta(`snapshots/2026-10-31/revisions/2026-11-02/district_${i + 100}.json`)
    )
    const isRevision = (path: string): boolean => path.includes('/revisions/')
    /** The default revision sample (`DEFAULT_CAPS.revisions`). */
    const REVISION_SAMPLE = 10

    it('classifies a revision district file as its own kind', () => {
      expect(
        classifyObject(
          'snapshots/2026-10-31/revisions/2026-11-02/district_61.json'
        )
      ).toBe('reconciliation-revision')
      expect(classifyObject('snapshots/2026-10-31/revisions/index.json')).toBe(
        'reconciliation-revision-index'
      )
      expect(
        classifyObject(
          'snapshots/2026-10-31/revisions/2026-11-02/all-districts-rankings.json'
        )
      ).toBe('reconciliation-revision-rankings')
      // The month-end district file itself keeps the generic kind.
      expect(classifyObject('snapshots/2026-10-31/district_61.json')).toBe(
        'json'
      )
    })

    it('keeps the month-end files at the full generic sample share', () => {
      const plan = planContentChecks([...monthEnd, ...revisions], {
        random: () => 0.5,
      })
      const monthEndChecked = plan.checks.filter(c => !isRevision(c.path))
      expect(monthEndChecked).toHaveLength(150)
    })

    it('samples revisions on their own small cap, D61 first', () => {
      const plan = planContentChecks(
        [
          ...revisions,
          meta('snapshots/2026-10-31/revisions/2026-11-02/district_61.json'),
        ],
        { random: () => 0.5 }
      )
      const revisionChecked = plan.checks.filter(c => isRevision(c.path))
      expect(revisionChecked).toHaveLength(REVISION_SAMPLE)
      expect(revisionChecked.map(c => c.path)).toContain(
        'snapshots/2026-10-31/revisions/2026-11-02/district_61.json'
      )
      expect(plan.sampledOut).toBe(95 - REVISION_SAMPLE)
    })

    // #2475 phase 3: one index and one rankings file per revision day, so
    // both are always read, whatever the sample caps.
    it('always checks a revision index and a revision rankings file', () => {
      const plan = planContentChecks(
        [...revisions, meta(REVISION_RANKINGS_PATH), meta(REVISION_INDEX_PATH)],
        { random: () => 0.5, caps: { generic: 0, revisions: 0 } }
      )
      expect(plan.checks.map(c => [c.path, c.kind])).toEqual([
        [REVISION_RANKINGS_PATH, 'reconciliation-revision-rankings'],
        [REVISION_INDEX_PATH, 'reconciliation-revision-index'],
      ])
    })
  })
})

describe('reconciliation revision index and rankings checks (#2475 phase 3)', () => {
  const revisionIndex = {
    schemaVersion: 1,
    monthEnd: '2026-10-31',
    dataMonth: '2026-10',
    revisions: [
      {
        asOf: '2026-11-02',
        collectedAt: '2026-11-02T13:05:00.000Z',
        closing: true,
        successfulDistricts: ['61', 'F'],
        rankings: true,
      },
    ],
    final: null,
  }
  const rankings = {
    metadata: {
      snapshotId: '2026-10-31',
      calculatedAt: '2026-11-02T13:05:00.000Z',
      schemaVersion: '1.0.0',
      calculationVersion: '1.0.0',
      rankingVersion: '2.0',
      sourceCsvDate: '2026-10-31',
      csvFetchedAt: '2026-11-02T13:05:00.000Z',
      totalDistricts: 1,
      fromCache: false,
    },
    rankings: [
      {
        districtId: 'F',
        districtName: 'F',
        region: '00',
        paidClubs: 100,
        paidClubBase: 98,
        clubGrowthPercent: 2.04,
        totalPayments: 3000,
        paymentBase: 2900,
        paymentGrowthPercent: 3.45,
        activeClubs: 101,
        distinguishedClubs: 10,
        selectDistinguished: 4,
        presidentsDistinguished: 2,
        distinguishedPercent: 9.9,
        clubsRank: 1,
        paymentsRank: 1,
        distinguishedRank: 1,
        aggregateScore: 3,
        overallRank: 1,
      },
    ],
  }

  it('passes a well-formed revision index', () => {
    expect(check(REVISION_INDEX_PATH, stored(revisionIndex))).toBeNull()
  })

  it('fails an index whose final is not a listed revision', () => {
    expect(
      check(
        REVISION_INDEX_PATH,
        stored({ ...revisionIndex, final: '2026-11-09' })
      )
    ).toMatch(/final/)
  })

  it('fails an index served under another month end', () => {
    expect(
      check('snapshots/2026-09-30/revisions/index.json', stored(revisionIndex))
    ).toMatch(/2026-10-31/)
  })

  it('passes a well-formed revision rankings file', () => {
    expect(check(REVISION_RANKINGS_PATH, stored(rankings))).toBeNull()
  })

  it('fails a revision rankings file that breaks the rankings contract', () => {
    expect(
      check(REVISION_RANKINGS_PATH, stored({ rankings: rankings.rankings }))
    ).toMatch(/metadata/)
  })

  it('fails a revision rankings file with no district', () => {
    expect(
      check(REVISION_RANKINGS_PATH, stored({ ...rankings, rankings: [] }))
    ).toMatch(/no district/)
  })
})

describe('evaluateContentGate', () => {
  it('promotes when every check passes', () => {
    const r = evaluateContentGate({
      changedCount: 3,
      results: [
        { path: PY_PATH, kind: 'time-series-program-year', failure: null },
      ],
    })
    expect(r.promote).toBe(true)
    expect(r.failures).toEqual([])
  })

  it('holds when any check fails', () => {
    const r = evaluateContentGate({
      changedCount: 3,
      results: [
        {
          path: PY_PATH,
          kind: 'time-series-program-year',
          failure: 'still gzip',
        },
        { path: META_PATH, kind: 'time-series-metadata', failure: null },
      ],
    })
    expect(r.promote).toBe(false)
    expect(r.failures).toEqual([{ path: PY_PATH, reason: 'still gzip' }])
  })

  it('holds (fails closed) when the gate itself could not run', () => {
    const r = evaluateContentGate({
      changedCount: 0,
      results: [],
      error: 'listing failed',
    })
    expect(r.promote).toBe(false)
    expect(r.reason).toMatch(/listing failed/)
  })

  it('promotes an empty change set (nothing to copy, nothing to check)', () => {
    expect(evaluateContentGate({ changedCount: 0, results: [] }).promote).toBe(
      true
    )
  })

  it('summary lists the objects checked and what was asserted', () => {
    const summary = buildContentGateSummary(
      evaluateContentGate({
        changedCount: 1,
        results: [
          { path: PY_PATH, kind: 'time-series-program-year', failure: null },
        ],
      })
    )
    expect(summary).toContain(PY_PATH)
    expect(summary).toMatch(/last point/i)
  })

  it('records the storage retries spent against the budget (#3269)', () => {
    const input = {
      changedCount: 0,
      results: [],
      retries: { spent: 3, budget: 57 },
    }
    const result = evaluateContentGate(input)
    expect(result).toMatchObject({ retries: { spent: 3, budget: 57 } })
    expect(buildContentGateSummary(result)).toMatch(
      /storage retries: 3 of 57 spent/i
    )
  })
})

// #2183: the 2026-10-19 incident shape. A shard row that lost its required
// `city` key (the strip dropped a city that scrubbed to nothing) fails the
// gate; the schema-correct `city: null` passes. Recorded builder output.
describe('clubs-by-region shard: a row missing its city (#2183)', () => {
  const recorded = JSON.parse(
    readFileSync(
      path.join(
        __dirname,
        '../../../packages/shared-contracts/src/__tests__/__fixtures__/recorded-clubs-by-region.json'
      ),
      'utf-8'
    )
  ) as { shards: Record<string, { clubs: Array<Record<string, unknown>> }> }
  const SHARD = 'snapshots/2026-10-16/clubs-by-region/12.json'

  it('passes the recorded shard', () => {
    expect(check(SHARD, plain(recorded.shards['12']))).toBeNull()
  })

  it('passes a row whose emptied city is null', () => {
    const shard = structuredClone(recorded.shards['12']!)
    shard.clubs[0]!['city'] = null
    expect(check(SHARD, plain(shard))).toBeNull()
  })

  it('fails a row whose city key was dropped', () => {
    const shard = structuredClone(recorded.shards['12']!)
    delete shard.clubs[0]!['city']
    expect(check(SHARD, plain(shard))).toMatch(/schema validation failed/)
  })
})
