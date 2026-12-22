import { describe, expect, it } from 'vitest'

import {
  classifyDuesRenewal,
  readDuesFigures,
  parseProspectStage,
  sponsorMentorRole,
  usDateToIso,
} from '../index.js'

/**
 * #2012 — the daily-reports vocabulary, shared by the frontend's per-district
 * views (#1794, #1954) and the pipeline's region/world rollups, so a region
 * total and the district pages it sums can never read TI's text two ways.
 * Strings are the recorded live vocabulary (D61, prod
 * `snapshots/2026-10-15/district_61_reports.json`).
 */

describe('usDateToIso', () => {
  it('reads the first MM/DD/YYYY in the text', () => {
    expect(usDateToIso('Verified complete - 08/03/2026')).toBe('2026-08-03')
    expect(usDateToIso('Received - 5/7/2026')).toBe('2026-05-07')
    expect(usDateToIso('**Renewals not here**')).toBeNull()
  })
})

describe('parseProspectStage', () => {
  it('splits the stage from the run-on payment text', () => {
    expect(
      parseProspectStage(
        '#1 Application to Organize Complete - 04/15/2025Payment Complete - 04/19/2025'
      )
    ).toEqual({
      recognised: true,
      stageNumber: 1,
      stageLabel: 'Application to Organize',
      stageDate: '2025-04-15',
      payment: 'complete',
      paymentDate: '2025-04-19',
      raw: '#1 Application to Organize Complete - 04/15/2025Payment Complete - 04/19/2025',
    })
  })

  it('reads an incomplete payment', () => {
    expect(
      parseProspectStage(
        '#1 Application to Organize Complete - 03/21/2026Payment Incomplete'
      )
    ).toMatchObject({ recognised: true, payment: 'incomplete' })
  })

  it('reads a stage without a date, and a dash without spaces', () => {
    expect(parseProspectStage('#2 Charter Paperwork Incomplete')).toMatchObject(
      { recognised: true, stageNumber: 2, stageLabel: 'Charter Paperwork' }
    )
    expect(
      parseProspectStage('#3 Demo Meeting Complete-5/7/2026')
    ).toMatchObject({
      stageNumber: 3,
      stageLabel: 'Demo Meeting',
      stageDate: '2026-05-07',
    })
    expect(parseProspectStage('#1 ')).toMatchObject({ recognised: false })
  })

  // #2142 — TI lists every step a prospect has reached in one cell, run
  // together once the `<br>` is stripped. Recorded from prod
  // `snapshots/2026-10-18/district_{31,53,216}_reports.json` (prospect cell
  // only). The furthest (highest-numbered) step is the club's current stage.
  describe('multi-step prospect text (#2142)', () => {
    it('reads the furthest step, its date, and the payment', () => {
      expect(
        parseProspectStage(
          '#1 Application to Organize Complete - 07/20/2026#4 Officer Info Incomplete - 08/03/2026#5 Club Info Incomplete - 08/03/2026#6 Constitution & Bylaws Incomplete - 08/03/2026Payment Complete - 07/20/2026'
        )
      ).toMatchObject({
        recognised: true,
        stageNumber: 6,
        stageLabel: 'Constitution & Bylaws',
        stageDate: '2026-08-03',
        payment: 'complete',
        paymentDate: '2026-07-20',
      })
    })

    it('reads a two-step cell', () => {
      expect(
        parseProspectStage(
          '#1 Application to Organize Complete - 07/16/2025#4 Officer Info Complete - 07/16/2025Payment Complete - 07/18/2025'
        )
      ).toMatchObject({
        recognised: true,
        stageNumber: 4,
        stageLabel: 'Officer Info',
        stageDate: '2025-07-16',
        payment: 'complete',
        paymentDate: '2025-07-18',
      })
    })

    it('reads steps without dates and space-separated steps', () => {
      expect(
        parseProspectStage(
          '#1 Application to Organize Complete - 03/12/2025#2 Certificate & Remit Incomplete #3 Roster Incomplete #4 Officer Info Complete - 06/02/2025#5 Club Info Complete - 04/25/2025#6 Constitution & Bylaws Complete - 06/02/2025Payment Complete - 03/17/2025'
        )
      ).toMatchObject({
        recognised: true,
        stageNumber: 6,
        stageLabel: 'Constitution & Bylaws',
        stageDate: '2025-06-02',
        payment: 'complete',
        paymentDate: '2025-03-17',
      })
    })

    it('never yields a label carrying another step', () => {
      const p = parseProspectStage(
        '#1 Application to Organize Complete - 07/20/2026#4 Officer Info'
      )
      expect(p).toMatchObject({ stageNumber: 4, stageLabel: 'Officer Info' })
    })
  })

  it('runs in linear time on hostile whitespace (CodeQL js/polynomial-redos)', () => {
    const hostile = `#0 a${' '.repeat(50_000)}x`
    const t = performance.now()
    parseProspectStage(hostile)
    parseProspectStage(`#0 ${' '.repeat(50_000)}`)
    expect(performance.now() - t).toBeLessThan(200)
  })

  it('keeps unrecognised text raw instead of guessing', () => {
    expect(parseProspectStage('Something new from TI')).toEqual({
      recognised: false,
      raw: 'Something new from TI',
    })
  })
})

