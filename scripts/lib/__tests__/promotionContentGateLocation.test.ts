/**
 * The content gate refuses a free-text club `location` in files the run
 * wrote (#3472). Clubs type a contact person into TI's Location, and #3471
 * (#3460) stopped the collector writing it; this keeps a regression from
 * reaching the public CDN. The gate checks the objects this run promotes:
 * a check with `expectedSha256` is a run-manifest object, carried sidecars
 * included. Any non-empty location value, in any key casing at any depth,
 * is refused; an empty one leaks nothing and passes.
 *
 * The failure names the date, file and club id, and never the text.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import { recordRevision } from '../../../packages/collector-cli/src/services/RevisionStore.js'
import {
  checkObject,
  classifyObject,
  type CheckContext,
  type StoredObject,
} from '../promotionContentGate.js'

const CTX: CheckContext = {
  latestSnapshotDate: null,
  availableDates: [],
  clubHistoryShards: { staging: [], prod: [] },
}

// A synthetic name stands in for what a club types there.
const TEXT = 'Call Pat Example on site'

const plain = (value: unknown): StoredObject => ({
  bytes: Buffer.from(JSON.stringify(value)),
})

/** Check `value` as a run-manifest object (written this run) or not. */
function gate(p: string, value: unknown, written: boolean): string | null {
  const object = plain(value)
  const sha = createHash('sha256').update(object.bytes).digest('hex')
  return checkObject(
    {
      path: p,
      kind: classifyObject(p)!,
      ...(written ? { expectedSha256: sha } : {}),
    },
    object,
    null,
    CTX
  )
}

const SNAPSHOT = 'snapshots/2026-10-08/district_61.json'
const ANALYTICS = 'snapshots/2026-10-08/analytics/district_61_analytics.json'
const REPORTS = 'snapshots/2026-10-20/district_61_reports.json'

const snapshot = (club: Record<string, unknown>) => ({
  districtId: '61',
  data: { clubs: [{ clubId: '180' }, club] },
})
const analytics = (club: Record<string, unknown>) => ({
  metadata: {
    schemaVersion: '1.0.0',
    computedAt: '2026-10-09T12:00:00.000Z',
    snapshotDate: '2026-10-08',
    districtId: '61',
  },
  data: { districtId: '61', allClubs: [{ clubId: '180' }, club] },
})

const recorded = (): {
  sections: Record<string, { records: Array<Record<string, unknown>> }>
} =>
  JSON.parse(
    readFileSync(
      path.join(
        process.cwd(),
        'scripts/lib/__tests__/fixtures/district-reports/district_61_reports.json'
      ),
      'utf-8'
    )
  )

