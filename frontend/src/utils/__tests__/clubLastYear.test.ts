import { describe, expect, it } from 'vitest'
import {
  clubFiguresFrom,
  aprilIsFinal,
  compareWithLastYear,
  summarizeAhead,
  districtOnDate,
  isMonthOpen,
  resolveBasisDate,
} from '../clubLastYear'
import { figures, goalRow } from './clubLastYear.fixtures'

const DATES = [
  '2025-11-30',
  '2025-12-15',
  '2025-12-31',
  '2026-01-31',
  '2026-12-20',
]

describe('resolveBasisDate', () => {
  it('takes the last snapshot of the same month a year earlier', () => {
    expect(resolveBasisDate('2026-12-20', DATES)).toBe('2025-12-31')
  })
  it('never borrows another month', () => {
    expect(resolveBasisDate('2026-10-05', DATES)).toBeNull()
  })
})

describe('districtOnDate', () => {
  const history = {
    name: 'Maple Test Speakers',
    firstSeen: '2016-07-31',
    spans: [
      { districtId: '38', from: '2016-07-31', to: '2026-06-30' },
      { districtId: '221', from: '2026-07-26', to: null },
    ],
    byProgramYear: { '2025-2026': '38', '2026-2027': '221' },
    lastSeen: '2026-12-20',
    formerNames: [],
  }
  it('follows a club that moved back to its old district', () => {
    expect(districtOnDate(history, '2025-12-31')).toBe('38')
    expect(districtOnDate(history, '2026-12-20')).toBe('221')
  })
  it('is null when the history does not place the club that year', () => {
    expect(districtOnDate(history, '2015-12-31')).toBeNull()
    expect(districtOnDate(null, '2025-12-31')).toBeNull()
  })
})

describe('isMonthOpen', () => {
  it('is open until the month’s last day', () => {
    expect(isMonthOpen('2026-12-20')).toBe(true)
    expect(isMonthOpen('2026-12-31')).toBe(false)
    expect(isMonthOpen('2028-02-28')).toBe(true)
  })
})

const compare = (
  over: Partial<Parameters<typeof compareWithLastYear>[0]> = {}
) =>
  compareWithLastYear({
    viewedDate: '2026-12-20',
    basisDate: '2025-12-31',
    current: figures({
      members: 12,
      newMembers: 0,
      octoberRenewals: 10,
      goals: 2,
    }),
    previous: figures({
      members: 14,
      newMembers: 0,
      octoberRenewals: 13,
      goals: 1,
    }),
    ...over,
  })