describe('sponsorMentorRole', () => {
  it('maps the four recorded codes, the U suffix included', () => {
    expect(sponsorMentorRole('SPONSOR')).toBe('sponsors')
    expect(sponsorMentorRole('SPONSORU')).toBe('sponsors')
    expect(sponsorMentorRole(' mentor ')).toBe('mentors')
    expect(sponsorMentorRole('MENTORU')).toBe('mentors')
  })

  it('never guesses an unknown code into a role', () => {
    expect(sponsorMentorRole('COACH')).toBe('other')
  })
})

describe('classifyDuesRenewal', () => {
  const at = (
    status: string,
    season: 'october' | 'april',
    snapshotDate = '2026-10-15'
  ) =>
    classifyDuesRenewal({
      status,
      season,
      programYear: '2026-2027',
      snapshotDate,
    })

  it('counts a verification inside the period window', () => {
    expect(at('Verified complete - 08/03/2026', 'october')).toBe('verified')
  })

  it('a verification left over from the last period is not received', () => {
    // The October window opens 1 June of the PY's first year.
    expect(at('Verified complete - 05/30/2026', 'october')).toBe('notReceived')
    expect(at('**Renewals not here**', 'october')).toBe('notReceived')
  })

  it('reads the minimum-not-met statuses', () => {
    expect(at('Low - Minimum requirement not yet met', 'october')).toBe('low')
    expect(at('Ineligible - Minimum requirement not yet met', 'october')).toBe(
      'ineligible'
    )
  })

  it('April is not yet due before 1 April of the PY second year', () => {
    expect(at('Verified complete - 01/20/2026', 'april')).toBe('notYetDue')
    expect(at('**Renewals not here**', 'april')).toBe('notYetDue')
    expect(at('Verified complete - 02/01/2027', 'april', '2027-02-10')).toBe(
      'notYetDue'
    )
    expect(at('Verified complete - 02/01/2027', 'april', '2027-04-10')).toBe(
      'verified'
    )
    expect(at('Verified complete - 01/20/2026', 'april', '2027-04-10')).toBe(
      'notReceived'
    )
  })

  it('keeps any other status as other, never a guess', () => {
    expect(at('Something new', 'october')).toBe('other')
  })
})