describe('checkObject — no free-text location in files written this run (#3472)', () => {
  it('holds a snapshot whose clubs[] carry a location, naming date, file and club', () => {
    const failure = gate(
      SNAPSHOT,
      snapshot({ clubId: '1234', location: TEXT }),
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('2026-10-08')
    expect(failure).toContain('district_61.json')
    expect(failure).toContain('1234')
    expect(failure).not.toContain('Pat')
    expect(failure).not.toContain(TEXT)
  })

  it('passes a clubs[] row whose location is empty: it leaks nothing', () => {
    expect(
      gate(SNAPSHOT, snapshot({ clubId: '1234', location: '' }), true)
    ).toBeNull()
    expect(
      gate(SNAPSHOT, snapshot({ clubId: '1234', location: '  ' }), true)
    ).toBeNull()
  })

  it.each(['Location', 'LOCATION', 'location'])(
    'holds a non-empty %s key in any casing',
    key => {
      const failure = gate(
        SNAPSHOT,
        snapshot({ clubId: '1234', [key]: TEXT }),
        true
      )
      expect(failure).toMatch(/#3472/)
      expect(failure).toContain('1234')
      expect(failure).not.toContain('Pat')
    }
  )

  it('holds a nested address.location and a meetingSchedule[].location', () => {
    const a = gate(
      SNAPSHOT,
      snapshot({ clubId: '1234', address: { city: 'X', location: TEXT } }),
      true
    )
    expect(a).toMatch(/#3472/)
    expect(a).toContain('1234')
    expect(a).not.toContain('Pat')
    const b = gate(
      SNAPSHOT,
      snapshot({ clubId: '1234', meetingSchedule: [{ location: TEXT }] }),
      true
    )
    expect(b).toMatch(/#3472/)
    expect(b).not.toContain('Pat')
  })

  it('holds a location in prospectiveClubs[] and clubPerformance[]', () => {
    const prospective = {
      districtId: '61',
      data: { clubs: [], prospectiveClubs: [{ clubId: '88', Location: TEXT }] },
    }
    const f1 = gate(SNAPSHOT, prospective, true)
    expect(f1).toMatch(/#3472/)
    expect(f1).toContain('88')
    expect(f1).not.toContain('Pat')
    const perf = {
      districtId: '61',
      data: {
        clubPerformance: [{ 'Club Number': '00000180', location: TEXT }],
      },
    }
    const f2 = gate(SNAPSHOT, perf, true)
    expect(f2).toMatch(/#3472/)
    expect(f2).toContain('00000180')
    expect(f2).not.toContain('Pat')
  })

  it('holds a location in an analytics vulnerableClubs[] row', () => {
    const value = {
      ...analytics({ clubId: '2' }),
      data: {
        districtId: '61',
        allClubs: [{ clubId: '2' }],
        vulnerableClubs: [{ clubId: '77', location: TEXT }],
      },
    }
    const failure = gate(ANALYTICS, value, true)
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('77')
    expect(failure).not.toContain('Pat')
  })

  it('holds an analytics file whose allClubs[] carry a location', () => {
    const failure = gate(
      ANALYTICS,
      analytics({ clubId: '1234', location: TEXT }),
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('district_61_analytics.json')
    expect(failure).toContain('1234')
    expect(failure).not.toContain('Pat')
  })

  it('holds a reports sidecar with a non-empty location, never printing it', () => {
    const v = recorded()
    const record = v.sections['aprilDuesRenewal']!.records[0]!
    record['location'] = TEXT
    const failure = gate(REPORTS, v, true)
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('2026-10-20')
    expect(failure).toContain('district_61_reports.json')
    expect(failure).toContain(String(record['club']))
    expect(failure).not.toContain('Pat')
  })

  it('passes a reports sidecar whose location is the empty string', () => {
    const v = recorded()
    for (const s of Object.values(v.sections)) {
      for (const r of s.records ?? []) if ('location' in r) r['location'] = ''
    }
    expect(gate(REPORTS, v, true)).toBeNull()
  })

  it('holds a location in a clubs-by-region shard', () => {
    const failure = gate(
      'snapshots/2026-10-08/clubs-by-region/05.json',
      { rows: [{ clubId: '5', location: TEXT }] },
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).not.toContain('Pat')
  })

  it('names the club id of a clubs-by-region hit, whose id field is `id`', () => {
    const failure = gate(
      'snapshots/2026-10-08/clubs-by-region/05.json',
      { clubs: [{ id: '4321', location: TEXT }] },
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('club 4321')
    expect(failure).not.toContain('Pat')
  })

  it.each([
    ['an array', ['TEST-LOCATION']],
    ['an object', { text: 'TEST-LOCATION' }],
    ['a number', 42],
    ['a boolean', true],
  ])('refuses a non-string location (%s) in an analytics row', (_, bad) => {
    const failure = gate(
      ANALYTICS,
      analytics({ clubId: '1234', location: bad }),
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('1234')
    expect(failure).toContain('allClubs[1].location')
    expect(failure).not.toContain('TEST-LOCATION')
    expect(failure).not.toContain('42')
  })

  it('refuses a non-string location in a snapshot clubPerformance row', () => {
    const failure = gate(
      SNAPSHOT,
      {
        districtId: '61',
        data: {
          clubPerformance: [{ 'Club Number': '00000180', Location: 42 }],
        },
      },
      true
    )
    expect(failure).toMatch(/#3472/)
    expect(failure).toContain('00000180')
  })

  it('passes a null location: it leaks nothing', () => {
    expect(
      gate(ANALYTICS, analytics({ clubId: '1234', location: null }), true)
    ).toBeNull()
  })

  it('passes clubs[] and allClubs[] with no location key', () => {
    expect(gate(SNAPSHOT, snapshot({ clubId: '2' }), true)).toBeNull()
    expect(gate(ANALYTICS, analytics({ clubId: '2' }), true)).toBeNull()
  })

  it('does not check an object the run did not promote', () => {
    expect(
      gate(SNAPSHOT, snapshot({ clubId: '2', location: TEXT }), false)
    ).toBeNull()
    expect(
      gate(ANALYTICS, analytics({ clubId: '2', location: TEXT }), false)
    ).toBeNull()
    const v = recorded()
    v.sections['aprilDuesRenewal']!.records[0]!['location'] = TEXT
    expect(gate(REPORTS, v, false)).toBeNull()
  })
})

describe('checkObject — no coordinates finer than 3 decimals (#3593)', () => {
  const at = (lat: number) =>
    snapshot({ clubId: '1234', coordinates: { lat, lng: -20.543 } })

  it('holds a written file with a finer point, naming the club, not the point', () => {
    const failure = gate(SNAPSHOT, at(10.12345), true)
    expect(failure).toContain('1234')
    expect(failure).toContain('#3593')
    expect(failure).not.toContain('10.12345')
  })

  it('passes a rounded point, and a finer one this run did not write', () => {
    expect(gate(SNAPSHOT, at(10.123), true)).toBeNull()
    expect(gate(SNAPSHOT, at(10.12345), false)).toBeNull()
  })

  it('holds a clubs-by-region row and a world-points tuple', () => {
    const shard = 'snapshots/2026-10-08/clubs-by-region/1.json'
    const points = 'snapshots/2026-10-08/clubs-by-region/world-points.json'
    expect(
      gate(shard, { clubs: [{ id: '9', lat: 10.123, lng: 1.23456 }] }, true)
    ).toContain('#3593')
    expect(
      gate(points, { points: [['9', 10.12345, 1, '61', 'thriving']] }, true)
    ).toContain('#3593')
    expect(
      gate(points, { points: [['9', 10, 1.23456, '61', 'thriving']] }, true)
    ).toContain('#3593')
  })
})

describe('checkObject — no club street in files written this run (#3593)', () => {
  const STREET = '12-345 Example St'
  const club = (address: Record<string, unknown>) => ({
    clubId: '1234',
    address,
  })

  it.each([
    [SNAPSHOT, snapshot(club({ street: STREET, city: 'Ottawa' }))],
    [
      SNAPSHOT,
      {
        districtId: '61',
        data: { clubPerformance: [club({ Street: STREET })] },
      },
    ],
    [ANALYTICS, analytics(club({ street: STREET }))],
    // Revision 0 is a byte copy of a month-end file, however old.
    [
      'snapshots/2026-09-30/revisions/2026-10-05/district_61.json',
      snapshot(club({ street: STREET })),
    ],
  ])('holds a street in %s, naming the club and not the text', (p, value) => {
    const failure = gate(p, value, true)
    expect(failure).toMatch(/#3593/)
    expect(failure).toContain('1234')
    expect(failure).not.toContain('Example')
  })

  it('passes a blank street, and an address without one', () => {
    for (const address of [{ street: ' ', city: 'Ottawa' }, { city: 'X' }]) {
      expect(gate(SNAPSHOT, snapshot(club(address)), true)).toBeNull()
    }
  })

  it('leaves sampled objects this run did not write alone', () => {
    expect(gate(SNAPSHOT, snapshot(club({ street: STREET })), false)).toBeNull()
  })
})

describe('a month-end close over an older month end is not held (#3593)', () => {
  it('passes revision 0 taken from a district file that has a street', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-revision-'))
    const write = (dir: string, meta: object, body: unknown) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'metadata.json'),
        JSON.stringify({
          createdAt: '2026-11-30T13:00:00.000Z',
          dataAsOfDate: '2026-11-30',
          successfulDistricts: ['61'],
          ...meta,
        })
      )
      fs.writeFileSync(path.join(dir, 'district_61.json'), JSON.stringify(body))
    }
    try {
      const prior = path.join(tmp, 'prior')
      write(
        prior,
        {},
        snapshot({ clubId: '1234', address: { street: '12 Example St' } })
      )
      write(
        path.join(tmp, 'snapshots', '2026-11-30'),
        { isClosingPeriodData: true, collectionDate: '2026-12-01' },
        snapshot({ clubId: '1234' })
      )
      await recordRevision({
        snapshotsDir: path.join(tmp, 'snapshots'),
        date: '2026-11-30',
        asOf: '2026-12-01',
        priorSnapshotDir: prior,
      })

      const rel = 'snapshots/2026-11-30/revisions/2026-11-30/district_61.json'
      const zero = JSON.parse(
        fs.readFileSync(path.join(tmp, rel), 'utf-8')
      ) as unknown
      expect(gate(rel, zero, true)).toBeNull()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('a month-end close over a precise month end is not held (#3593)', () => {
  it('passes revision 0 taken from a district file with long coordinates', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-revision-point-'))
    const write = (dir: string, meta: object, body: unknown) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'metadata.json'),
        JSON.stringify({
          createdAt: '2026-11-30T13:00:00.000Z',
          dataAsOfDate: '2026-11-30',
          successfulDistricts: ['61'],
          ...meta,
        })
      )
      fs.writeFileSync(path.join(dir, 'district_61.json'), JSON.stringify(body))
    }
    try {
      const prior = path.join(tmp, 'prior')
      write(
        prior,
        {},
        snapshot({
          clubId: '1234',
          coordinates: { lat: 10.12345, lng: -20.54321 },
        })
      )
      write(
        path.join(tmp, 'snapshots', '2026-11-30'),
        { isClosingPeriodData: true, collectionDate: '2026-12-01' },
        snapshot({ clubId: '1234' })
      )
      await recordRevision({
        snapshotsDir: path.join(tmp, 'snapshots'),
        date: '2026-11-30',
        asOf: '2026-12-01',
        priorSnapshotDir: prior,
      })

      const rel = 'snapshots/2026-11-30/revisions/2026-11-30/district_61.json'
      const zero = JSON.parse(
        fs.readFileSync(path.join(tmp, rel), 'utf-8')
      ) as unknown
      expect(gate(rel, zero, true)).toBeNull()
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})
