/**
 * ClubEligibilityUtils Tests
 *
 * TDD: Red phase — written before the implementation exists.
 * Tests the three shared club eligibility functions extracted from
 * ClubHealthAnalyticsModule, DistinguishedClubAnalyticsModule, and
 * AreaDivisionRecognitionModule.
 */

import { describe, it, expect } from 'vitest'
import {
  calculateNetGrowth,
  classifyClubHealth,
  determineDistinguishedLevel,
  determineDistinguishedLevelAtSnapshot,
  distinguishedMembershipBasis,
  getCSPStatus,
  getConfirmedDistinguishedLevel,
  isClubSmedleyAvailable,
  isCspRequired,
  cspDueDate,
  isCspOverdue,
  isDistinguishedProvisional,
  CSP_REQUIRED_FROM_PROGRAM_YEAR,
} from './ClubEligibilityUtils.js'
import type { ClubStatistics } from '../interfaces.js'

/**
 * Helper to create a minimal ClubStatistics object for testing.
 * Only the fields relevant to eligibility functions are required.
 */
function makeClub(overrides: Partial<ClubStatistics> = {}): ClubStatistics {
  return {
    clubId: '1234',
    clubName: 'Test Club',
    divisionId: 'A',
    areaId: '1',
    membershipCount: 20,
    paymentsCount: 10,
    dcpGoals: 5,
    status: 'Active',
    divisionName: 'Division A',
    areaName: 'Area 1',
    octoberRenewals: 5,
    aprilRenewals: 5,
    newMembers: 3,
    membershipBase: 18,
    ...overrides,
  }
}

// ============================================================
// calculateNetGrowth
// ============================================================

describe('calculateNetGrowth', () => {
  it('should return currentMembers - membershipBase for normal values', () => {
    const club = makeClub({ membershipCount: 25, membershipBase: 20 })
    expect(calculateNetGrowth(club)).toBe(5)
  })

  it('should return 0 when membership equals base', () => {
    const club = makeClub({ membershipCount: 20, membershipBase: 20 })
    expect(calculateNetGrowth(club)).toBe(0)
  })

  it('should return negative value when membership declined', () => {
    const club = makeClub({ membershipCount: 15, membershipBase: 20 })
    expect(calculateNetGrowth(club)).toBe(-5)
  })

  it('should treat membershipBase 0 as zero', () => {
    const club = makeClub({ membershipCount: 10, membershipBase: 0 })
    expect(calculateNetGrowth(club)).toBe(10)
  })
})

// ============================================================
// determineDistinguishedLevel
// ============================================================

