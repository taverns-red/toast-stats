/* The cards read the rank point for the date on screen (#3288). A rank
   point's date is its snapshot date in the daily manifest
   (scripts/manifests/rankHistory.ts) but its CSV date after a rebuild
   (RebuildService), and at a month-end close the CSV date runs days past
   the snapshot date. So a point belongs to the latest snapshot date at or
   before it, and the snapshot dates are what is compared. */

import { describe, it, expect } from 'vitest'
import { extractEndOfYearRankings } from '../globalRankingsUtils'
import type {
  HistoricalRankPoint,
  ProgramYearWithData,
  RankHistoryResponse,
} from '../../types/districts'

const point = (date: string, clubsRank: number): HistoricalRankPoint => ({
  date,
  aggregateScore: 100,
  clubsRank,
  paymentsRank: clubsRank,
  distinguishedRank: clubsRank,
  overallRank: clubsRank,
  totalDistricts: 94,
})

const history = (...points: HistoricalRankPoint[]): RankHistoryResponse => ({
  districtId: '61',
  districtName: 'District 61',
  history: points,
  programYear: {
    startDate: '2026-07-01',
    endDate: '2027-06-30',
    year: '2026-2027',
  },
})

const programYear = {
  year: '2026-2027',
  startDate: '2026-07-01',
  endDate: '2027-06-30',
  hasCompleteData: false,
} as ProgramYearWithData

describe('extractEndOfYearRankings at a date (#3288)', () => {
  it('matches a snapshot-dated point exactly', () => {
    const r = extractEndOfYearRankings(
      history(point('2026-10-30', 30), point('2026-10-31', 31)),
      programYear,
      '2026-10-30',
      ['2026-10-30', '2026-10-31']
    )
    expect(r?.paidClubs.rank).toBe(30)
  })

  it('finds the Oct 31 close whose point carries its Nov 4 CSV date', () => {
    const r = extractEndOfYearRankings(
      history(
        point('2026-10-30', 30),
        point('2026-11-04', 31),
        point('2026-11-05', 5)
      ),
      programYear,
      '2026-10-31',
      ['2026-10-30', '2026-10-31', '2026-11-05']
    )
    expect(r?.paidClubs.rank).toBe(31)
    expect(r?.asOfDate).toBe('2026-11-04')
  })

  it('keeps the newest point in a reconciliation window', () => {
    const r = extractEndOfYearRankings(
      history(point('2026-10-30', 30), point('2026-11-04', 31)),
      programYear,
      '2026-10-31',
      ['2026-10-30', '2026-10-31']
    )
    expect(r?.paidClubs.rank).toBe(31)
  })

  it('has no rankings for a date before the first point', () => {
    const r = extractEndOfYearRankings(
      history(point('2026-07-15', 15)),
      programYear,
      '2026-07-02',
      ['2026-07-02', '2026-07-15']
    )
    expect(r).toBeNull()
  })
})

/* #3390: a rebuilt point carries its snapshot date as well, so two closes
   whose CSV dates both fall after the second snapshot still land on their
   own snapshots. */
describe('extractEndOfYearRankings with snapshot-dated points (#3390)', () => {
  const at = (
    snapshotDate: string,
    date: string,
    clubsRank: number
  ): HistoricalRankPoint => ({ ...point(date, clubsRank), snapshotDate })
  const snapshots = ['2026-10-30', '2026-10-31', '2026-11-02']
  // Both orders, so a tie on the CSV date can't decide the answer.
  const closes = [
    at('2026-10-30', '2026-10-30', 30),
    at('2026-10-31', '2026-11-04', 31),
    at('2026-11-02', '2026-11-04', 32),
  ]
  const reversed = [closes[0]!, closes[2]!, closes[1]!]

  it.each([
    ['2026-10-31', closes, 31],
    ['2026-10-31', reversed, 31],
    ['2026-11-02', closes, 32],
    ['2026-11-02', reversed, 32],
  ])('picks the point for %s', (asOfDate, points, rank) => {
    const r = extractEndOfYearRankings(
      history(...points),
      programYear,
      asOfDate,
      snapshots
    )
    expect(r?.paidClubs.rank).toBe(rank)
    expect(r?.asOfDate).toBe(asOfDate)
  })
})
