/**
 * Rules for the published `club-standing.json` (#3595): the figures and
 * ranks the club page shows, for every club worldwide, from the same
 * functions, and nothing else about the club.
 */

import { describe, it, expect } from 'vitest'
import {
  ClubStandingSchema,
  type ClubRaceStoreData,
  type DistrictRanking,
  type ScrapedRecord,
} from '@taverns-red/shared-contracts'
import type { ClubStatistics } from '../interfaces.js'
import { buildClubStanding } from './clubStandingFile.js'
import { buildGlobalClubRace } from './globalClubRace.js'
import {
  buildLocalStanding,
  formatSpreadStanding,
  spreadStanding,
  STANDING_MEASURES,
  type StandingMeasure,
} from './clubStanding.js'

const DATE = '2026-09-11'
const GENERATED_AT = '2026-09-12T10:00:00.000Z'

const ranking = (districtId: string): DistrictRanking =>
  ({ districtId, region: '07' }) as DistrictRanking

function club(overrides: Partial<ClubStatistics>): ClubStatistics {
  return {
    clubId: '1',
    clubName: 'A Club',
    divisionId: 'A',
    areaId: '01',
    membershipCount: 20,
    paymentsCount: 0,
    dcpGoals: 0,
    status: 'Active',
    divisionName: 'Division A',
    areaName: 'Area 01',
    octoberRenewals: 0,
    aprilRenewals: 0,
    newMembers: 0,
    membershipBase: 20,
    ...overrides,
  }
}

const levels = (clubId: string, total: number): ScrapedRecord => ({
  'Club Number': clubId,
  'Level 1s': total,
  'Level 2s': 0,
  'Add. Level 2s': 0,
  'Level 3s': 0,
  'Level 4s, Path Completions, or DTM Awards': 0,
  'Add. Level 4s, Path Completions, or DTM award': 0,
})

const D61 = [
  club({ clubId: '00000001', clubName: 'Limestone', membershipCount: 20 }),
  club({ clubId: '2', clubName: 'Second', membershipCount: 18 }),
  club({ clubId: '3', clubName: 'Third', areaId: '02', membershipCount: 25 }),
  club({
    clubId: '4',
    clubName: 'Fourth',
    divisionId: 'B',
    divisionName: 'Division B',
    membershipCount: 30,
  }),
  // Chartered this year: no base, so no membership-kept figure.
  club({
    clubId: '5',
    clubName: 'Newest',
    membershipCount: 9,
    membershipBase: 0,
  }),
  // No division or area: ranked only in its district.
  club({
    clubId: '6',
    clubName: 'Unassigned',
    divisionId: '',
    areaId: '',
    divisionName: '',
    areaName: '',
    membershipCount: 20,
    address: {
      street: '1 Secret Street',
      city: 'Kingston',
      postalCode: 'K7L 1A1',
    },
    website: 'https://example.org/secret-club',
    location: 'Back room of the Secret Inn',
    coordinates: { lat: 44.2, lng: -76.5 },
  }),
]
const D61_ROWS = [
  levels('1', 3),
  levels('2', 9),
  levels('3', 1),
  { ...levels('5', 3), 'Mem. Base': '0' },
  levels('6', 2),
]
const D7 = [
  club({ clubId: '70', clubName: 'Seventy', membershipCount: 12 }),
  club({ clubId: '71', clubName: 'Seventy-one', membershipCount: 40 }),
]
const D99 = [club({ clubId: '990', clubName: 'Stray', membershipCount: 99 })]

const STORE: ClubRaceStoreData = {
  _format: { version: '1.0.0', type: 'club-race-store' },
  programYear: '2026-2027',
  updatedAt: GENERATED_AT,
  observedDates: [DATE],
  clubs: {},
}

const rankings = [ranking('61'), ranking('7')]
const districts = [
  { districtId: '61', clubs: D61, clubPerformance: D61_ROWS },
  { districtId: '07', clubs: D7 },
  // In no ranking: never read, as in the worldwide file.
  { districtId: '99', clubs: D99 },
]

const race = buildGlobalClubRace({
  snapshotDate: DATE,
  rankings,
  districts,
  store: STORE,
  generatedAt: GENERATED_AT,
})

const file = buildClubStanding({
  snapshotDate: DATE,
  rankings,
  districts,
  distribution: race.distribution,
  generatedAt: GENERATED_AT,
})

const SPREAD_KEYS = {
  membershipKept: 'membershipKeptPercent',
  netGrowth: 'netGrowth',
  levelAwards: 'levelAwards',
  members: 'members',
} as const satisfies Record<StandingMeasure, string>