describe('determineDistinguishedLevel', () => {
  // ---- Smedley Distinguished: 10 goals + 25 members ----

  it('should return Smedley for 10 goals and 25 members', () => {
    expect(determineDistinguishedLevel(10, 25, 0)).toBe('Smedley')
  })

  it('should return Smedley for exceeding thresholds', () => {
    expect(determineDistinguishedLevel(10, 30, 0)).toBe('Smedley')
  })

  // ---- President's Distinguished: 9 goals + 20 members ----
  // BUG FIX: Must return 'President' (not 'Presidents') to match DistinguishedLevel type

  it('should return President for 9 goals and 20 members', () => {
    expect(determineDistinguishedLevel(9, 20, 0)).toBe('President')
  })

  it('should return President for 9 goals and 24 members (not Smedley — needs 25)', () => {
    expect(determineDistinguishedLevel(9, 24, 0)).toBe('President')
  })

  it('should NOT return Presidents (with trailing s)', () => {
    // This test explicitly guards against the Bug 1 regression
    const result = determineDistinguishedLevel(9, 20, 0)
    expect(result).not.toBe('Presidents')
  })

  // ---- Select Distinguished: 7 goals + (20 members OR net growth >= 5) ----

  it('should return Select for 7 goals and 20 members', () => {
    expect(determineDistinguishedLevel(7, 20, 0)).toBe('Select')
  })

  it('should return Select for 7 goals and net growth 5 (membership below 20)', () => {
    expect(determineDistinguishedLevel(7, 15, 5)).toBe('Select')
  })

  it('should return Select for 8 goals and 20 members (below President threshold)', () => {
    expect(determineDistinguishedLevel(8, 20, 0)).toBe('Select')
  })

  // ---- Distinguished: 5 goals + (20 members OR net growth >= 3) ----

  it('should return Distinguished for 5 goals and 20 members', () => {
    expect(determineDistinguishedLevel(5, 20, 0)).toBe('Distinguished')
  })

  it('should return Distinguished for 5 goals and net growth 3 (membership below 20)', () => {
    expect(determineDistinguishedLevel(5, 15, 3)).toBe('Distinguished')
  })

  it('should return Distinguished for 6 goals and 20 members', () => {
    expect(determineDistinguishedLevel(6, 20, 0)).toBe('Distinguished')
  })

  // ---- NotDistinguished ----

  it('should return NotDistinguished for 4 goals (below 5 threshold)', () => {
    expect(determineDistinguishedLevel(4, 25, 10)).toBe('NotDistinguished')
  })

  it('should return NotDistinguished for 5 goals but insufficient membership and growth', () => {
    expect(determineDistinguishedLevel(5, 15, 2)).toBe('NotDistinguished')
  })

  it('should return NotDistinguished for 0 goals', () => {
    expect(determineDistinguishedLevel(0, 30, 10)).toBe('NotDistinguished')
  })

  // ---- Boundary value tests ----

  it('should return Distinguished at exact boundary (5 goals, 20 members)', () => {
    expect(determineDistinguishedLevel(5, 20, 0)).toBe('Distinguished')
  })

  it('should return Select at exact boundary (7 goals, net growth 5, low membership)', () => {
    expect(determineDistinguishedLevel(7, 10, 5)).toBe('Select')
  })

  it('should return Distinguished (not Select) when net growth is 4 (Select needs 5)', () => {
    // 7 goals + net growth 4: doesn't qualify for Select (needs 5),
    // but DOES qualify for Distinguished (needs 3)
    expect(determineDistinguishedLevel(7, 15, 4)).toBe('Distinguished')
  })

  it('should return NotDistinguished when Distinguished net growth is 2 (needs 3)', () => {
    expect(determineDistinguishedLevel(5, 15, 2)).toBe('NotDistinguished')
  })

  // ---- Highest applicable level wins ----

  it('should return Smedley over President when both qualify', () => {
    // 10 goals, 25 members qualifies for all levels; Smedley wins
    expect(determineDistinguishedLevel(10, 25, 10)).toBe('Smedley')
  })

  it('should return President over Select when both qualify', () => {
    // 9 goals, 20 members qualifies for President, Select, Distinguished
    expect(determineDistinguishedLevel(9, 20, 10)).toBe('President')
  })
})

// ============================================================
// Per-program-year club ruleset (#1406)
//
// The club Smedley rung was introduced for PY 2025-2026. Before that
// year the ladder topped out at President's Distinguished, so a club
// with 10 goals and 25+ members earned President's — not a tier that
// did not exist. Sibling of the district-side rulesetForProgramYear
// (#1116 item 5).
// ============================================================

