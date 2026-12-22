import { describe, it, expect } from 'vitest'
import type { DistrictReportsDataset } from '@taverns-red/shared-contracts'
import {
  summarizeClubCompliance,
  summarizeClubCoach,
  type ComplianceInput,
} from '../clubCompliance'

/**
 * #1790 — the club page's Compliance panel. Status strings are the ones in
 * D61's 2026-10-10 reports sidecar on the CDN (read 2026-10-11): officer list
 * "Received - MM/DD/YYYY" / "List Not Here"; dues "Verified complete -
 * MM/DD/YYYY" / "Low - …" / "Ineligible - …" / "**Renewals not here**"; CSP
 * "July 9, 2026" / "Not Submitted"; coach PENDING+active / AWARDED.
 * Visits come from the dashboard's divisionPerformance row ("1" / "0").
 */
const src = (reportType: string) => [
  { reportType, tableId: 'x', asOf: 'October 11, 2026' },
]

function dataset(
  overrides: Partial<Record<string, unknown>> = {}
): DistrictReportsDataset {
  return {
    districtId: '61',
    programYear: '2026-2027',
    generatedAt: '2026-10-11T09:05:12.053Z',
    sections: {
      officerList: {
        sources: src('officer-list'),
        records: [
          {
            club: '1009147',
            clubName: 'Los Amigos Online',
            division: 'D',
            area: '33',
            listStatus: 'Received - 05/25/2026',
            electionCadence: 'annual',
            officerListSubmitted: true,
          },
        ],
      },
      octoberDuesRenewal: {
        sources: src('dues-renewal'),
        records: [
          {
            club: '1009147',
            division: 'D',
            area: '33',
            renewalStatus: 'Verified complete - 08/03/2026',
            name: 'Los Amigos Online',
            location: 'Ottawa',
          },
        ],
      },
      aprilDuesRenewal: {
        sources: src('dues-renewal'),
        records: [
          {
            club: '1009147',
            division: 'D',
            area: '33',
            renewalStatus: 'Verified complete - 01/30/2026',
            name: 'Los Amigos Online',
            location: 'Ottawa',
          },
        ],
      },
      clubSuccessPlan: {
        sources: src('club-success-plan'),
        records: [
          {
            clubNumber: '1009147',
            division: 'D',
            area: '33',
            submissionDate: 'July 9, 2026',
            clubName: 'Los Amigos Online',
          },
        ],
      },
      coaches: {
        sources: src('coaches'),
        records: [
          {
            club: '1009147',
            clubName: 'Los Amigos Online',
            code: 'COACH',
            beginDate: '09/30/2026',
            status: 'PENDING',
            activeCoach: true,
          },
        ],
      },
      ...overrides,
    },
  } as unknown as DistrictReportsDataset
}

const base: ComplianceInput = {
  reports: dataset(),
  clubId: '01009147',
  divisionRecord: { 'Nov Visit award': '1', 'May Visit award': '0' },
  districtRecord: null,
  clubRecord: { 'Off. Trained Round 1': '5', 'Off. Trained Round 2': '2' },
  charterDate: '2009-01-01',
  programYear: '2026-2027',
  snapshotDate: '2026-10-10',
}

const row = (input: ComplianceInput, key: string) =>
  summarizeClubCompliance(input).find(r => r.key === key)

