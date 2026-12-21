/**
 * #3460: the read-only census of published club `location` text.
 *
 * The census reports counts and object paths only. These tests feed it
 * fixtures whose `location` and `address.street` values carry a sentinel, and
 * prove the sentinel reaches none of its outputs: the summary JSON, the step
 * summary markdown, the per-date CSV, the object list, or a log line (the
 * parse-error path included, since JSON.parse quotes the input it rejects).
 */

import { describe, it, expect } from 'vitest'
import { gzipSync } from 'node:zlib'
import {
  countKeys,
  familyOf,
  runCensus,
  type CensusObject,
} from '../locationCensus.js'

const SENTINEL = 'SENTINEL-3460-Hall-of-Jane-Doe'
// No digit, so the no-house-number heuristic counts it.
const STREET_SENTINEL = 'SENTINEL-Back-Room-at-Joes'

const district = {
  districtId: '61',
  data: {
    clubs: [
      {
        clubId: '1',
        location: `${SENTINEL} 1`,
        address: { street: `12 ${STREET_SENTINEL}`, city: 'Ottawa' },
      },
      {
        clubId: '2',
        location: `${SENTINEL} 2`,
        address: { street: STREET_SENTINEL },
      },
      { clubId: '3', location: '' },
      { clubId: '4' },
    ],
    clubPerformance: [
      { 'Club Number': '1', address: { street: `12 ${STREET_SENTINEL}` } },
    ],
  },
}

const analytics = {
  data: {
    allClubs: [
      { clubId: '1', location: SENTINEL, address: { street: '' } },
      { clubId: '2', location: '   ' },
    ],
  },
}

const reports = {
  sections: {
    aprilDuesRenewal: { records: [{ club: '1', location: SENTINEL }] },
    octoberDuesRenewal: { records: [{ club: '1', location: '' }] },
    educationAchievements: {
      records: [
        { club: '1', location: SENTINEL },
        { club: '2', location: SENTINEL },
      ],
    },
    prospectiveClubs: { records: [{ name: 'x', location: '' }] },
  },
}

const clean = { data: { clubs: [{ clubId: '1' }] } }

const obj = (name: string, body: unknown, gzip = false): CensusObject => {
  const raw = Buffer.from(
    typeof body === 'string' ? body : JSON.stringify(body)
  )
  const bytes = gzip ? gzipSync(raw) : raw
  return { name, size: bytes.length, read: async () => bytes }
}

const FIXTURE: CensusObject[] = [
  obj('snapshots/2026-10-11/district_61.json', district, true),
  obj('snapshots/2026-10-12/district_61.json', district),
  obj('snapshots/2026-11-30/district_61.json', clean),
  obj('snapshots/2026-10-11/analytics/district_61_analytics.json', analytics),
  obj('snapshots/2019-06-30/district_61_reports.json', reports, true),
  obj('snapshots/2026-10-31/revisions/2026-11-04/district_61.json', district),
  // Malformed: JSON.parse quotes the start of this text in its message
  // (`Unexpected token 'S', "SENTINEL-3"... is not valid JSON`).
  obj(
    'snapshots/2026-10-13/district_61.json',
    `${SENTINEL} {"data":{"clubs":[{"location":"${SENTINEL}"}]}}`
  ),
  // Out of scope in targeted runs.
  obj(
    'snapshots/2026-10-11/analytics/district_61_performance-targets.json',
    analytics
  ),
  obj('time-series/district_61/2026-2027.json', district),
]

async function runFixture(
  scope: 'targeted' | 'all' = 'targeted',
  range: { from?: string; to?: string } = {}
) {
  const logs: string[] = []
  const result = await runCensus(FIXTURE, {
    bucket: 'toast-stats-data-staging',
    scope,
    from: range.from ?? null,
    to: range.to ?? null,
    concurrency: 3,
    log: line => logs.push(line),
  })
  return { result, logs }
}