describe('determineDistinguishedLevel — per program year (#1406)', () => {
  const smedleyQualifying = { goals: 10, members: 25, netGrowth: 10 }

  it.each([['2019-2020'], ['2022-2023'], ['2024-2025']])(
    'awards President (not Smedley) in %s — the rung did not exist yet',
    programYear => {
      expect(
        determineDistinguishedLevel(
          smedleyQualifying.goals,
          smedleyQualifying.members,
          smedleyQualifying.netGrowth,
          programYear
        )
      ).toBe('President')
    }
  )

  it.each([['2025-2026'], ['2026-2027'], ['2030-2031']])(
    'awards Smedley in %s — the rung exists from 2025-26 onward',
    programYear => {
      expect(
        determineDistinguishedLevel(
          smedleyQualifying.goals,
          smedleyQualifying.members,
          smedleyQualifying.netGrowth,
          programYear
        )
      ).toBe('Smedley')
    }
  )

  it('leaves the lower rungs unchanged before 2025-26', () => {
    expect(determineDistinguishedLevel(9, 20, 0, '2024-2025')).toBe('President')
    expect(determineDistinguishedLevel(7, 15, 5, '2024-2025')).toBe('Select')
    expect(determineDistinguishedLevel(5, 15, 3, '2024-2025')).toBe(
      'Distinguished'
    )
    expect(determineDistinguishedLevel(4, 25, 10, '2024-2025')).toBe(
      'NotDistinguished'
    )
  })

  it('falls back to current rules when the program year is omitted', () => {
    expect(determineDistinguishedLevel(10, 25, 0)).toBe('Smedley')
  })

  it('falls back to current rules for an unparseable program year', () => {
    expect(determineDistinguishedLevel(10, 25, 0, 'not-a-year')).toBe('Smedley')
  })

  it('reports Smedley availability per program year', () => {
    expect(isClubSmedleyAvailable('2024-2025')).toBe(false)
    expect(isClubSmedleyAvailable('2025-2026')).toBe(true)
    expect(isClubSmedleyAvailable('2026-2027')).toBe(true)
    // Omitted / unparseable → current rules, matching the district side.
    expect(isClubSmedleyAvailable()).toBe(true)
    expect(isClubSmedleyAvailable('not-a-year')).toBe(true)
  })
})

describe('getConfirmedDistinguishedLevel — per program year (#1406)', () => {
  it('confirms President, not Smedley, before 2025-26', () => {
    expect(getConfirmedDistinguishedLevel(10, 25, 20, '2024-2025')).toBe(
      'President'
    )
  })

  it('confirms Smedley from 2025-26 onward', () => {
    expect(getConfirmedDistinguishedLevel(10, 25, 20, '2025-2026')).toBe(
      'Smedley'
    )
  })
})

// ============================================================
// getCSPStatus
// ============================================================

describe('getCSPStatus', () => {
  it('should return true when cspSubmitted is true', () => {
    const club = makeClub({ cspSubmitted: true })
    expect(getCSPStatus(club)).toBe(true)
  })

  it('should return false when cspSubmitted is false', () => {
    const club = makeClub({ cspSubmitted: false })
    expect(getCSPStatus(club)).toBe(false)
  })

  it('should return true when cspSubmitted is undefined (pre-2025 data)', () => {
    const club = makeClub() // no cspSubmitted field
    expect(getCSPStatus(club)).toBe(true)
  })

  it('should return true regardless of other club properties when CSP submitted', () => {
    const club = makeClub({
      membershipCount: 0,
      dcpGoals: 0,
      cspSubmitted: true,
    })
    expect(getCSPStatus(club)).toBe(true)
  })

  it('should return false regardless of strong performance when CSP not submitted', () => {
    const club = makeClub({
      membershipCount: 30,
      dcpGoals: 10,
      cspSubmitted: false,
    })
    expect(getCSPStatus(club)).toBe(false)
  })
})

// ============================================================
// isCspRequired (#1555)
// ============================================================

/**
 * A Club Success Plan has been a prerequisite for ANY Distinguished level
 * since program year 2025-26. Before that the dashboard had no CSP column at
 * all, and `getCSPStatus` normalises the absent field to `true` — so the
 * per-club boolean cannot tell "submitted" from "not tracked that year". The
 * page-owned program year (R3) is the only honest gate, and this helper is
 * the single home for that boundary (lessons 61/76).
 */
describe('isCspRequired', () => {
  it('pins the boundary constant to the first CSP-required program year', () => {
    expect(CSP_REQUIRED_FROM_PROGRAM_YEAR).toBe('2025-2026')
  })

  it('is false for program years before 2025-2026', () => {
    expect(isCspRequired('2024-2025')).toBe(false)
    expect(isCspRequired('2019-2020')).toBe(false)
  })

  it('is true from 2025-2026 onward', () => {
    expect(isCspRequired('2025-2026')).toBe(true)
    expect(isCspRequired('2026-2027')).toBe(true)
    expect(isCspRequired('2030-2031')).toBe(true)
  })

  it('treats an omitted year as current rules (mirrors getConfirmedDistinguishedLevel)', () => {
    expect(isCspRequired(undefined)).toBe(true)
    expect(isCspRequired()).toBe(true)
  })
})

