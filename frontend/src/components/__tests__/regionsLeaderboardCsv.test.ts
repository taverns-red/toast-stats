/**
 * The /regions leaderboard CSV rows (#3568): each column's cells, the two
 * Distinguished columns, and the training states the cells put in words.
 */
import { describe, it, expect } from 'vitest'
import type { RegionRollups } from '@taverns-red/shared-contracts'
import type { RegionRollup } from '../../utils/aggregateRegions'
import { regionsTrainingOverview } from '../../utils/regionTraining'
import {
  regionsLeaderboardCsvFilename,
  regionsLeaderboardCsvRows,
  type LeaderboardCsvContext,
} from '../regionsLeaderboardCsv'

const rollup = (o: Partial<RegionRollup> = {}): RegionRollup =>
  ({
    region: '03',
    districtCount: 6,
    paidClubs: 410,
    totalPayments: 9100,
    distinguishedClubs: 120,
    distinguishedPercent: 29.4,
    aggregateScore: 980,
    leadingDistrictId: '12',
    leadingDistrictName: 'District 12',
    ...o,
  }) as RegionRollup

const col = (id: string, header = id) => ({ id, header })

const ctx = (
  o: Partial<LeaderboardCsvContext> = {}
): LeaderboardCsvContext => ({
  training: null,
  provisionalByRegion: undefined,
  ...o,
})

const dist = (a: number, b: number, c: number) => [a, 0, 0, 0, b, 0, 0, c]
const FILE = {
  world: { officerTraining: null },
  regions: {
    '03': { officerTraining: { round1: dist(2, 1, 1), round2: dist(4, 0, 0) } },
  },
} as unknown as RegionRollups

describe('regionsLeaderboardCsvRows (#3568)', () => {
  it('writes the region, its leader and the plain columns as numbers', () => {
    const [head, row] = regionsLeaderboardCsvRows(
      [
        col('region'),
        col('districts', 'Districts'),
        col('paidClubs', 'Paid clubs'),
        col('payments', 'Payments'),
        col('score', 'Score'),
      ],
      [rollup()],
      ctx()
    )
    expect(head).toEqual([
      'Region',
      'Leading district',
      'Leading district name',
      'Districts',
      'Paid clubs',
      'Payments',
      'Score',
    ])
    expect(row).toEqual([3, 'D12', 'District 12', 6, 410, 9100, 980])
  })

  it('splits Distinguished into confirmed, qualifying today and the rounded share', () => {
    const rows = regionsLeaderboardCsvRows(
      [col('distinguished', 'Distinguished')],
      [rollup(), rollup({ region: '04' })],
      ctx({ provisionalByRegion: new Map([['03', 7]]) })
    )
    expect(rows[0]).toEqual([
      'Distinguished',
      'Distinguished Qualifying Today (Not Yet Confirmed)',
      'Distinguished %',
    ])
    expect(rows[1]).toEqual([120, 7, 29])
    expect(rows[2]).toEqual([120, '', 29])
  })

  it('leaves the Trend sparkline out', () => {
    const rows = regionsLeaderboardCsvRows(
      [col('trend', 'Trend'), col('districts', 'Districts')],
      [rollup()],
      ctx()
    )
    expect(rows).toEqual([['Districts'], [6]])
  })

  it('writes training as rounded percentages, with the words for a round without figures', () => {
    const board = regionsTrainingOverview(FILE, '2026-10-25', '2026-2027')
    const rows = regionsLeaderboardCsvRows(
      [col('r1Dcp', 'R1 4+'), col('r1AllSeven', 'R1 All 7'), col('r2', 'R2')],
      [rollup(), rollup({ region: '09' })],
      ctx({ training: board })
    )
    expect(rows[1]).toEqual([50, 25, 'not started'])
    expect(rows[2]).toEqual(['not available', '', 'not available'])
  })

  it('leaves training cells empty while the figures load or when there are none', () => {
    const cols = [col('r1Dcp', 'R1 4+')]
    expect(
      regionsLeaderboardCsvRows(
        cols,
        [rollup()],
        ctx({ training: 'loading' })
      )[1]
    ).toEqual([''])
    expect(regionsLeaderboardCsvRows(cols, [rollup()], ctx())[1]).toEqual([''])
  })
})

describe('regionsLeaderboardCsvFilename (#3568)', () => {
  it('carries the date, and drops the segment without one', () => {
    expect(regionsLeaderboardCsvFilename('2026-10-25')).toBe(
      'region-rankings-2026-10-25.csv'
    )
    expect(regionsLeaderboardCsvFilename(undefined)).toBe('region-rankings.csv')
  })
})
