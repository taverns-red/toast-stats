/**
 * The region rankings CSV rows (#3300): headers and cells for every column,
 * built from the same values the table cells show.
 */
import { describe, it, expect } from 'vitest'
import { regionRankingsCsvRows } from '../regionRankingsCsv'
import {
  REGION_RANKINGS_COLUMN_IDS,
  type RegionRankingsColumnId,
} from '../regionRankingsColumnMeta'
import type {
  RegionRankedDistrict,
  RegionRankingsTableMeta,
} from '../regionRankingsTableFeatures'
import type { CompetitiveAwardStandings } from '../../services/cdn'
import { arrayToCSV } from '../../utils/csvExport'

const mk = (o: Partial<RegionRankedDistrict>): RegionRankedDistrict =>
  ({
    districtId: '1',
    districtName: 'District 1',
    region: '01',
    regionRank: 1,
    regionRankTied: false,
    overallRank: 4,
    aggregateScore: 900,
    paidClubs: 52,
    paidClubBase: 50,
    totalPayments: 1200,
    paymentBase: 1000,
    distinguishedClubs: 20,
    ...o,
  }) as RegionRankedDistrict

const awards = {
  distinguishedDistrict: {
    '1': {
      districtId: '1',
      currentTier: 'Presidents',
      netClubGrowth: -3,
      paidClubsRemaining: 5,
      paymentsRemaining: 0,
      distinguishedClubsRemaining: 2,
    },
  },
  officerAwards: {
    educationTraining: [{ districtId: '1', qualifies: true }],
    clubGrowth: [{ districtId: '1', qualifies: false }],
  },
} as unknown as CompetitiveAwardStandings

const meta: RegionRankingsTableMeta = { awards, trendOf: () => undefined }

const rows = [
  mk({ distinguishedProvisional: 3 }),
  mk({
    districtId: '2',
    districtName: '=1+1 evil',
    regionRank: 2,
    paidClubs: 40,
    paidClubBase: 44,
    totalPayments: 900,
    paymentBase: 1000,
  }),
  mk({ districtId: '3', districtName: '-3 clubs' }),
]

const ALL = REGION_RANKINGS_COLUMN_IDS as readonly RegionRankingsColumnId[]

/** One cell by header text, per data row. */
const column = (
  table: (string | number)[][],
  header: string
): (string | number)[] => {
  const at = table[0]!.indexOf(header)
  expect(at, `header "${header}"`).toBeGreaterThanOrEqual(0)
  return table.slice(1).map(r => r[at]!)
}

describe('regionRankingsCsvRows', () => {
  const table = regionRankingsCsvRows(ALL, rows, meta)

  it('adds the qualifying-today column right after Distinguished', () => {
    const headers = table[0]!
    const at = headers.indexOf('Distinguished')
    expect(headers[at + 1]).toBe(
      'Distinguished Qualifying Today (Not Yet Confirmed)'
    )
    expect(
      column(table, 'Distinguished Qualifying Today (Not Yet Confirmed)')
    ).toEqual([3, '', ''])
  })

  it('leaves the qualifying-today column out when Distinguished is off', () => {
    const t = regionRankingsCsvRows(['district', 'score'], rows, meta)
    expect(t[0]).toEqual(['District', 'District name', 'Score'])
  })

  it('leaves Trend out and keeps every row the width of the header', () => {
    expect(table[0]).not.toContain('Trend')
    expect(table.every(r => r.length === table[0]!.length)).toBe(true)
    expect(table).toHaveLength(rows.length + 1)
  })

  it('reads paid clubs change from the snapshot, else current minus base', () => {
    expect(column(table, 'Paid clubs change')).toEqual([-3, -4, 2])
  })

  it('keeps a negative payments change a number', () => {
    expect(column(table, 'Payments change')).toEqual([200, -100, 200])
  })

  it('writes Distinguished base 0 and the change equal to the count', () => {
    expect(column(table, 'Distinguished base')).toEqual([0, 0, 0])
    expect(column(table, 'Distinguished change')).toEqual([20, 20, 20])
  })

  it('writes countdowns as a count, Met, Yes or empty', () => {
    expect(
      column(table, 'Paid clubs needed for minimum Distinguished')
    ).toEqual([5, '', ''])
    expect(column(table, 'Payments needed for minimum Distinguished')).toEqual([
      'Met',
      '',
      '',
    ])
    expect(column(table, 'Program Quality award')).toEqual(['Yes', '', ''])
    expect(column(table, 'Club Growth award')).toEqual(['', '', ''])
  })

  it('writes the tier as text, empty when there is none', () => {
    expect(column(table, 'Tier')).toEqual(["President's", '', ''])
  })

  it('exports a column the user switched on', () => {
    const t = regionRankingsCsvRows(['district', 'paidBase'], rows, meta)
    expect(t[0]).toEqual(['District', 'District name', 'Paid clubs base'])
    expect(t[1]).toEqual(['D1', 'District 1', 50])
  })

  it('neutralizes district names that start like a formula', () => {
    const csv = arrayToCSV(regionRankingsCsvRows(['district'], rows, meta))
    expect(csv).toContain("D2,'=1+1 evil")
    expect(csv).toContain("D3,'-3 clubs")
  })
})