// ============================================================
// cspDueDate / isCspOverdue (#1565)
// ============================================================

/**
 * Per-club Club Success Plan due date, from the Distinguished Club Program
 * (Item 1111, Rev. 06/2026, pp. 5 and 11):
 *
 * | Club                    | CSP due                 | Not filed by then                 |
 * | ----------------------- | ----------------------- | --------------------------------- |
 * | Existing                | 30 September            | Cannot earn Distinguished this PY |
 * | Chartered in-year       | charter date + 90 days  | Cannot earn Distinguished this PY |
 * | Chartered after 1 April | n/a — automatic credit  | (never listed)                    |
 *
 * The program year is the caller's (R3); the club's `charterDate` is the only
 * row field read. `null` means automatic credit.
 */
describe('cspDueDate (#1565)', () => {
  it('is 30 September of the program year for an existing club', () => {
    expect(cspDueDate({ charterDate: '2000-06-01' }, '2026-2027')).toBe(
      '2026-09-30'
    )
    expect(cspDueDate({ charterDate: '2000-06-01' }, '2025-2026')).toBe(
      '2025-09-30'
    )
  })

  it('treats a club with no charter date as existing (30 September)', () => {
    expect(cspDueDate({}, '2026-2027')).toBe('2026-09-30')
    expect(cspDueDate({ charterDate: undefined }, '2026-2027')).toBe(
      '2026-09-30'
    )
  })

  it('treats an unparseable charter date as existing rather than guessing', () => {
    expect(cspDueDate({ charterDate: 'unknown' }, '2026-2027')).toBe(
      '2026-09-30'
    )
    expect(cspDueDate({ charterDate: '' }, '2026-2027')).toBe('2026-09-30')
  })

  it('is charter date + 90 days for a club chartered during the program year', () => {
    // 2026-12-01 + 90 days = 2027-03-01 (30 + 31 + 28 = 89 → 1 March)
    expect(cspDueDate({ charterDate: '2026-12-01' }, '2026-2027')).toBe(
      '2027-03-01'
    )
    // TENE Toastmasters, D61: chartered 2025-12-01 → due 2026-03-01
    expect(cspDueDate({ charterDate: '2025-12-01' }, '2025-2026')).toBe(
      '2026-03-01'
    )
  })

  it('applies +90 days even when that lands before 30 September (the rule is literal)', () => {
    // Chartered on the first day of the year: 1 July + 90 days = 29 September.
    expect(cspDueDate({ charterDate: '2026-07-01' }, '2026-2027')).toBe(
      '2026-09-29'
    )
  })

  it('adds 90 calendar days across a leap day', () => {
    // 2028 is a leap year: 2028-01-15 + 90 = 2028-04-14 (16 + 29 + 31 + 14)
    expect(cspDueDate({ charterDate: '2028-01-15' }, '2027-2028')).toBe(
      '2028-04-14'
    )
  })

  it('is null (automatic credit) for a club chartered after 1 April of the program year', () => {
    expect(cspDueDate({ charterDate: '2027-04-02' }, '2026-2027')).toBeNull()
    expect(cspDueDate({ charterDate: '2027-05-22' }, '2026-2027')).toBeNull()
    expect(cspDueDate({ charterDate: '2027-06-30' }, '2026-2027')).toBeNull()
  })

  it('boundary: chartered ON 1 April is not "after" it — due 30 June (+90 days)', () => {
    expect(cspDueDate({ charterDate: '2027-04-01' }, '2026-2027')).toBe(
      '2027-06-30'
    )
  })

  it('boundary: chartered 31 March is in-year, +90 days = 29 June', () => {
    expect(cspDueDate({ charterDate: '2027-03-31' }, '2026-2027')).toBe(
      '2027-06-29'
    )
  })

  it('a club chartered after 1 April of the PRIOR year is an existing club this year', () => {
    // Club Toastmasters de Drummondville (D61): chartered 2026-04-17 —
    // automatic credit for 2025-26, but held to 30 September for 2026-27.
    expect(cspDueDate({ charterDate: '2026-04-17' }, '2025-2026')).toBeNull()
    expect(cspDueDate({ charterDate: '2026-04-17' }, '2026-2027')).toBe(
      '2026-09-30'
    )
  })

  it('boundary: chartered 30 June (last day of the prior year) is existing; 1 July is in-year', () => {
    expect(cspDueDate({ charterDate: '2026-06-30' }, '2026-2027')).toBe(
      '2026-09-30'
    )
    expect(cspDueDate({ charterDate: '2026-07-01' }, '2026-2027')).toBe(
      '2026-09-29'
    )
  })
})