describe('compareWithLastYear', () => {
  it('gives a plain verdict per measure', () => {
    const result = compare()
    expect(result.monthName).toBe('December')
    expect(result.monthOpen).toBe(true)
    expect(result.noComparison).toBeNull()
    expect(result.measures.map(m => [m.id, m.then, m.now, m.verdict])).toEqual([
      ['members', 14, 12, '2 to match last December'],
      ['newMembers', 0, 0, 'Level with last December'],
      ['octoberRenewals', 13, 10, '3 fewer than last December'],
      ['aprilRenewals', 0, 0, 'Level with last December'],
      ['goals', 1, 2, '1 ahead of last December'],
    ])
  })

  it('shows April renewals all year, after October’s', () => {
    const result = compare({
      current: figures({ aprilRenewals: 10 }),
      previous: figures({ aprilRenewals: 3 }),
    })
    expect(result.measures.map(m => m.id)).toEqual([
      'members',
      'newMembers',
      'octoberRenewals',
      'aprilRenewals',
      'goals',
    ])
    expect(result.measures[3]).toMatchObject({
      then: 3,
      now: 10,
      verdict: '7 ahead of last December',
    })
  })

  it('says how many fewer April renewals there are', () => {
    const april = compare({
      current: figures({ aprilRenewals: 0 }),
      previous: figures({ aprilRenewals: 3 }),
    }).measures.find(m => m.id === 'aprilRenewals')
    expect(april?.verdict).toBe('3 fewer than last December')
  })

  it('calls April renewals final from April 30 to June 30', () => {
    expect(aprilIsFinal('2027-04-29')).toBe(false)
    expect(aprilIsFinal('2027-04-30')).toBe(true)
    expect(aprilIsFinal('2027-06-30')).toBe(true)
    expect(aprilIsFinal('2027-07-31')).toBe(false)
  })

  it('has no April comparison without last year’s figure', () => {
    const april = compare({
      previous: figures({ aprilRenewals: null }),
    }).measures.find(m => m.id === 'aprilRenewals')
    expect(april).toMatchObject({ then: null, verdict: null })
  })

  it('does not read this year’s missing figure as 0', () => {
    const members = compare({ current: figures({ members: null }) }).measures[0]
    expect(members).toMatchObject({ now: null, verdict: null })
  })

  it.each([
    ['2026-03-02', 'chartered-since'],
    ['2025-12-31', 'no-snapshot'],
  ])('a club chartered %s with no snapshot: %s', (charterDate, reason) => {
    const result = compare({ basisDate: null, previous: null, charterDate })
    expect(result.noComparison).toBe(reason)
  })

  it('never shows a missing figure as 0', () => {
    const members = compare({
      previous: figures({ members: null }),
    }).measures[0]
    expect(members).toMatchObject({ then: null, verdict: null })
  })

  it.each([
    ['no-snapshot', { basisDate: null, previous: null }],
    ['no-record', { previous: null }],
    ['chartered-since', { previous: null, charterDate: '2026-03-02' }],
    ['suspended', { previous: figures({ status: 'Suspended' }) }],
  ])('shows this year only when %s', (reason, over) => {
    const result = compare(over)
    expect(result.noComparison).toBe(reason)
    expect(result.measures.every(m => m.then === null)).toBe(true)
    expect(result.measures.every(m => m.verdict === null)).toBe(true)
  })
})

describe('summarizeAhead', () => {
  const measures = (...pairs: [number | null, number | null][]) =>
    pairs.map(([then, now]) => ({
      id: 'members' as const,
      then,
      now,
      verdict: null,
    }))

  it('counts ahead and level, and a measure behind only in the total', () => {
    expect(summarizeAhead(measures([1, 2], [3, 3], [5, 4]))).toBe(
      'Ahead on 1 of 3 measures, level on 1'
    )
  })

  it('counts a set that is all level', () => {
    expect(summarizeAhead(measures([3, 3], [0, 0]))).toBe(
      'Ahead on 0 of 2 measures, level on 2'
    )
  })

  it('says 0 when none is ahead', () => {
    expect(summarizeAhead(measures([5, 4], [2, 1]))).toBe(
      'Ahead on 0 of 2 measures'
    )
  })

  it('leaves a measure with a missing figure out of the total', () => {
    expect(summarizeAhead(measures([1, 2], [null, 4], [3, null]))).toBe(
      'Ahead on 1 of 1 measure'
    )
  })

  it('says nothing when no measure has both figures', () => {
    expect(summarizeAhead(measures([null, 4], [3, null]))).toBeNull()
  })

  it('says nothing when there is no comparison', () => {
    expect(summarizeAhead(compare({ previous: null }).measures)).toBeNull()
  })
})

describe('clubFiguresFrom', () => {
  const snapshot = {
    clubs: [
      {
        clubId: '9000001',
        membershipCount: 0,
        membershipBase: 0,
        newMembers: 0,
        octoberRenewals: 0,
        aprilRenewals: 0,
        dcpGoals: 2,
        clubStatus: 'Active',
      },
    ],
    clubPerformance: [{ ...goalRow(), 'Goals Met': '2' }],
    districtPerformance: [{ Club: '09000001', New: '0', 'Oct. Ren.': '' }],
  }

  it('reads a 0 the raw row does not report as no figure', () => {
    expect(clubFiguresFrom(snapshot, '09000001')).toMatchObject({
      members: null,
      newMembers: 0,
      octoberRenewals: null,
      aprilRenewals: null,
      goals: 2,
      status: 'Active',
    })
  })

  it('returns null for a club the file does not list', () => {
    expect(clubFiguresFrom(snapshot, '9000002')).toBeNull()
  })
})
