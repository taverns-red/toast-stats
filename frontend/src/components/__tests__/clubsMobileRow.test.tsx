/**
 * PHONE_ROW_FIELDS must list exactly the fields a phone row shows (#3272).
 * Each field is changed on its own; a field "shows" when the row changes.
 * The mutation table is a Record over SortField, so a new sort field needs
 * an entry here before this file typechecks.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { PHONE_ROW_FIELDS, toClubMobileRow } from '../clubsMobileRow'
import type { ProcessedClubTrend, SortField } from '../filters/types'

const BASE: ProcessedClubTrend = {
  clubId: 'c1',
  clubName: 'Alpha Club',
  divisionId: 'div-1',
  divisionName: 'A',
  areaId: 'area-1',
  areaName: 'A1',
  distinguishedLevel: 'NotDistinguished',
  currentStatus: 'thriving',
  riskFactors: [],
  membershipBase: 18,
  membershipTrend: [{ date: '2026-03-01T00:00:00.000Z', count: 20 }],
  dcpGoalsTrend: [{ date: '2026-03-01T00:00:00.000Z', goalsAchieved: 5 }],
  octoberRenewals: 1,
  aprilRenewals: 1,
  newMembers: 1,
  clubStatus: 'Active',
  latestMembership: 20,
  latestDcpGoals: 5,
  distinguishedOrder: 0,
  membersNeeded: 0,
  yearsChartered: 3,
  netChange: 2,
}

const CHANGE: Record<SortField, Partial<ProcessedClubTrend>> = {
  name: { clubName: 'Zulu Club' },
  membership: { latestMembership: 33 },
  dcpGoals: { latestDcpGoals: 9 },
  status: { currentStatus: 'vulnerable' },
  division: { divisionName: 'Z' },
  area: { areaName: 'Z9' },
  distinguished: { distinguishedLevel: 'Select', distinguishedOrder: 3 },
  octoberRenewals: { octoberRenewals: 7 },
  aprilRenewals: { aprilRenewals: 7 },
  newMembers: { newMembers: 7 },
  clubStatus: { clubStatus: 'Suspended' },
  coach: { coach: { status: 'active', since: '2026-01-01' } },
  membersNeeded: { membersNeeded: 9 },
  yearsChartered: { yearsChartered: 12 },
  netChange: { netChange: 5 },
  // #3449: officers trained per round are not on the phone row.
  trainedR1: { officersTrained: { round1: 7, round2: 0 } },
  trainedR2: { officersTrained: { round1: 0, round2: 7 } },
}

const rowText = (club: ProcessedClubTrend): string => {
  const row = toClubMobileRow(club, { to: '/x', sinceByClub: null })
  const { container } = render(
    <div>
      {row.title}|{row.badge}|{row.chip}|{row.meta}|{row.trailing}|
      {row.ariaLabel}
    </div>
  )
  const html = container.innerHTML
  cleanup()
  return html
}

afterEach(cleanup)

describe('PHONE_ROW_FIELDS matches what a phone row shows (#3272)', () => {
  it('lists every field whose change changes the row, and no other', () => {
    const base = rowText(BASE)
    const shown = (Object.keys(CHANGE) as SortField[])
      .filter(field => rowText({ ...BASE, ...CHANGE[field] }) !== base)
      .sort()
    expect([...PHONE_ROW_FIELDS].sort()).toEqual(shown)
  })
})