/**
 * "On and after the day following" the due date the plan is late: the club
 * has lost Distinguished eligibility for the year. Both inputs are ISO dates
 * so the compare is lexical and needs no clock (R3).
 */
describe('isCspOverdue (#1565)', () => {
  it('is false on or before the due date', () => {
    expect(isCspOverdue('2026-09-30', '2026-09-11')).toBe(false)
    expect(isCspOverdue('2026-09-30', '2026-09-30')).toBe(false)
  })

  it('is true from the day after the due date', () => {
    expect(isCspOverdue('2026-09-30', '2026-10-01')).toBe(true)
    expect(isCspOverdue('2026-09-30', '2027-06-30')).toBe(true)
  })
})

describe('isDistinguishedProvisional', () => {
  it('returns true for pre-April Distinguished club with 0 april renewals', () => {
    expect(isDistinguishedProvisional('Distinguished', 0, 15, 3)).toBe(true)
  })

  it('returns false for pre-April club with enough april renewals (>= 20)', () => {
    expect(isDistinguishedProvisional('Distinguished', 20, 15, 3)).toBe(false)
  })

  it('returns false for pre-April club qualifying on net growth via april renewals', () => {
    // membershipBase=15, aprilRenewals=18 → net growth = 3
    expect(isDistinguishedProvisional('Distinguished', 18, 15, 3)).toBe(false)
  })

  it('returns true for pre-April club qualifying on memberCount but not aprilRenewals', () => {
    // Club has 22 members (qualifies) but only 10 april renewals (not enough)
    // net growth from renewals: 10 - 15 = -5 (not enough)
    expect(isDistinguishedProvisional('Select', 10, 15, 2)).toBe(true)
  })

  it('returns false for post-April data (dataMonth >= 4)', () => {
    // Even with 0 april renewals, post-April data is confirmed
    expect(isDistinguishedProvisional('Distinguished', 0, 15, 4)).toBe(false)
  })

  it('returns false for post-April data in later months', () => {
    expect(isDistinguishedProvisional('Distinguished', 0, 15, 6)).toBe(false)
  })

  it('returns false for NotDistinguished clubs regardless of data month', () => {
    expect(isDistinguishedProvisional('NotDistinguished', 0, 15, 2)).toBe(false)
  })

  it('returns true for Smedley-level club pre-April without confirmed members', () => {
    expect(isDistinguishedProvisional('Smedley', 5, 15, 1)).toBe(true)
  })

  it('returns false for pre-April club where april renewals exactly meet threshold', () => {
    // membershipBase=17, aprilRenewals=20 → meets 20 threshold
    expect(isDistinguishedProvisional('Distinguished', 20, 17, 3)).toBe(false)
  })

  it('handles July (dataMonth=7) as pre-April in program year context', () => {
    // July is the start of the program year — definitely pre-April
    expect(isDistinguishedProvisional('Distinguished', 0, 15, 7)).toBe(true)
  })

  // ---- Level-specific thresholds (#296) ----

  it('returns true for Smedley with 23 renewals (needs 25, no growth alternative)', () => {
    // Smedley requires 25 members — no net growth shortcut
    expect(isDistinguishedProvisional('Smedley', 23, 15, 2)).toBe(true)
  })

  it('returns false for Smedley with 25 renewals', () => {
    expect(isDistinguishedProvisional('Smedley', 25, 15, 2)).toBe(false)
  })

  it('returns true for President with 19 renewals even with high net growth', () => {
    // President requires 20 members — no net growth alternative
    // renewals=19, base=10, netGrowth=9 — growth doesn't help President
    expect(isDistinguishedProvisional('President', 19, 10, 2)).toBe(true)
  })

  it('returns false for President with 20 renewals', () => {
    expect(isDistinguishedProvisional('President', 20, 15, 2)).toBe(false)
  })

  it('returns false for Select with 18 renewals but net growth >= 5', () => {
    // Select allows net growth alternative >= 5
    // renewals=18, base=10 → confirmedNetGrowth=8 >= 5
    expect(isDistinguishedProvisional('Select', 18, 10, 2)).toBe(false)
  })

  it('returns true for Select with 18 renewals and net growth 4 (needs 5)', () => {
    // renewals=18, base=14 → confirmedNetGrowth=4 < 5, and 18 < 20
    expect(isDistinguishedProvisional('Select', 18, 14, 2)).toBe(true)
  })
})

