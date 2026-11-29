import { describe, it, expect } from 'vitest'
import { diffSnapshots } from '@taverns-red/analytics-core'
import type { DistrictStatisticsFile } from '@taverns-red/shared-contracts'
import { diffAreaDivisionStatus } from '../diffAreaDivisionStatus'

/* The Area status changes lines (frontend) and the Area club visits lines
   (analytics-core) build the area name in two places, on purpose: a shared
   module shifted the bundle's chunk split (#3392 Lighthouse). This test keeps
   the two spellings identical on the same What Changed page (#3391). */

const NUMS = ['00000101', '00000102', '00000103', '00000104']

function snapshot(date: string, round2: '0' | '1'): DistrictStatisticsFile {
  return {
    districtId: '61',
    snapshotDate: date,
    clubs: NUMS.map(n => ({
      clubId: n,
      clubName: `Club ${n}`,
      divisionId: 'B',
      areaId: '01',
      membershipCount: 20,
      paymentsCount: 20,
      dcpGoals: 0,
      status: 'Active',
      clubStatus: 'Active',
      divisionName: 'Division B',
      areaName: 'Area 01',
      octoberRenewals: 0,
      aprilRenewals: 0,
      newMembers: 0,
      membershipBase: 20,
    })),
    divisions: [],
    areas: [],
    totals: {
      totalClubs: 4,
      totalMembership: 80,
      totalPayments: 80,
      distinguishedClubs: 0,
      selectDistinguishedClubs: 0,
      presidentDistinguishedClubs: 0,
    },
    divisionPerformance: NUMS.map(n => ({
      Division: 'B',
      Area: '01',
      Club: n,
      'Club Number': n,
      'Division Club Base': '4',
      'Area Club Base': '4',
      'Nov Visit award': '1',
      'May Visit award': round2,
    })),
    clubPerformance: NUMS.map((n, i) => ({
      'Club Number': n,
      'Club Status': 'Active',
      'Club Distinguished Status': i < 2 ? 'Distinguished' : '',
    })),
    districtPerformance: [],
  } as unknown as DistrictStatisticsFile
}

describe('area name agreement on What Changed (#3391)', () => {
  it('names the area the same way in area-status and club-visit lines', () => {
    const from = snapshot('2026-03-10', '0')
    const to = snapshot('2026-03-20', '1')

    const areaLine = diffAreaDivisionStatus(from, to).find(
      e => e.category === 'area-status'
    )
    const visitLine = diffSnapshots(from, to).events.find(
      e => e.category === 'club-visit'
    )

    expect(areaLine?.entityName).toBe('Area 01')
    expect(areaLine?.label).toContain('Area 01')
    expect(visitLine?.label).toContain('(Area 01)')
  })
})