// #3634: verified marker, then 8 paid, then not yet due, then the report.
describe('classifyDuesRenewal with the dashboard figures', () => {
  const NOT_HERE = '**Renewals not here**'
  type Season = 'october' | 'april'
  const at = (
    season: Season,
    snapshotDate: string,
    figures: { markedVerified?: boolean; renewals?: number | null } = {},
    status = NOT_HERE
  ) =>
    classifyDuesRenewal({
      status,
      season,
      programYear: '2026-2027',
      snapshotDate,
      ...figures,
    })

  it.each<[Season, string]>([
    ['october', '2026-09-15'],
    ['october', '2026-11-15'],
    ['april', '2026-12-21'],
    ['april', '2027-05-15'],
  ])('%s on %s: the verified marker ticks it', (season, date) => {
    expect(at(season, date, { markedVerified: true, renewals: 0 })).toBe(
      'verified'
    )
    expect(at(season, date, { markedVerified: true, renewals: 12 })).toBe(
      'verified'
    )
    expect(at(season, date, { markedVerified: true })).toBe('verified')
  })

  it('reads an early October verification, dated last spring, as verified', () => {
    const early = 'Verified complete - 03/10/2026'
    expect(
      at('october', '2026-10-15', { markedVerified: true, renewals: 3 }, early)
    ).toBe('verified')
  })

  it.each<[Season, string]>([
    ['october', '2026-09-15'],
    ['october', '2026-11-15'],
    ['april', '2026-12-21'],
    ['april', '2027-05-15'],
  ])('%s on %s: 8 renewals are the minimum paid', (season, date) => {
    const unmarked = { markedVerified: false }
    expect(at(season, date, { ...unmarked, renewals: 8 })).toBe('minimumPaid')
    expect(at(season, date, { ...unmarked, renewals: 7 })).not.toBe(
      'minimumPaid'
    )
  })

  it.each<[Season, string, string]>([
    ['october', '2026-09-30', 'notYetDue'],
    ['october', '2026-10-01', 'notReceived'],
    ['april', '2026-12-31', 'notYetDue'],
    ['april', '2027-01-01', 'notYetDue'],
    ['april', '2027-03-31', 'notYetDue'],
    ['april', '2027-04-01', 'notReceived'],
  ])('%s under 8 on %s reads %s', (season, date, state) => {
    expect(at(season, date, { markedVerified: false, renewals: 5 })).toBe(state)
    expect(at(season, date, { markedVerified: false, renewals: 0 })).toBe(state)
  })

  it('before April 1 the report date never ticks April', () => {
    // A late verification of April 2026 is dated inside the 2027 window.
    const late = 'Verified complete - 12/02/2026'
    for (const markedVerified of [false, undefined]) {
      for (const date of ['2026-12-21', '2027-03-31']) {
        const under = { markedVerified, renewals: 6 }
        expect(at('april', date, under, late)).toBe('notYetDue')
        expect(at('april', date, { markedVerified }, late)).toBe('notYetDue')
      }
    }
    expect(at('april', '2026-12-21', { renewals: 8 }, late)).toBe('minimumPaid')
  })

  it('from April 1 an in-window verification counts without the marker', () => {
    const status = 'Verified complete - 03/15/2027'
    const under = { markedVerified: false, renewals: 3 }
    expect(at('april', '2027-04-01', under, status)).toBe('verified')
    expect(at('april', '2027-04-01', {}, status)).toBe('verified')
  })

  it('8 paid with an in-window verification is verified, not minimum paid', () => {
    const paid = { markedVerified: false, renewals: 8 }
    expect(
      at('october', '2026-09-15', paid, 'Verified complete - 08/03/2026')
    ).toBe('verified')
    expect(
      at('april', '2027-04-10', paid, 'Verified complete - 04/02/2027')
    ).toBe('verified')
  })

  it('keeps an October verification inside the window that has no marker', () => {
    const figures = { markedVerified: false, renewals: 3 }
    expect(
      at('october', '2026-09-15', figures, 'Verified complete - 08/03/2026')
    ).toBe('verified')
  })

  it('without a count, October keeps the old behaviour', () => {
    for (const renewals of [null, undefined]) {
      expect(at('october', '2026-09-15', { renewals })).toBe('notReceived')
    }
  })

  it('without a count April is not yet due until April 1', () => {
    const stale = [
      '**Renewals not here**',
      'Low - Minimum requirement not yet met',
      'Ineligible - Minimum requirement not yet met',
    ]
    for (const renewals of [null, undefined]) {
      for (const status of stale) {
        for (const date of ['2026-12-31', '2027-01-01', '2027-03-31']) {
          expect(at('april', date, { renewals }, status)).toBe('notYetDue')
        }
      }
      expect(at('april', '2027-04-01', { renewals })).toBe('notReceived')
    }
  })

  it('treats a New Club record like any other before the due date', () => {
    const status = 'New Club'
    const under = { markedVerified: false, renewals: 2 }
    expect(at('october', '2026-09-15', under, status)).toBe('notYetDue')
    for (const date of ['2026-12-31', '2027-01-01', '2027-03-31']) {
      expect(at('april', date, under, status)).toBe('notYetDue')
    }
    expect(at('april', '2027-04-01', under, status)).toBe('other')
    expect(at('april', '2027-02-10', { renewals: 9 }, status)).toBe(
      'minimumPaid'
    )
    expect(at('april', '2027-02-10', { markedVerified: true }, status)).toBe(
      'verified'
    )
  })
})

describe('readDuesFigures', () => {
  const districtRow = { 'Oct. Ren.': '11', 'Apr. Ren.': '5', 'Late Ren.': '4' }
  const divisionRow = { 'October Renewals': '1', 'April Renewals': '0' }

  it("reads each season's count and marker, late renewals left out", () => {
    expect(readDuesFigures('october', districtRow, divisionRow)).toEqual({
      renewals: 11,
      markedVerified: true,
    })
    expect(readDuesFigures('april', districtRow, divisionRow)).toEqual({
      renewals: 5,
      markedVerified: false,
    })
  })

  it('a missing row, column or blank cell is unknown, never 0', () => {
    const unknown = { renewals: null, markedVerified: false }
    expect(readDuesFigures('april', null, undefined)).toEqual(unknown)
    expect(readDuesFigures('april', {}, {})).toEqual(unknown)
    expect(readDuesFigures('april', { 'Apr. Ren.': '' }, {})).toEqual(unknown)
    expect(readDuesFigures('april', { 'Apr. Ren.': 'n/a' }, {})).toEqual(
      unknown
    )
  })
})