// ============================================================
// getConfirmedDistinguishedLevel (#296)
// ============================================================

describe('getConfirmedDistinguishedLevel', () => {
  it('returns Distinguished when renewals qualify for Distinguished but not higher', () => {
    // 9 goals, 19 renewals, base=15 → netGrowth=4 → Distinguished (>=3) but not Select (needs 5)
    expect(getConfirmedDistinguishedLevel(9, 19, 15)).toBe('Distinguished')
  })

  it('returns Smedley when renewals meet Smedley threshold', () => {
    // 10 goals, 25 renewals, base=20 → Smedley (10 goals + 25 members)
    expect(getConfirmedDistinguishedLevel(10, 25, 20)).toBe('Smedley')
  })

  it('returns President when renewals meet President but not Smedley', () => {
    // 10 goals, 23 renewals, base=20 → 23 >= 20 (President) but < 25 (Smedley)
    expect(getConfirmedDistinguishedLevel(10, 23, 20)).toBe('President')
  })

  it('returns Select when renewals qualify via net growth >= 5', () => {
    // 7 goals, 18 renewals, base=10 → netGrowth=8 >= 5 → Select
    expect(getConfirmedDistinguishedLevel(7, 18, 10)).toBe('Select')
  })

  it('returns NotDistinguished when renewals are too low', () => {
    // 5 goals, 15 renewals, base=14 → netGrowth=1 < 3, 15 < 20
    expect(getConfirmedDistinguishedLevel(5, 15, 14)).toBe('NotDistinguished')
  })

  it('returns NotDistinguished when goals are insufficient', () => {
    // 4 goals, 25 renewals, base=15 → not enough goals for any level
    expect(getConfirmedDistinguishedLevel(4, 25, 15)).toBe('NotDistinguished')
  })
})

// ============================================================
// classifyClubHealth (#1120 — single source for §5 classification)
// ============================================================