describe('summarizeClubCompliance', () => {
  it('lists officer list, dues, CSP, visits and officer training in a fixed order', () => {
    expect(summarizeClubCompliance(base).map(r => r.key)).toEqual([
      'officerList',
      'octoberDues',
      'aprilDues',
      'csp',
      'visitR1',
      'visitR2',
      'trainingR1',
      'trainingR2',
    ])
  })

  it('officer list received → ok with the date, and its report as source', () => {
    expect(row(base, 'officerList')).toEqual({
      key: 'officerList',
      label: 'Officer list',
      state: 'ok',
      value: 'Received May 25, 2026',
      source: 'Officer list report · October 11, 2026',
    })
  })

  it('officer list not here → warn', () => {
    const r = row(
      {
        ...base,
        reports: dataset({
          officerList: {
            sources: src('officer-list'),
            records: [
              {
                club: '1009147',
                clubName: '',
                division: 'D',
                area: '33',
                listStatus: 'List Not Here',
                electionCadence: 'annual',
                officerListSubmitted: false,
              },
            ],
          },
        }),
      },
      'officerList'
    )
    expect(r).toMatchObject({ state: 'warn', value: 'Not received' })
  })

  it('October dues verified this program year → ok', () => {
    expect(row(base, 'octoberDues')).toMatchObject({
      label: 'October dues',
      state: 'ok',
      value: 'Verified Aug 3, 2026',
    })
  })

  it.each([
    ['Low - Minimum requirement not yet met', 'warn', 'Minimum not yet met'],
    [
      'Ineligible - Minimum requirement not yet met',
      'bad',
      'Minimum not yet met (ineligible)',
    ],
    ['**Renewals not here**', 'warn', 'Not received'],
    ['Verified complete - 08/03/2025', 'warn', 'Not received'],
  ])('October dues "%s" → %s', (status, state, value) => {
    const r = row(
      {
        ...base,
        reports: dataset({
          octoberDuesRenewal: {
            sources: src('dues-renewal'),
            records: [
              {
                club: '1009147',
                division: 'D',
                area: '33',
                renewalStatus: status,
                name: '',
                location: '',
              },
            ],
          },
        }),
      },
      'octoberDues'
    )
    expect(r).toMatchObject({ state, value })
  })

  it("April dues are not yet due in October — last April's record is not this year's", () => {
    expect(row(base, 'aprilDues')).toMatchObject({
      label: 'April dues',
      state: 'neutral',
      value: 'Not yet due (April 2027)',
    })
  })

  it('April dues verified for this year in spring → ok', () => {
    const r = row(
      {
        ...base,
        snapshotDate: '2027-04-20',
        reports: dataset({
          aprilDuesRenewal: {
            sources: src('dues-renewal'),
            records: [
              {
                club: '1009147',
                division: 'D',
                area: '33',
                renewalStatus: 'Verified complete - 03/02/2027',
                name: '',
                location: '',
              },
            ],
          },
        }),
      },
      'aprilDues'
    )
    expect(r).toMatchObject({ state: 'ok', value: 'Verified Mar 2, 2027' })
  })

  it('CSP submitted → ok with its date', () => {
    expect(row(base, 'csp')).toMatchObject({
      label: 'Club Success Plan',
      state: 'ok',
      value: 'Submitted July 9, 2026',
    })
  })

  const notSubmitted = (extra: Partial<ComplianceInput> = {}) => ({
    ...base,
    ...extra,
    reports: dataset({
      clubSuccessPlan: {
        sources: src('club-success-plan'),
        records: [
          {
            clubNumber: '1009147',
            division: 'D',
            area: '33',
            submissionDate: 'Not Submitted',
            clubName: '',
          },
        ],
      },
    }),
  })

  it('CSP not submitted before the deadline → warn with the due date', () => {
    expect(
      row(notSubmitted({ snapshotDate: '2026-09-15' }), 'csp')
    ).toMatchObject({
      state: 'warn',
      value: 'Not submitted — due 30 September 2026',
    })
  })

  it('CSP not submitted after the deadline → bad, deadline passed', () => {
    expect(row(notSubmitted(), 'csp')).toMatchObject({
      state: 'bad',
      value: 'Not submitted — deadline 30 September 2026 passed',
    })
  })

  it('CSP for a club chartered after 1 April → automatic credit', () => {
    expect(
      row(
        notSubmitted({
          charterDate: '2027-04-15',
          snapshotDate: '2027-05-01',
        }),
        'csp'
      )
    ).toMatchObject({ state: 'ok', value: 'Automatic credit' })
  })

  it('visits read the dashboard row; source is the dashboard date', () => {
    expect(row(base, 'visitR1')).toEqual({
      key: 'visitR1',
      label: 'Round 1 club visit',
      state: 'ok',
      value: 'Completed',
      source: 'Dashboard · Oct 10, 2026',
    })
    expect(row(base, 'visitR2')).toMatchObject({
      state: 'neutral',
      value: 'Not yet recorded',
    })
  })

  it('accepts the lowercase "May visit award" field the CDN sometimes emits', () => {
    expect(
      row({ ...base, divisionRecord: { 'May visit award': '1' } }, 'visitR2')
    ).toMatchObject({ state: 'ok', value: 'Completed' })
  })

  /**
   * #3449 — officers trained per round, from the club's clubPerformance row
   * (`Off. Trained Round 1/2`, a count of the 7 officer roles). Information
   * only: the club health status does not read it. The round windows come
   * from analytics-core's dated rules table, keyed off the page's program
   * year and snapshot date.
   */
  describe('officer training (#3449)', () => {
    it('Round 1 after its window: the count, the DCP goal and the ended date', () => {
      expect(row(base, 'trainingR1')).toEqual({
        key: 'trainingR1',
        label: 'Round 1 officer training',
        state: 'ok',
        value: '5 of 7 trained (DCP needs 4) · Jun–Aug, ended Aug\u00a031',
        source: 'Dashboard · Oct 10, 2026',
      })
    })

    it('Round 2 while it is open: neutral below 4, with the due date', () => {
      expect(
        row({ ...base, snapshotDate: '2026-12-01' }, 'trainingR2')
      ).toEqual({
        key: 'trainingR2',
        label: 'Round 2 officer training',
        state: 'neutral',
        value: '2 of 7 trained (DCP needs 4) · Nov–Feb, due Feb\u00a028',
        source: 'Dashboard · Dec 1, 2026',
      })
    })

    it('Round 2 before it opens: no count, just when it opens and is due', () => {
      expect(row(base, 'trainingR2')).toEqual({
        key: 'trainingR2',
        label: 'Round 2 officer training',
        state: 'neutral',
        value: 'Opens Nov\u00a01 · due Feb\u00a028',
        source: 'Dashboard · Oct 10, 2026',
      })
    })

    it('Round 2 opens on Nov 1: the count shows from that day', () => {
      expect(
        row({ ...base, snapshotDate: '2026-10-31' }, 'trainingR2')?.value
      ).toBe('Opens Nov\u00a01 · due Feb\u00a028')
      expect(
        row({ ...base, snapshotDate: '2026-11-01' }, 'trainingR2')?.value
      ).toBe('2 of 7 trained (DCP needs 4) · Nov–Feb, due Feb\u00a028')
    })

    it('is still due on the last day of the round, and ended the day after', () => {
      expect(
        row({ ...base, snapshotDate: '2027-02-28' }, 'trainingR2')?.value
      ).toBe('2 of 7 trained (DCP needs 4) · Nov–Feb, due Feb\u00a028')
      expect(
        row({ ...base, snapshotDate: '2027-03-01' }, 'trainingR2')?.value
      ).toBe('2 of 7 trained (DCP needs 4) · Nov–Feb, ended Feb\u00a028')
    })

    it('Round 2 ends on Feb 29 in a leap year', () => {
      expect(
        row(
          { ...base, programYear: '2027-2028', snapshotDate: '2027-12-01' },
          'trainingR2'
        )?.value
      ).toBe('2 of 7 trained (DCP needs 4) · Nov–Feb, due Feb\u00a029')
    })

    it.each([
      ['4', 'ok'],
      ['3', 'neutral'],
      ['7', 'ok'],
      ['0', 'neutral'],
    ])('%s trained → %s (DCP goal 9 needs 4)', (count, state) => {
      expect(
        row(
          { ...base, clubRecord: { 'Off. Trained Round 1': count } },
          'trainingR1'
        )
      ).toMatchObject({
        state,
        value: `${count} of 7 trained (DCP needs 4) · Jun–Aug, ended Aug\u00a031`,
      })
    })

    // At 375px and 768px "due Feb 28" wrapped as "due Feb / 28". A
    // non-breaking space keeps each date's month and day on one line.
    it.each(['2026-10-10', '2026-12-01', '2027-03-15'])(
      'on %s no training date can break between month and day',
      snapshotDate => {
        for (const key of ['trainingR1', 'trainingR2']) {
          const value = row({ ...base, snapshotDate }, key)?.value ?? ''
          expect(value).toMatch(/[A-Z][a-z]{2}\u00a0\d/)
          expect(value).not.toMatch(/\b[A-Z][a-z]{2} \d/)
        }
      }
    )

    it('a missing column is "not available", never 0 trained', () => {
      const input = {
        ...base,
        clubRecord: { 'Off. Trained Round 1': '6' },
      }
      expect(row(input, 'trainingR1')).toMatchObject({ state: 'ok' })
      expect(row(input, 'trainingR2')).toEqual({
        key: 'trainingR2',
        label: 'Round 2 officer training',
        state: 'unknown',
        value: 'Not available for this date',
        source: '',
      })
    })
  })

  it('every row says "not available" — never a guess — when its source is absent', () => {
    const rows = summarizeClubCompliance({
      ...base,
      reports: null,
      divisionRecord: null,
      clubRecord: null,
    })
    expect(rows).toHaveLength(8)
    for (const r of rows) {
      expect(r).toMatchObject({
        state: 'unknown',
        value: 'Not available for this date',
        source: '',
      })
    }
  })
})

