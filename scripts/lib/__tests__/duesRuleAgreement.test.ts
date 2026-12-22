/**
 * The club page's Compliance panel and the reports rollups count the same
 * club the same way (#3634). The clubs are made up.
 */
import { describe, it, expect } from 'vitest'
import type { DistrictReportsDataset } from '@taverns-red/shared-contracts'
import { summarizeClubCompliance } from '../../../frontend/src/utils/clubCompliance'
import { buildReportsRollups } from '../reportsRollups.js'

const CLUB = '1234567'
const PADDED = '01234567'
const dues = (renewalStatus: string) => ({
  sources: [{ reportType: 'dues-renewal', tableId: 't', asOf: 'a date' }],
  records: [
    {
      club: CLUB,
      division: 'A',
      area: '01',
      renewalStatus,
      name: 'Made Up Club',
      location: '',
    },
  ],
})

const PAGE_VALUE: Record<string, RegExp> = {
  verified: /^Verified/,
  minimumPaid: /meets the minimum of 8$/,
  notYetDue: /^Not yet due/,
  notReceived: /^Not received$/,
}

describe('dues: club page and rollups agree (#3634)', () => {
  it.each([
    ['2026-09-30', '3', '0', 'notYetDue', 'notYetDue'],
    ['2026-10-01', '3', '0', 'notReceived', 'notYetDue'],
    ['2026-12-21', '10', '0', 'minimumPaid', 'minimumPaid'],
    ['2026-12-31', '2', '1', 'verified', 'verified'],
    ['2027-01-01', '7', '0', 'notReceived', 'notYetDue'],
    ['2027-04-01', '7', '0', 'notReceived', 'notReceived'],
    ['2027-04-01', '8', '0', 'minimumPaid', 'minimumPaid'],
  ])('%s, %s paid, marker %s', (snapshotDate, count, marker, ...expected) => {
    const reports = {
      districtId: '999',
      programYear: '2026-2027',
      generatedAt: '2027-01-01T00:00:00.000Z',
      sections: {
        octoberDuesRenewal: dues('**Renewals not here**'),
        aprilDuesRenewal: dues('**Renewals not here**'),
      },
    } as unknown as DistrictReportsDataset
    const districtRecord = {
      Club: PADDED,
      'Oct. Ren.': count,
      'Apr. Ren.': count,
    }
    const divisionRecord = {
      Club: PADDED,
      'October Renewals': marker,
      'April Renewals': marker,
    }

    const rows = summarizeClubCompliance({
      reports,
      clubId: PADDED,
      districtRecord,
      divisionRecord,
      clubRecord: null,
      charterDate: undefined,
      programYear: '2026-2027',
      snapshotDate,
    })
    const block = buildReportsRollups({
      snapshotDate,
      generatedAt: '2027-01-01T00:00:00.000Z',
      districtIds: ['999'],
      reports: [reports],
      regionHistory: null,
      districtSnapshots: [
        {
          districtId: '999',
          districtPerformance: [districtRecord],
          divisionPerformance: [divisionRecord],
        },
      ],
    }).districts['999']!

    for (const [i, key] of (['octoberDues', 'aprilDues'] as const).entries()) {
      const { clubs, ...states } = block[key]!
      expect(clubs).toBe(1)
      const state = Object.entries(states).find(([, n]) => n === 1)![0]
      expect(state).toBe(expected[i])
      expect(rows.find(r => r.key === key)!.value).toMatch(PAGE_VALUE[state]!)
    }
  })
})