describe('buildClubStanding (#3595)', () => {
  it('passes its own schema and stamps the version, date and time', () => {
    expect(ClubStandingSchema.safeParse(file).error?.issues).toBeUndefined()
    expect(file._format).toEqual({ version: '1.0.0', type: 'club-standing' })
    expect(file.schemaVersion).toBe(1)
    expect(file.date).toBe(DATE)
    expect(file.generatedAt).toBe(GENERATED_AT)
  })

  it('holds every club worldwide in scope, keyed by club number', () => {
    expect(Object.keys(file.clubs).sort()).toEqual(
      ['1', '2', '3', '4', '5', '6', '70', '71'].sort()
    )
    expect(Object.keys(file.clubs)).toHaveLength(race.scope.clubsScanned)
    // Zero-padded ids are canonical, and the club says its own number.
    expect(file.clubs['1']!.clubNumber).toBe('1')
    expect(file.clubs['1']!.clubName).toBe('Limestone')
    expect(file.clubs['990']).toBeUndefined()
  })

  it('says where each club sits', () => {
    expect(file.clubs['1']).toMatchObject({
      districtId: '61',
      divisionId: 'A',
      divisionLabel: 'Division A',
      areaId: '01',
      areaLabel: 'Area 01',
    })
    expect(file.clubs['70']!.districtId).toBe('7')
  })

  it('gives the same ranks as the club page for every club', () => {
    for (const [districtClubs, rows] of [
      [D61, D61_ROWS],
      [D7, []],
    ] as const) {
      for (const c of districtClubs) {
        const card = buildLocalStanding(districtClubs, rows, c.clubId)!
        const published = file.clubs[String(Number(c.clubId))]!.standing
        for (const measure of STANDING_MEASURES) {
          expect(published[measure].value).toBe(card.club[measure])
          expect(published[measure].area).toEqual(card.area[measure])
          expect(published[measure].division).toEqual(card.division[measure])
          expect(published[measure].district).toEqual(card.district[measure])
        }
      }
    }
  })

  it('gives the same worldwide wording and numbers as the card', () => {
    for (const c of [...D61, ...D7]) {
      const rows = D61.includes(c) ? D61_ROWS : []
      const own = buildLocalStanding(
        D61.includes(c) ? D61 : D7,
        rows,
        c.clubId
      )!
      const published = file.clubs[String(Number(c.clubId))]!.standing
      for (const measure of STANDING_MEASURES) {
        const spread = race.distribution[SPREAD_KEYS[measure]]
        const worldwide = spreadStanding(spread, own.club[measure])
        if (worldwide === null) {
          expect(published[measure].worldwide).toBeNull()
          continue
        }
        const total = spread!.counts.reduce((a, b) => a + b, 0)
        expect(published[measure].worldwide).toEqual({
          label: formatSpreadStanding(worldwide),
          ...worldwide,
          clubsWithFigure: total,
        })
      }
    }
  })

  it('leaves a club with no figure out, never ranked as 0', () => {
    const newest = file.clubs['5']!.standing
    expect(newest.membershipKept).toEqual({
      value: null,
      area: null,
      division: null,
      district: null,
      worldwide: null,
    })
    expect(newest.netGrowth.value).toBe(9)
    // Club 4 has no Level awards row, so it is not in that group.
    expect(file.clubs['4']!.standing.levelAwards.value).toBeNull()
    expect(file.clubs['1']!.standing.levelAwards.district).toEqual({
      rank: 2,
      of: 5,
      tied: true,
    })
  })

  it('does not rank a club in an Area or Division it has no id for', () => {
    const unassigned = file.clubs['6']!
    expect(unassigned.areaLabel).toBe('Area')
    expect(unassigned.divisionLabel).toBe('Division')
    expect(unassigned.standing.members.area).toBeNull()
    expect(unassigned.standing.members.division).toBeNull()
    expect(unassigned.standing.members.district).not.toBeNull()
  })

  it('publishes exactly the allowlisted keys, and no contact or place data', () => {
    expect(Object.keys(file).sort()).toEqual(
      ['_format', 'clubs', 'date', 'generatedAt', 'schemaVersion'].sort()
    )
    for (const entry of Object.values(file.clubs)) {
      expect(Object.keys(entry).sort()).toEqual(
        [
          'areaId',
          'areaLabel',
          'clubName',
          'clubNumber',
          'districtId',
          'divisionId',
          'divisionLabel',
          'standing',
        ].sort()
      )
      expect(Object.keys(entry.standing).sort()).toEqual(
        ['levelAwards', 'members', 'membershipKept', 'netGrowth'].sort()
      )
      for (const measure of Object.values(entry.standing)) {
        expect(Object.keys(measure).sort()).toEqual(
          ['area', 'district', 'division', 'value', 'worldwide'].sort()
        )
        for (const rank of [measure.area, measure.division, measure.district]) {
          if (rank)
            expect(Object.keys(rank).sort()).toEqual(['of', 'rank', 'tied'])
        }
        if (measure.worldwide) {
          expect(Object.keys(measure.worldwide).sort()).toEqual(
            [
              'aheadPercent',
              'clubsWithFigure',
              'label',
              'samePercent',
              'topPercent',
            ].sort()
          )
        }
      }
    }
    const text = JSON.stringify(file)
    for (const leaked of [
      'Secret',
      'Kingston',
      'K7L',
      'example.org',
      '44.2',
      'Inn',
    ]) {
      expect(text).not.toContain(leaked)
    }
  })
})
