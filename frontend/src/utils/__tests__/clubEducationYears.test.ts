/**
 * Education awards, this year and last (#3619). An award figure we can't
 * stand behind is null, never 0.
 */
import { describe, expect, it } from 'vitest'
import type {
  ClubEducationFile,
  DistrictReportsDataset,
} from '@taverns-red/shared-contracts'
import {
  awardsToDate,
  lastYearAwards,
  lastYearAwardsByMonth,
  reportDateWithin,
  YEAR_END,
} from '../clubEducationYears'
import { compareWithLastYear } from '../clubLastYear'
import { figures } from './clubLastYear.fixtures'

const CLUB = '9000001'

const report = (
  asOf: string,
  o: { type?: string; programYear?: string; empty?: boolean } = {}
): DistrictReportsDataset => ({
  districtId: '221',
  programYear: o.programYear ?? '2026-2027',
  generatedAt: '2026-12-21T09:00:00Z',
  sections: {
    educationAchievements: {
      sources: [
        {
          reportType: o.type ?? 'education-achievements',
          tableId: 't',
          asOf,
        },
      ],
      records: o.empty
        ? []
        : [
            ['09000001', 'PM1Presentation Mastery Level 1', 3],
            ['09000001', 'DTMDistinguished Toastmaster', 1],
            ['9000002', 'PM1Presentation Mastery Level 1', 9],
          ].map(([club, award, achievementCount]) => ({
            club: club as string,
            award: award as string,
            achievementCount: achievementCount as number,
            division: 'A',
            area: '1',
            name: 'Test',
            location: '',
          })),
    },
  },
})

const archive = (o: Partial<ClubEducationFile> = {}): ClubEducationFile => ({
  schemaVersion: '1.0.0',
  districtId: '38',
  programYear: '2025-2026',
  generatedAt: '2026-12-23T22:00:00Z',
  status: 'ok',
  clubs: { [CLUB]: { '2025-07': 1, '2025-12': 2, '2026-01': 4 } },
  ...o,
})

const December = { month: '2026-12', programYear: '2026-2027' }

describe('reportDateWithin', () => {
  it('takes a report dated inside the month', () => {
    expect(reportDateWithin(report('December 21, 2026'), December)).toBe(
      '2026-12-21'
    )
  })
  it('refuses one that runs into the next month', () => {
    const november = { month: '2026-11', programYear: '2026-2027' }
    expect(reportDateWithin(report('December 08, 2026'), november)).toBeNull()
  })
  it('refuses a missing report, date, section or program year', () => {
    expect(reportDateWithin(null, December)).toBeNull()
    expect(reportDateWithin(report(''), December)).toBeNull()
    expect(
      reportDateWithin(report('December 21, 2026', { empty: true }), December)
    ).toBeNull()
    expect(
      reportDateWithin(
        report('December 21, 2026', { programYear: '2025-2026' }),
        December
      )
    ).toBeNull()
  })
  it('takes the year-end archive for June only', () => {
    const yearEnd = report('', { type: 'education-archive' })
    const june = { month: '2027-06', programYear: '2026-2027' }
    expect(reportDateWithin(yearEnd, june)).toBe(YEAR_END)
    expect(reportDateWithin(yearEnd, December)).toBeNull()
  })
})

describe('awardsToDate', () => {
  it('counts every award of the club', () => {
    expect(awardsToDate(report('December 21, 2026'), CLUB)).toBe(4)
  })
  it('is 0 for a club the report lists no award for', () => {
    expect(awardsToDate(report('December 21, 2026'), '1234')).toBe(0)
  })
  it('is null without a report', () => {
    expect(awardsToDate(null, CLUB)).toBeNull()
  })
})

describe('lastYearAwards', () => {
  const club = { clubId: CLUB, programYear: '2025-2026', onRoster: true }
  const at = { ...club, month: '2025-12' }
  const unlisted = archive({ clubs: { '123': { '2025-07': 1 } } })

  it('counts to the end of the same month', () => {
    expect(lastYearAwards(archive(), at)).toBe(3)
  })
  it('matches a club number with leading zeros', () => {
    expect(lastYearAwards(archive(), { ...at, clubId: '09000001' })).toBe(3)
  })
  it('is 0 for a listed club with nothing that early', () => {
    const later = archive({ clubs: { [CLUB]: { '2026-03': 2 } } })
    expect(lastYearAwards(later, at)).toBe(0)
  })
  it('is 0 for a club on the roster that the file does not list', () => {
    expect(lastYearAwards(unlisted, at)).toBe(0)
  })
  it('is null without a file', () => {
    expect(lastYearAwards(null, at)).toBeNull()
  })
  it('is null for a district with no data', () => {
    const noData = archive({ status: 'no-data', clubs: {} })
    expect(lastYearAwards(noData, at)).toBeNull()
  })
  it('is null for another year’s file', () => {
    const other = archive({ programYear: '2024-2025' })
    expect(lastYearAwards(other, at)).toBeNull()
  })
  it.each([
    ['listed', archive()],
    ['not listed', unlisted],
  ])('is null off last year’s roster, %s', (_name, file) => {
    expect(lastYearAwards(file, { ...at, onRoster: false })).toBeNull()
  })
  it('runs July to June for the chart', () => {
    expect(lastYearAwardsByMonth(archive(), club)).toEqual([
      1, 1, 1, 1, 1, 3, 7, 7, 7, 7, 7, 7,
    ])
    expect(lastYearAwardsByMonth(unlisted, club)).toEqual(new Array(12).fill(0))
    expect(lastYearAwardsByMonth(null, club)).toEqual(new Array(12).fill(null))
  })
})

describe('compareWithLastYear education', () => {
  const base = {
    viewedDate: '2026-12-20',
    basisDate: '2025-12-31',
    current: figures(),
    previous: figures(),
  }
  const sixth = (input: Parameters<typeof compareWithLastYear>[0]) =>
    compareWithLastYear(input).measures[5]

  it('is the sixth measure', () => {
    expect(sixth({ ...base, education: { now: 2, then: 3 } })).toEqual({
      id: 'education',
      now: 2,
      then: 3,
      verdict: '1 to match last December',
    })
  })
  it('treats 0 as a real figure', () => {
    expect(sixth({ ...base, education: { now: 2, then: 0 } })).toMatchObject({
      then: 0,
      verdict: '2 ahead of last December',
    })
    expect(sixth({ ...base, education: { now: 0, then: 0 } })).toMatchObject({
      verdict: 'Level with last December',
    })
  })
  it('gives no verdict without both years', () => {
    expect(sixth({ ...base, education: { now: 2, then: null } })).toMatchObject(
      { then: null, verdict: null }
    )
  })
  it('gives a new club no last-year figure', () => {
    expect(
      sixth({
        ...base,
        charterDate: '2026-02-01',
        education: { now: 2, then: 3 },
      })
    ).toMatchObject({ then: null, now: 2, verdict: null })
  })
})