describe('classifyClubHealth', () => {
  it('classifies a 3-goal club in June as vulnerable (checkpoint is 5)', () => {
    // The C3 audit disagreement fixture: dcpGoals > 0 said "thriving",
    // the §5.3 monthly checkpoint says June requires 5 goals.
    const result = classifyClubHealth(
      { membership: 25, netGrowth: 5, dcpGoals: 3, cspSubmitted: true },
      6
    )
    expect(result.status).toBe('vulnerable')
    expect(result.requiredDcpCheckpoint).toBe(5)
    expect(result.membershipRequirementMet).toBe(true)
    expect(result.dcpCheckpointMet).toBe(false)
    expect(result.cspRequirementMet).toBe(true)
  })

  it('classifies the same 3-goal club in July as thriving (checkpoint is 0)', () => {
    const result = classifyClubHealth(
      { membership: 25, netGrowth: 5, dcpGoals: 3, cspSubmitted: true },
      7
    )
    expect(result.status).toBe('thriving')
    expect(result.requiredDcpCheckpoint).toBe(0)
  })

  it('classifies a 5-goal club in June as thriving', () => {
    const result = classifyClubHealth(
      { membership: 25, netGrowth: 5, dcpGoals: 5, cspSubmitted: true },
      6
    )
    expect(result.status).toBe('thriving')
  })

  it('applies the intervention override regardless of goals and CSP', () => {
    // membership < 12 AND net growth < 3 → intervention-required
    const result = classifyClubHealth(
      { membership: 8, netGrowth: -2, dcpGoals: 9, cspSubmitted: true },
      6
    )
    expect(result.status).toBe('intervention-required')
  })

  it('escapes the intervention override via net growth >= 3', () => {
    // membership 11 < 12 but netGrowth 6 >= 3 → not intervention;
    // membership requirement met via growth, June checkpoint 5 met
    const result = classifyClubHealth(
      { membership: 11, netGrowth: 6, dcpGoals: 5, cspSubmitted: true },
      6
    )
    expect(result.status).toBe('thriving')
  })

  it('classifies a CSP-less club as vulnerable even when all else is met', () => {
    const result = classifyClubHealth(
      { membership: 25, netGrowth: 5, dcpGoals: 9, cspSubmitted: false },
      6
    )
    expect(result.status).toBe('vulnerable')
    expect(result.cspRequirementMet).toBe(false)
    expect(result.membershipRequirementMet).toBe(true)
    expect(result.dcpCheckpointMet).toBe(true)
  })

  // #3446 (Ron, 2026-11-30): fewer than 8 members is Intervention required,
  // whatever the net growth. Fixtures meet every other requirement, so only
  // the membership rules decide the status.
  describe('8-member floor (#3446)', () => {
    const allElseMet = { dcpGoals: 9, cspSubmitted: true }

    it('7 members at +3 is intervention-required (FSA-Université Laval shape)', () => {
      const result = classifyClubHealth(
        { membership: 7, netGrowth: 3, ...allElseMet },
        6
      )
      expect(result.status).toBe('intervention-required')
    })

    it('8 members at +3 is not intervention-required (current rule)', () => {
      const result = classifyClubHealth(
        { membership: 8, netGrowth: 3, ...allElseMet },
        6
      )
      expect(result.status).not.toBe('intervention-required')
    })

    it('7 members at +0 is intervention-required', () => {
      const result = classifyClubHealth(
        { membership: 7, netGrowth: 0, ...allElseMet },
        6
      )
      expect(result.status).toBe('intervention-required')
    })

    it('11 members at +2 is intervention-required (existing rule)', () => {
      const result = classifyClubHealth(
        { membership: 11, netGrowth: 2, ...allElseMet },
        6
      )
      expect(result.status).toBe('intervention-required')
    })
  })

  it('fails the membership requirement below 20 members with growth < 3', () => {
    // membership 15 (>= 12, no intervention), growth 2 → requirement not met
    const result = classifyClubHealth(
      { membership: 15, netGrowth: 2, dcpGoals: 9, cspSubmitted: true },
      6
    )
    expect(result.status).toBe('vulnerable')
    expect(result.membershipRequirementMet).toBe(false)
  })
})

// ── Snapshot-basis level for the worldwide club race (#1556 ruling R-A) ──────

describe('distinguishedMembershipBasis (#1556 R-A)', () => {
  it('reads confirmed April renewals for data months July through March', () => {
    for (const month of [7, 8, 9, 10, 11, 12, 1, 2, 3]) {
      expect(distinguishedMembershipBasis(month)).toBe('confirmed-renewals')
    }
  })

  it('reads active members for data months April through June', () => {
    for (const month of [4, 5, 6]) {
      expect(distinguishedMembershipBasis(month)).toBe('active-members')
    }
  })
})

