import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, within, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import {
  buildClubStanding,
  buildGlobalClubRace,
  type ClubStatistics,
} from '@taverns-red/analytics-core'
import type {
  ClubRaceStoreData,
  ClubStandingMeasure,
  DistrictRanking,
  ScrapedRecord,
} from '@taverns-red/shared-contracts'
import { ClubStandingCard } from '../ClubStandingCard'
import {
  buildLocalStanding,
  formatGroupRank,
  STANDING_MEASURES,
  type StandingMeasure,
} from '../../../utils/clubStanding'

/* #3595: snapshots/{date}/club-standing.json is built from the same rules
   as this card. For every fixture club, the card's rows and the file say the
   same thing: the place in the Area, Division and District, and the
   worldwide wording. A change to one side that the other does not follow
   fails here. */

const DATE = '2026-09-11'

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
  club({ clubId: '1', membershipCount: 20 }),
  club({ clubId: '2', membershipCount: 18 }),
  club({ clubId: '3', areaId: '02', membershipCount: 25 }),
  club({
    clubId: '4',
    divisionId: 'B',
    divisionName: 'Division B',
    membershipCount: 30,
  }),
  club({ clubId: '5', membershipCount: 9, membershipBase: 0 }),
  club({ clubId: '6', divisionId: '', areaId: '', membershipCount: 20 }),
]
const D61_ROWS = [
  levels('1', 3),
  levels('2', 9),
  levels('3', 1),
  levels('5', 3),
  levels('6', 2),
]
const D7 = [
  club({ clubId: '70', membershipCount: 12 }),
  club({ clubId: '71', membershipCount: 40 }),
]

const STORE: ClubRaceStoreData = {
  _format: { version: '1.0.0', type: 'club-race-store' },
  programYear: '2026-2027',
  updatedAt: '2026-09-12T10:00:00.000Z',
  observedDates: [DATE],
  clubs: {},
}
const rankings = [
  { districtId: '61' },
  { districtId: '7' },
] as DistrictRanking[]
const districts = [
  { districtId: '61', clubs: D61, clubPerformance: D61_ROWS },
  { districtId: '7', clubs: D7 },
]

const race = buildGlobalClubRace({
  snapshotDate: DATE,
  rankings,
  districts,
  store: STORE,
})
const file = buildClubStanding({
  snapshotDate: DATE,
  rankings,
  districts,
  distribution: race.distribution,
})

const COLUMN: Record<StandingMeasure, number> = {
  membershipKept: 1,
  netGrowth: 2,
  levelAwards: 3,
  members: 4,
}

/** The text of one row's four measure cells, in the wide table. */
function cells(table: HTMLElement, rowName: string): string[] {
  const tr = within(table)
    .getByRole('rowheader', { name: rowName })
    .closest('tr') as HTMLElement
  return [...tr.querySelectorAll('td')].map(td => td.textContent ?? '')
}

const published = (
  m: ClubStandingMeasure,
  group: 'area' | 'division' | 'district'
): string => formatGroupRank(m[group])

describe('the card and club-standing.json agree (#3595)', () => {
  const cases = [
    { clubs: D61, rows: D61_ROWS, ids: D61.map(c => c.clubId) },
    { clubs: D7, rows: [], ids: D7.map(c => c.clubId) },
  ]
  for (const { clubs, rows, ids } of cases) {
    it.each(ids)('club %s: same places and worldwide wording', id => {
      const standing = buildLocalStanding(clubs, rows, id)!
      const entry = file.clubs[id]!
      const { container } = render(
        <MemoryRouter>
          <ClubStandingCard
            standing={standing}
            districtLabel="District"
            distribution={race.distribution}
            worldStatus="ready"
          />
        </MemoryRouter>
      )
      const table = container.querySelector(
        '.club-standing__table'
      ) as HTMLElement
      const area = cells(table, standing.areaLabel)
      const division = cells(table, standing.divisionLabel)
      const district = cells(table, 'District')
      const world = cells(table, 'Worldwide')
      for (const measure of STANDING_MEASURES) {
        const i = COLUMN[measure] - 1
        const m = entry.standing[measure]
        expect(area[i]).toBe(published(m, 'area'))
        expect(division[i]).toBe(published(m, 'division'))
        expect(district[i]).toBe(published(m, 'district'))
        expect(world[i]).toBe(m.worldwide?.label ?? 'Not available')
      }
      cleanup()
    })
  }
})