describe('familyOf (#3460)', () => {
  it('sorts the club-row families under a date and under revisions', () => {
    expect(familyOf('snapshots/2026-10-11/district_61.json', 'targeted')).toBe(
      'snapshot:district'
    )
    expect(familyOf('snapshots/2026-10-11/district_F.json', 'targeted')).toBe(
      'snapshot:district'
    )
    expect(
      familyOf('snapshots/2017-06-30/district_61_reports.json', 'targeted')
    ).toBe('snapshot:reports')
    expect(
      familyOf(
        'snapshots/2026-10-11/analytics/district_61_analytics.json',
        'targeted'
      )
    ).toBe('snapshot:analytics')
    expect(
      familyOf(
        'snapshots/2026-10-31/revisions/2026-11-04/district_61.json',
        'targeted'
      )
    ).toBe('revisions:district')
  })

  it('leaves other files out of a targeted run and counts them in an all run', () => {
    const other =
      'snapshots/2026-10-11/analytics/district_61_performance-targets.json'
    expect(familyOf(other, 'targeted')).toBeNull()
    expect(familyOf(other, 'all')).toBe('snapshot:other')
    expect(familyOf('time-series/district_61/2026-2027.json', 'all')).toBeNull()
    expect(familyOf('snapshots/2026-10-11/manifest.txt', 'all')).toBeNull()
  })
})

describe('familyOf names the families the street rewrite needs (#3593)', () => {
  const RETIRED = [
    'club-trends-index',
    'membership',
    'membership-analytics',
    'leadership-insights',
    'distinguished-analytics',
    'year-over-year',
  ]

  it.each(RETIRED)('names the retired %s files in an all run', type => {
    const name = `snapshots/2026-10-11/analytics/district_61_${type}.json`
    expect(familyOf(name, 'all')).toBe(`snapshot:${type}-legacy`)
    expect(familyOf(name, 'targeted')).toBeNull()
  })

  it('names the clubs-by-region files, which hold coordinates', () => {
    for (const file of ['07', 'world', 'world-points']) {
      const name = `snapshots/2026-10-11/clubs-by-region/${file}.json`
      expect(familyOf(name, 'all')).toBe('snapshot:clubs-by-region')
      expect(familyOf(name, 'targeted')).toBeNull()
    }
  })
})

describe('countKeys (#3460)', () => {
  it('counts location keys, non-empty ones, and address.street as numbers', () => {
    expect(countKeys(district)).toEqual({
      location: 3,
      locationNonEmpty: 2,
      street: 3,
      streetNonEmpty: 3,
      streetNoDigit: 1,
      coordinates: 0,
      coordinatesOver3dp: 0,
      unrecognisedStreet: 0,
      unrecognisedCoordinate: 0,
    })
    expect(countKeys(reports).locationNonEmpty).toBe(3)
    expect(countKeys(analytics)).toMatchObject({
      location: 2,
      locationNonEmpty: 1,
      street: 1,
      streetNonEmpty: 0,
    })
  })

  it('does not count a street key outside an address', () => {
    expect(countKeys({ street: 'x', a: { street: 'y' } }).street).toBe(0)
  })
})

describe('countKeys counts precise coordinates (#3593)', () => {
  it('counts a coordinate pair with more than 3 decimals on either value', () => {
    const c = countKeys({
      data: {
        clubs: [
          { coordinates: { lat: 45.12345, lng: -75.5 } },
          { coordinates: { lat: 45.5, lng: -75.1234 } },
          { coordinates: { lat: 45.123, lng: -75.699 } },
          { coordinates: { lat: 45, lng: -75 } },
        ],
      },
    })
    expect(c).toMatchObject({ coordinates: 4, coordinatesOver3dp: 2 })
  })

  it('counts flat lat/lng rows and world-point tuples', () => {
    const c = countKeys({
      clubs: [
        { lat: 45.12345, lng: -75.5 },
        { lat: null, lng: null },
      ],
      points: [
        ['1', 45.12345, -75.69999, '61', 't'],
        ['2', 45.1, -75.6, '61', 't'],
      ],
    })
    expect(c).toMatchObject({ coordinates: 3, coordinatesOver3dp: 2 })
  })
})

