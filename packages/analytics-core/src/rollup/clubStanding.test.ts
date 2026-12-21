import { describe, it, expect } from 'vitest'
import type { GlobalClubRaceValueSpread } from '@taverns-red/shared-contracts'
import {
  buildLocalStanding,
  clubMeasures,
  formatSpreadStanding,
  rankAmong,
  spreadStanding,
  type StandingClub,
} from './clubStanding.js'

/* #3448 — where a club stands in its Area, Division, District and worldwide
   on membership kept, net growth and Level awards. Clubs without a figure
   are left out of the comparison and never ranked as 0. */

const levelRow = (clubId: string, levels: number[]) => ({
  'Club Number': clubId,
  'Level 1s': levels[0] ?? 0,
  'Level 2s': levels[1] ?? 0,
  'Add. Level 2s': levels[2] ?? 0,
  'Level 3s': levels[3] ?? 0,
  'Level 4s, Path Completions, or DTM Awards': levels[4] ?? 0,
  'Add. Level 4s, Path Completions, or DTM award': levels[5] ?? 0,
})

const club = (
  clubId: string,
  divisionId: string,
  areaId: string,
  membershipCount: number,
  membershipBase: number
): StandingClub => ({
  clubId,
  divisionId,
  areaId,
  divisionName: `Division ${divisionId}`,
  areaName: `Area ${areaId}`,
  membershipCount,
  membershipBase,
})

describe('clubMeasures (#3448)', () => {
  it('computes membership kept, net growth and Level awards', () => {
    const measures = clubMeasures(
      club('1', 'A', '01', 23, 40),
      levelRow('1', [4, 2, 3, 1, 1, 2])
    )
    // Multiply first, as the pipeline does: 23/40 is 57.5 → 58, not 57.
    expect(measures).toEqual({
      membershipKept: 58,
      netGrowth: -17,
      levelAwards: 13,
      members: 23,
    })
  })

  it('reads members as the active member count, 0 included', () => {
    expect(clubMeasures(club('1', 'A', '01', 58, 40), null).members).toBe(58)
    expect(clubMeasures(club('1', 'A', '01', 0, 40), null).members).toBe(0)
  })

  it('reads a 0 the raw row does not report as no figure (#3590)', () => {
    const noCount = clubMeasures(club('1', 'A', '01', 0, 40), {
      'Club Number': '1',
      'Mem. Base': '40',
    })
    expect(noCount.members).toBeNull()
    expect(noCount.netGrowth).toBeNull()
    expect(noCount.membershipKept).toBeNull()

    const noBase = clubMeasures(club('1', 'A', '01', 23, 0), {
      'Club Number': '1',
      'Active Members': '23',
      'Mem. Base': '',
    })
    expect(noBase.members).toBe(23)
    expect(noBase.netGrowth).toBeNull()
  })

  it('keeps a 0 the raw row does report (#3590)', () => {
    const measures = clubMeasures(club('1', 'A', '01', 0, 0), {
      'Club Number': '1',
      'Active Members': '0',
      'Mem. Base': '0',
    })
    expect(measures.members).toBe(0)
    expect(measures.netGrowth).toBe(0)
  })

  it('leaves a club with no member count out of "of N" (#3590)', () => {
    const standing = buildLocalStanding(
      [club('1', 'A', '01', 20, 20), club('2', 'A', '01', 0, 20)],
      [
        { 'Club Number': '1', 'Active Members': '20', 'Mem. Base': '20' },
        { 'Club Number': '2', 'Mem. Base': '20' },
      ],
      '1'
    )!
    expect(standing.district.members).toEqual({ rank: 1, of: 1, tied: false })
    expect(standing.district.netGrowth).toEqual({ rank: 1, of: 1, tied: false })
  })

  it('has no members figure when the count is missing or not a number', () => {
    const noCount = {
      ...club('1', 'A', '01', 0, 40),
      membershipCount: undefined as unknown as number,
    }
    expect(clubMeasures(noCount, null).members).toBeNull()
    const nan = { ...noCount, membershipCount: Number.NaN }
    expect(clubMeasures(nan, null).members).toBeNull()
  })

  it('has no membership kept for a club with a base of 0', () => {
    const measures = clubMeasures(club('1', 'A', '01', 9, 0), null)
    expect(measures.membershipKept).toBeNull()
    // TI's Net Growth column for a new club is its whole membership.
    expect(measures.netGrowth).toBe(9)
  })

  it('has no Level awards without a raw row or with a missing column', () => {
    expect(clubMeasures(club('1', 'A', '01', 20, 20), null).levelAwards).toBe(
      null
    )
    const partial: Record<string, string | number | null> = levelRow(
      '1',
      [1, 1, 1, 1, 1, 1]
    )
    delete partial['Add. Level 4s, Path Completions, or DTM award']
    expect(
      clubMeasures(club('1', 'A', '01', 20, 20), partial).levelAwards
    ).toBeNull()
  })
})