describe('determineDistinguishedLevelAtSnapshot (#1556 R-A)', () => {
  const PY = '2026-2027'

  it('before April 1 qualifies on confirmed renewals (Pointe Claire, 2026-09-11)', () => {
    // 5 goals, 49 active / 43 base, 36 confirmed renewals: confirmed ≥ 20.
    expect(
      determineDistinguishedLevelAtSnapshot(
        {
          dcpGoals: 5,
          membershipCount: 49,
          membershipBase: 43,
          aprilRenewals: 36,
          cspSubmitted: true,
        },
        '2026-09-11',
        PY
      )
    ).toBe('Distinguished')
  })

  it('before April 1 a club whose ACTIVE members qualify but whose renewals do not is NotDistinguished', () => {
    expect(
      determineDistinguishedLevelAtSnapshot(
        {
          dcpGoals: 5,
          membershipCount: 25,
          membershipBase: 20,
          aprilRenewals: 15,
          cspSubmitted: true,
        },
        '2026-09-11',
        PY
      )
    ).toBe('NotDistinguished')
  })

  it('before April 1 the net-growth alternative is per tier, on the confirmed basis', () => {
    const club = (dcpGoals: number, aprilRenewals: number) => ({
      dcpGoals,
      membershipCount: 30,
      membershipBase: 15,
      aprilRenewals,
      cspSubmitted: true,
    })
    // +3 confirmed growth reaches Distinguished ...
    expect(
      determineDistinguishedLevelAtSnapshot(club(5, 18), '2026-11-30', PY)
    ).toBe('Distinguished')
    // ... but Select needs +5, so 7 goals at +3 is still only Distinguished.
    expect(
      determineDistinguishedLevelAtSnapshot(club(7, 18), '2026-11-30', PY)
    ).toBe('Distinguished')
    expect(
      determineDistinguishedLevelAtSnapshot(club(7, 20), '2026-11-30', PY)
    ).toBe('Select')
  })

  it('on/after April 1 qualifies on active members', () => {
    const club = {
      dcpGoals: 5,
      membershipCount: 25,
      membershipBase: 20,
      aprilRenewals: 15,
      cspSubmitted: true,
    }
    expect(determineDistinguishedLevelAtSnapshot(club, '2027-04-30', PY)).toBe(
      'Distinguished'
    )
    expect(determineDistinguishedLevelAtSnapshot(club, '2027-06-30', PY)).toBe(
      'Distinguished'
    )
    // The last pre-April data month is still on the confirmed basis.
    expect(determineDistinguishedLevelAtSnapshot(club, '2027-03-31', PY)).toBe(
      'NotDistinguished'
    )
  })

  it('applies the CSP gate in both periods, and treats an absent CSP field as submitted', () => {
    const club = {
      dcpGoals: 9,
      membershipCount: 30,
      membershipBase: 20,
      aprilRenewals: 30,
    }
    expect(
      determineDistinguishedLevelAtSnapshot(
        { ...club, cspSubmitted: false },
        '2026-09-11',
        PY
      )
    ).toBe('NotDistinguished')
    expect(
      determineDistinguishedLevelAtSnapshot(
        { ...club, cspSubmitted: false },
        '2027-05-31',
        PY
      )
    ).toBe('NotDistinguished')
    expect(
      determineDistinguishedLevelAtSnapshot(club, '2025-05-31', '2024-2025')
    ).toBe('President')
  })

  it('threads the program year so the Smedley rung is absent before 2025-26 (#1406)', () => {
    const club = {
      dcpGoals: 10,
      membershipCount: 30,
      membershipBase: 20,
      aprilRenewals: 30,
      cspSubmitted: true,
    }
    expect(
      determineDistinguishedLevelAtSnapshot(club, '2025-05-31', '2024-2025')
    ).toBe('President')
    expect(
      determineDistinguishedLevelAtSnapshot(club, '2026-05-31', '2025-2026')
    ).toBe('Smedley')
  })
})