describe('runCensus counts street and coordinates per family (#3593)', () => {
  const row = {
    address: { street: STREET_SENTINEL },
    coordinates: { lat: 45.123456, lng: -75.654321 },
  }
  const objects: CensusObject[] = [
    obj(
      'snapshots/2026-10-11/analytics/district_61_club-trends-index.json',
      { data: { a: row, b: row } },
      true
    ),
    obj('snapshots/2026-10-12/analytics/district_61_club-trends-index.json', {
      data: { a: { coordinates: { lat: 45.1, lng: -75.6 } } },
    }),
  ]
  const run = async () => {
    const logs: string[] = []
    const result = await runCensus(objects, {
      bucket: 'toast-stats-data-ca',
      scope: 'all',
      from: null,
      to: null,
      concurrency: 2,
      log: line => logs.push(line),
    })
    return { result, logs }
  }

  it('gives objects and rows for both', async () => {
    const { result } = await run()
    expect(
      result.summary.families['snapshot:club-trends-index-legacy']
    ).toMatchObject({
      objects: 2,
      objectsWithStreet: 1,
      streetNonEmpty: 2,
      objectsWithCoordinatesOver3dp: 1,
      coordinates: 3,
      coordinatesOver3dp: 2,
    })
  })

  it('shows them in the step summary, without a value', async () => {
    const { result, logs } = await run()
    expect(result.markdown).toContain(
      '| snapshot:club-trends-index-legacy | 1 | 2 | 1 | 3 | 2 |'
    )
    const outputs = [
      JSON.stringify(result.summary),
      result.markdown,
      result.perDateCsv,
      result.objectsCsv,
      ...logs,
    ].join('\n')
    expect(outputs).not.toContain('SENTINEL')
    expect(outputs).not.toContain('45.12')
  })
})

describe('countKeys reports shapes it does not recognise (#3593)', () => {
  const street = (v: unknown) => countKeys(v).unrecognisedStreet
  const coordinate = (v: unknown) => countKeys(v).unrecognisedCoordinate

  it.each([
    ['Address.Street', { Address: { Street: 'x' } }],
    ['street beside a flat address', { address: 'Ottawa', street: 'x' }],
    ['a flat address string', { address: '12 Example' }],
    ['a street that is not text', { address: { street: ['x'] } }],
    ['addressLine1', { addressLine1: 'x' }],
  ])('counts %s as an unrecognised street', (_label, value) => {
    expect(street(value)).toBeGreaterThan(0)
    expect(countKeys(value).streetNonEmpty).toBe(0)
  })

  it.each([
    ['numeric strings', { coordinates: { lat: '45.12345', lng: '-75.5' } }],
    ['latitude/longitude', { latitude: 45.12345, longitude: -75.5 }],
    ['Latitude/Longitude', { Coordinates: { Latitude: 45, Longitude: -75 } }],
    ['one null', { lat: 45.12345, lng: null }],
    ['a lone lng', { lng: -75.5 }],
    ['an array pair', { coordinates: [45.12345, -75.5] }],
    ['a text pair', { coords: '45.12345,-75.5' }],
    ['a text world point', { points: [['1', '45.1', '-75.5', '61', 't']] }],
  ])('counts %s as an unrecognised coordinate', (_label, value) => {
    expect(coordinate(value)).toBeGreaterThan(0)
    expect(countKeys(value).coordinates).toBe(0)
  })

  it('counts none for the shapes it reads, or for empty ones', () => {
    const value = {
      a: {
        address: { street: 'x', city: 'y' },
        coordinates: { lat: 1, lng: 2 },
      },
      b: { address: { street: '' }, lat: null, lng: null },
      c: { address: {}, coordinates: null, street: null },
      points: [['1', 45.1, -75.5, '61', 't']],
    }
    expect(countKeys(value)).toMatchObject({
      unrecognisedStreet: 0,
      unrecognisedCoordinate: 0,
    })
  })
})