describe('rankAmong (#3448)', () => {
  it('ranks highest first and shares a place between tied clubs', () => {
    const values = [10, 30, 30, 20]
    expect(rankAmong(values, 30)).toEqual({ rank: 1, of: 4, tied: true })
    expect(rankAmong(values, 20)).toEqual({ rank: 3, of: 4, tied: false })
    expect(rankAmong(values, 10)).toEqual({ rank: 4, of: 4, tied: false })
  })

  it('leaves clubs without a figure out of the group', () => {
    expect(rankAmong([null, 5, null, 3], 3)).toEqual({
      rank: 2,
      of: 2,
      tied: false,
    })
  })

  it('does not rank a club without a figure', () => {
    expect(rankAmong([5, 3], null)).toBeNull()
  })
})

describe('spreadStanding (#3448)', () => {
  // 100 clubs with a value, 7 without.
  const spread: GlobalClubRaceValueSpread = {
    values: [50, 80, 90, 100, 120],
    counts: [30, 30, 20, 15, 5],
    withoutValue: 7,
  }

  it('gives the share at or above the club, rounded up', () => {
    expect(spreadStanding(spread, 100)).toEqual({
      topPercent: 20,
      aheadPercent: 80,
      samePercent: 15,
    })
  })

  it('leaves clubs without a value out of the total', () => {
    // 5 of 100, not 5 of 107.
    expect(spreadStanding(spread, 120)?.topPercent).toBe(5)
  })

  it('is null when the club has no value or the spread is missing', () => {
    expect(spreadStanding(spread, null)).toBeNull()
    expect(spreadStanding(undefined, 80)).toBeNull()
    expect(
      spreadStanding({ values: [], counts: [], withoutValue: 3 }, 80)
    ).toBeNull()
  })

  it('counts the club itself when its value is not in the spread', () => {
    // Above every club: still top 1%, never top 0%.
    expect(spreadStanding(spread, 500)?.topPercent).toBe(1)
  })
})

describe('formatSpreadStanding (#3448)', () => {
  it('says top X% in the upper half and ahead of N% below it', () => {
    expect(
      formatSpreadStanding({ topPercent: 20, aheadPercent: 80, samePercent: 5 })
    ).toBe('Top 20%')
    expect(
      formatSpreadStanding({ topPercent: 70, aheadPercent: 30, samePercent: 5 })
    ).toBe('Ahead of 30%')
  })

  // Review of #3513: "Same as 12% of clubs" did not say same what. A club
  // with no club below it is in the bottom group, which is 12% of clubs.
  it('names the bottom group plainly, never "ahead of 0%"', () => {
    expect(
      formatSpreadStanding({
        topPercent: 100,
        aheadPercent: 0,
        samePercent: 12,
      })
    ).toBe('Bottom 12%')
    expect(formatSpreadStanding(null)).toBe('Not available')
  })
})