describe('summarizeClubCoach', () => {
  it('an active coach → active, with the start date (no names)', () => {
    expect(summarizeClubCoach(dataset(), '1009147')).toEqual({
      status: 'active',
      label: 'Active since Sep 30, 2026',
      source: 'Coaches report · October 11, 2026',
    })
  })

  it('a finished coaching assignment → awarded', () => {
    const r = summarizeClubCoach(
      dataset({
        coaches: {
          sources: src('coaches'),
          records: [
            {
              club: '1009147',
              clubName: '',
              code: 'COACH',
              beginDate: '12/09/2025',
              status: 'AWARDED',
              activeCoach: false,
            },
          ],
        },
      }),
      '1009147'
    )
    expect(r).toMatchObject({
      status: 'awarded',
      label: 'Coach award earned (began Dec 9, 2025)',
    })
  })

  it('no coach record → none; no coaches section → null', () => {
    expect(summarizeClubCoach(dataset(), '3045')).toMatchObject({
      status: 'none',
      label: 'No coach',
    })
    expect(summarizeClubCoach(null, '3045')).toBeNull()
  })
})

// #3634: the dashboard's marker and renewal count, on the Compliance panel.
describe('summarizeClubCompliance: dues from the dashboard figures', () => {
  const figures = (
    april: string,
    marker = '0',
    extra: Partial<ComplianceInput> = {}
  ): ComplianceInput => ({
    ...base,
    snapshotDate: '2026-12-21',
    districtRecord: { 'Oct. Ren.': '12', 'Apr. Ren.': april },
    divisionRecord: { 'October Renewals': '0', 'April Renewals': marker },
    ...extra,
  })

  it('8 or more renewals tick the row, from the district figures', () => {
    expect(row(figures('10'), 'aprilDues')).toEqual({
      key: 'aprilDues',
      label: 'April dues',
      state: 'ok',
      value: '10 paid, meets the minimum of 8',
      source: 'District performance report · Dec 21, 2026',
    })
  })

  it('under 8 before April 1 shows progress, not a warning', () => {
    for (const snapshotDate of ['2026-12-21', '2027-01-01', '2027-03-31']) {
      expect(
        row(figures('5', '0', { snapshotDate }), 'aprilDues')
      ).toMatchObject({
        state: 'neutral',
        value: 'Not yet due (April 2027) · 5 paid so far',
      })
    }
  })

  it('under 8 before October 1 shows progress', () => {
    const r = row(
      figures('0', '0', {
        snapshotDate: '2026-09-30',
        districtRecord: { 'Oct. Ren.': '3' },
      }),
      'octoberDues'
    )
    expect(r).toMatchObject({
      state: 'ok',
      value: 'Verified Aug 3, 2026',
    })
    const unverified = row(
      figures('0', '0', {
        snapshotDate: '2026-09-30',
        districtRecord: { 'Oct. Ren.': '3' },
        reports: dataset({
          octoberDuesRenewal: { sources: src('dues-renewal'), records: [] },
        }),
      }),
      'octoberDues'
    )
    expect(unverified).toMatchObject({
      state: 'neutral',
      value: 'Not yet due (October 2026) · 3 paid so far',
    })
  })

  it('marked verified with a date from last period → Verified, no date', () => {
    expect(row(figures('2', '1'), 'aprilDues')).toEqual({
      key: 'aprilDues',
      label: 'April dues',
      state: 'ok',
      value: 'Verified',
      source: 'Division performance report · Dec 21, 2026',
    })
  })

  it('marked verified with a date in this period → Verified with it', () => {
    const r = row(
      { ...figures('2'), divisionRecord: { 'October Renewals': '1' } },
      'octoberDues'
    )
    expect(r).toMatchObject({ state: 'ok', value: 'Verified Aug 3, 2026' })
  })

  it('ticks from the dashboard when the date has no dues report', () => {
    const none = { reports: null }
    expect(row(figures('9', '0', none), 'aprilDues')).toMatchObject({
      state: 'ok',
      value: '9 paid, meets the minimum of 8',
    })
    expect(
      row(
        figures('2', '0', { ...none, snapshotDate: '2027-04-01' }),
        'aprilDues'
      )
    ).toMatchObject({ state: 'unknown', source: '' })
  })

  it('a report dated in the window does not tick April before April 1', () => {
    const late = figures('6', '0', {
      reports: dataset({
        aprilDuesRenewal: {
          sources: src('dues-renewal'),
          records: [
            {
              club: '1009147',
              division: 'D',
              area: '33',
              renewalStatus: 'Verified complete - 12/02/2026',
              name: '',
              location: '',
            },
          ],
        },
      }),
    })
    expect(row(late, 'aprilDues')).toMatchObject({
      state: 'neutral',
      value: 'Not yet due (April 2027) · 6 paid so far',
    })
  })

  const aprilReport = (renewalStatus: string) =>
    dataset({
      aprilDuesRenewal: {
        sources: src('dues-renewal'),
        records: [
          {
            club: '1009147',
            division: 'D',
            area: '33',
            renewalStatus,
            name: '',
            location: '',
          },
        ],
      },
    })

  it('marked verified before April 1 shows no date from the report', () => {
    for (const snapshotDate of ['2026-12-21', '2027-03-31']) {
      const marked = figures('2', '1', {
        snapshotDate,
        reports: aprilReport('Verified complete - 12/02/2026'),
      })
      expect(row(marked, 'aprilDues')).toMatchObject({
        state: 'ok',
        value: 'Verified',
      })
    }
  })

  it('8 paid with a report date in the window reads as verified', () => {
    const both = figures('8', '0', {
      snapshotDate: '2027-04-10',
      reports: aprilReport('Verified complete - 04/02/2027'),
    })
    expect(row(both, 'aprilDues')).toMatchObject({
      state: 'ok',
      value: 'Verified Apr 2, 2027',
    })
  })

  it('without the columns April warns only from April 1', () => {
    for (const snapshotDate of ['2027-01-01', '2027-03-31']) {
      expect(row({ ...base, snapshotDate }, 'aprilDues')).toMatchObject({
        state: 'neutral',
        value: 'Not yet due (April 2027)',
      })
    }
    expect(
      row({ ...base, snapshotDate: '2027-04-01' }, 'aprilDues')
    ).toMatchObject({ state: 'warn', value: 'Not received' })
    expect(row(base, 'aprilDues')).toMatchObject({
      value: 'Not yet due (April 2027)',
      source: 'Dues renewal report · October 11, 2026',
    })
  })
})