describe('runCensus reports what a zero rests on (#3593)', () => {
  const A = 'snapshots/2026-10-11/district_61.json'
  const B = 'snapshots/2026-10-11/clubs-by-region/07.json'
  const C =
    'snapshots/2026-10-12/analytics/district_61_performance-targets.json'
  const D = 'snapshots/2026-10-12/analytics/district_61_membership.json'
  const objects: CensusObject[] = [
    obj(A, { clubs: [{ coordinates: { lat: 45.12345, lng: -75.5 } }] }),
    obj(B, { clubs: [{ lat: 45.1, lng: -75.5 }] }),
    obj(C, { a: { address: { street: STREET_SENTINEL } } }),
    obj(D, { a: { Address: { Street: STREET_SENTINEL }, latitude: 45.12345 } }),
    obj('snapshots/2026-10-11/notes.txt', STREET_SENTINEL),
    obj('snapshots/2026-10-11/district_61.json.bak', STREET_SENTINEL),
    obj('snapshots/latest.json', district),
    obj('snapshots/2030-01-01/notes.txt', STREET_SENTINEL),
  ]
  const run = () =>
    runCensus(objects, {
      bucket: 'toast-stats-data-ca',
      scope: 'all',
      from: null,
      to: '2026-12-31',
      concurrency: 1,
      log: () => {},
    })

  it('shows unrecognised keys per family', async () => {
    const result = await run()
    expect(result.summary.families['snapshot:membership-legacy']).toMatchObject(
      { unrecognisedStreet: 1, unrecognisedCoordinate: 1 }
    )
    expect(result.markdown).toContain(
      '| snapshot:membership-legacy | 0 | 0 | 0 | 0 | 0 | 1 | 1 |'
    )
  })

  it('keeps files with coordinates and no street in the per-date CSV', async () => {
    const { perDateCsv } = await run()
    expect(perDateCsv.trim().split('\n')).toEqual([
      'date,family,objectsWithLocation,locationRows,objectsWithStreet,streetRows,objectsWithCoordinates,coordinatePairs,objectsWithCoordinatesOver3dp,coordinatePairsOver3dp,unrecognisedStreetKeys,unrecognisedCoordinateKeys',
      '2026-10-11,snapshot:clubs-by-region,0,0,0,0,1,1,0,0,0,0',
      '2026-10-11,snapshot:district,0,0,0,0,1,1,1,1,0,0',
      '2026-10-12,snapshot:membership-legacy,0,0,0,0,0,0,0,0,1,1',
      '2026-10-12,snapshot:other,0,0,1,1,0,0,0,0,0,0',
    ])
  })

  it('lists the path of every object holding a street or coordinate', async () => {
    const { objectsCsv } = await run()
    expect(objectsCsv.trim().split('\n')).toEqual([
      'path,family,locationRows,streetRows,coordinatePairs,coordinatePairsOver3dp,unrecognisedStreetKeys,unrecognisedCoordinateKeys',
      `${B},snapshot:clubs-by-region,0,0,1,0,0,0`,
      `${A},snapshot:district,0,0,1,1,0,0`,
      `${D},snapshot:membership-legacy,0,0,0,0,1,1`,
      `${C},snapshot:other,0,1,0,0,0,0`,
    ])
  })

  it('counts the names it skipped, without printing them or a value', async () => {
    const result = await run()
    expect(result.summary.skipped).toEqual({ notJson: 2, undated: 1 })
    expect(result.markdown).toContain(
      'Skipped under snapshots/: 2 not .json, 1 without a date.'
    )
    const outputs = [
      JSON.stringify(result.summary),
      result.markdown,
      result.perDateCsv,
      result.objectsCsv,
    ].join('\n')
    expect(outputs).not.toMatch(/SENTINEL|45\.12|latest\.json|notes\.txt/)
  })
})