describe('buildLocalStanding (#3448)', () => {
  const clubs = [
    club('1', 'A', '01', 20, 20), // kept 100, net 0
    club('2', 'A', '01', 18, 20), // kept 90, net −2
    club('3', 'A', '02', 25, 20), // kept 125, net +5 (other area)
    club('4', 'B', '01', 30, 20), // kept 150, net +10 (other division, same area id)
    club('5', 'A', '01', 8, 0), // new club: no membership kept
  ]
  const rows = [
    levelRow('1', [2, 1, 0, 0, 0, 0]), // 3
    levelRow('2', [5, 2, 1, 1, 0, 0]), // 9
    levelRow('3', [1, 0, 0, 0, 0, 0]), // 1
    // club 4 has no raw row
    { ...levelRow('5', [3, 0, 0, 0, 0, 0]), 'Mem. Base': 0 }, // 3
  ]

  it('ranks the club within its Area, Division and District', () => {
    const standing = buildLocalStanding(clubs, rows, '0001')!
    expect(standing.club).toEqual({
      membershipKept: 100,
      netGrowth: 0,
      levelAwards: 3,
      members: 20,
    })
    expect(standing.areaLabel).toBe('Area 01')
    expect(standing.divisionLabel).toBe('Division A')
    // Area A/01 is clubs 1, 2 and 5 — not club 4 in Division B's Area 01.
    // Club 5 has no membership kept, so the group is 2.
    expect(standing.area.membershipKept).toEqual({
      rank: 1,
      of: 2,
      tied: false,
    })
    expect(standing.area.netGrowth).toEqual({ rank: 2, of: 3, tied: false })
    expect(standing.area.levelAwards).toEqual({ rank: 2, of: 3, tied: true })
    // Division A is clubs 1, 2, 3 and 5.
    expect(standing.division.membershipKept).toEqual({
      rank: 2,
      of: 3,
      tied: false,
    })
    // District: club 4 has no Level awards figure, so 4 clubs, not 5.
    expect(standing.district.levelAwards).toEqual({
      rank: 2,
      of: 4,
      tied: true,
    })
    // Net growth 0 is behind +10, +8 and +5.
    expect(standing.district.netGrowth).toEqual({
      rank: 4,
      of: 5,
      tied: false,
    })
  })

  it('ranks members at Area, Division and District, ties sharing a place', () => {
    const standing = buildLocalStanding(clubs, rows, '1')!
    // Area A/01 is clubs 1 (20), 2 (18) and 5 (8): club 1 is first.
    expect(standing.area.members).toEqual({ rank: 1, of: 3, tied: false })
    // Division A adds club 3 (25): club 1 is second of 4.
    expect(standing.division.members).toEqual({ rank: 2, of: 4, tied: false })
    // District: 30, 25, 20, 18, 8.
    expect(standing.district.members).toEqual({ rank: 3, of: 5, tied: false })
    const tie = [...clubs, club('6', 'A', '01', 20, 30)]
    expect(buildLocalStanding(tie, rows, '1')!.area.members).toEqual({
      rank: 1,
      of: 4,
      tied: true,
    })
  })

  it('leaves a club with no member count out of the members ranking', () => {
    const missing = {
      ...club('6', 'A', '01', 0, 20),
      membershipCount: undefined as unknown as number,
    }
    const all = [...clubs, missing]
    expect(buildLocalStanding(all, rows, '6')!.area.members).toBeNull()
    // Others rank among the 3 clubs of the Area with a count, not 4.
    expect(buildLocalStanding(all, rows, '1')!.area.members?.of).toBe(3)
  })

  it('shows no membership kept rank for a club with a base of 0', () => {
    const standing = buildLocalStanding(clubs, rows, '5')!
    expect(standing.club.membershipKept).toBeNull()
    expect(standing.area.membershipKept).toBeNull()
    expect(standing.district.membershipKept).toBeNull()
  })

  // Review of #3513: a club with no Area or Division is not ranked among
  // every other unassigned club ("Unknown Area").
  it('does not rank a club in an Area or Division it has no id for', () => {
    const unassigned = [
      ...clubs,
      { ...club('6', '', '', 20, 20), areaName: 'Unknown Area' },
      { ...club('7', '', '', 25, 20), areaName: 'Unknown Area' },
      { ...club('8', 'A', '', 22, 20), areaName: 'Unknown Area' },
    ]
    const none = {
      membershipKept: null,
      netGrowth: null,
      levelAwards: null,
      members: null,
    }
    const noIds = buildLocalStanding(unassigned, rows, '6')!
    expect(noIds.area).toEqual(none)
    expect(noIds.division).toEqual(none)
    expect(noIds.areaLabel).toBe('Area')
    expect(noIds.divisionLabel).toBe('Division')
    // The District still ranks it.
    expect(noIds.district.membershipKept).not.toBeNull()

    const noArea = buildLocalStanding(unassigned, rows, '8')!
    expect(noArea.area).toEqual(none)
    expect(noArea.areaLabel).toBe('Area')
    expect(noArea.division.membershipKept).not.toBeNull()
  })

  it('ignores raw rows without a club number', () => {
    const withBlank = [{ 'Club Number': null, 'Level 1s': 9 }, ...rows]
    expect(buildLocalStanding(clubs, withBlank, '1')!.club.levelAwards).toBe(3)
  })

  it('is null when the club is not in the snapshot', () => {
    expect(buildLocalStanding(clubs, rows, '9999')).toBeNull()
  })
})