describe('runCensus (#3460)', () => {
  it('counts files and rows with non-empty location per family', async () => {
    const { result } = await runFixture()
    const f = result.summary.families
    expect(f['snapshot:district']).toMatchObject({
      objects: 4,
      objectsWithLocationNonEmpty: 2,
      locationNonEmpty: 4,
      errors: 1,
    })
    expect(f['snapshot:analytics']).toMatchObject({
      objects: 1,
      objectsWithLocationNonEmpty: 1,
      locationNonEmpty: 1,
    })
    expect(f['snapshot:reports']).toMatchObject({
      objects: 1,
      objectsWithLocationNonEmpty: 1,
      locationNonEmpty: 3,
    })
    expect(f['revisions:district']).toMatchObject({
      objects: 1,
      locationNonEmpty: 2,
    })
    expect(result.summary.errors).toBe(1)
    expect(result.summary.objectsInScope).toBe(7)
  })

  it('gives the date range of non-empty location per family', async () => {
    const { result } = await runFixture()
    expect(result.summary.families['snapshot:district']).toMatchObject({
      firstDateWithLocation: '2026-10-11',
      lastDateWithLocation: '2026-10-12',
    })
    expect(result.summary.families['snapshot:reports']).toMatchObject({
      firstDateWithLocation: '2019-06-30',
      lastDateWithLocation: '2019-06-30',
    })
  })

  it('lists the paths of objects that carry non-empty location, with row counts', async () => {
    const { result } = await runFixture()
    expect(result.objectsCsv.trim().split('\n')).toEqual([
      'path,family,locationRows,streetRows,coordinatePairs,coordinatePairsOver3dp,unrecognisedStreetKeys,unrecognisedCoordinateKeys',
      'snapshots/2019-06-30/district_61_reports.json,snapshot:reports,3,0,0,0,0,0',
      'snapshots/2026-10-11/analytics/district_61_analytics.json,snapshot:analytics,1,0,0,0,0,0',
      'snapshots/2026-10-11/district_61.json,snapshot:district,2,3,0,0,0,0',
      'snapshots/2026-10-12/district_61.json,snapshot:district,2,3,0,0,0,0',
      'snapshots/2026-10-31/revisions/2026-11-04/district_61.json,revisions:district,2,3,0,0,0,0',
    ])
  })

  it('writes a per-date CSV of counts', async () => {
    const { result } = await runFixture()
    expect(result.perDateCsv.split('\n')[0]).toBe(
      'date,family,objectsWithLocation,locationRows,objectsWithStreet,streetRows,objectsWithCoordinates,coordinatePairs,objectsWithCoordinatesOver3dp,coordinatePairsOver3dp,unrecognisedStreetKeys,unrecognisedCoordinateKeys'
    )
    expect(result.perDateCsv).toContain('2026-10-11,snapshot:district,1,2,1,3')
  })

  it('honours the from/to window on the snapshot date', async () => {
    const { result } = await runFixture('targeted', {
      from: '2026-10-12',
      to: '2026-10-31',
    })
    expect(result.summary.objectsInScope).toBe(3)
    expect(result.summary.families['snapshot:reports']).toBeUndefined()
  })

  it('reads the other snapshot files in an all run', async () => {
    const { result } = await runFixture('all')
    expect(result.summary.families['snapshot:other']).toMatchObject({
      objects: 1,
      locationNonEmpty: 1,
    })
  })

  it('names a failed object by path, without the error text', async () => {
    const { logs } = await runFixture()
    const failed = logs.filter(l => l.includes('2026-10-13'))
    expect(failed).toHaveLength(1)
    expect(failed[0]).toMatch(/SyntaxError/)
  })
})

describe('runCensus never outputs a location or street value (#3460)', () => {
  it.each(['targeted', 'all'] as const)(
    'keeps the sentinel out of every output and log line (%s)',
    async scope => {
      const { result, logs } = await runFixture(scope)
      const outputs = [
        JSON.stringify(result.summary),
        result.markdown,
        result.perDateCsv,
        result.objectsCsv,
        ...logs,
      ]
      for (const text of outputs) {
        expect(text).not.toContain('SENTINEL')
        expect(text).not.toContain('Jane-Doe')
        expect(text).not.toContain('Joes')
      }
    }
  )

  it('still produces the outputs it checks (the test above is not vacuous)', async () => {
    const { result, logs } = await runFixture()
    expect(result.markdown).toMatch(/snapshot:district/)
    expect(result.objectsCsv.split('\n').length).toBeGreaterThan(2)
    expect(logs.length).toBeGreaterThan(0)
  })
})
