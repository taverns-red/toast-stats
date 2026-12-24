/**
 * Client-side provisional Distinguished detection (#291, #296).
 *
 * Derives whether a Distinguished club's status is provisional
 * from existing CDN fields, avoiding pipeline dependency.
 *
 * Business rule:
 * - Pre-April data (Jul-Mar): membership count includes non-renewers.
 *   Only aprilRenewals are confirmed. Each level has different
 *   thresholds (#296):
 *   - Smedley: 25 members (no net growth alternative)
 *   - President: 20 members (no net growth alternative)
 *   - Select: 20 members OR net growth >= 5
 *   - Distinguished: 20 members OR net growth >= 3
 * - Post-April data (Apr-Jun): membership count reflects reality.
 *   All Distinguished = confirmed.
 */

import {
  clubTiersForProgramYear,
  getConfirmedDistinguishedLevel,
  getCSPStatus,
  isDistinguishedProvisional,
} from '@taverns-red/analytics-core'
import type { ClubTrend } from '../hooks/useDistrictAnalytics'
import type { DistinguishedLevel } from '@taverns-red/analytics-core'

/**
 * Determine if a Distinguished club's status is provisional.
 *
 * Uses the CDN field `isProvisionallyDistinguished` if available,
 * otherwise computes from aprilRenewals + membershipBase + date.
 *
 * @param club - Club trend data from CDN
 * @param snapshotDate - Snapshot date string (YYYY-MM-DD).
 *   If omitted, uses the last date in membershipTrend as a proxy.
 * @returns true if Distinguished status is provisional
 */
export function isProvisionallyDistinguished(
  club: ClubTrend,
  snapshotDate?: string
): boolean {
  // If CDN already computed it, use that
  if (club.isProvisionallyDistinguished !== undefined) {
    return club.isProvisionallyDistinguished
  }

  // Not distinguished = not provisional
  if (
    !club.distinguishedLevel ||
    club.distinguishedLevel === 'NotDistinguished'
  ) {
    return false
  }

  // Determine data month from snapshot date or last trend entry
  const effectiveDate =
    snapshotDate ?? club.membershipTrend[club.membershipTrend.length - 1]?.date
  if (!effectiveDate) return false
  const month = new Date(effectiveDate).getUTCMonth() + 1

  // The rule itself (post-April confirmed; pre-April, do April renewals
  // alone hold THIS level, #296) lives in analytics-core, the same rule the
  // pipeline's distinguishedCounts use (#2553).
  return isDistinguishedProvisional(
    club.distinguishedLevel,
    club.aprilRenewals ?? 0,
    club.membershipBase ?? 0,
    month
  )
}

/**
 * Get the confirmed Distinguished level using only April renewals
 * as the membership count. Returns the highest level achievable
 * with confirmed renewals.
 *
 * @param club - Club trend data from CDN
 * @param programYear - Program year the trend belongs to ("YYYY-YYYY"),
 *   threaded from the page that owns the program-year selection. The club
 *   Smedley rung did not exist before 2025-26 (#1406). Omitted → current
 *   rules.
 */
export function getConfirmedLevel(
  club: ClubTrend,
  programYear?: string
): DistinguishedLevel {
  // CSP gate (#1139): a club without a submitted Club Success Plan cannot be
  // confirmed Distinguished (2025-2026+). Source the rule from analytics-core
  // (undefined → submitted for pre-2025-26 historical data).
  if (!getCSPStatus(club)) return 'NotDistinguished'

  const renewals = club.aprilRenewals ?? 0
  const base = club.membershipBase ?? 0
  const trend = club.dcpGoalsTrend
  const lastEntry = trend.length > 0 ? trend[trend.length - 1] : undefined
  const goals = lastEntry?.goalsAchieved ?? 0

  // The ladder itself lives in analytics-core so the rungs, and which of
  // them the program year had, have one definition (#1406).
  return getConfirmedDistinguishedLevel(goals, renewals, base, programYear)
}

/** April renewals a level needs: the member minimum, or the growth route
 *  where it asks for fewer. Undefined when the year had no such level. */
function renewalsNeeded(
  club: ClubTrend,
  level: DistinguishedLevel,
  programYear?: string
): number | undefined {
  const tier = clubTiersForProgramYear(programYear).find(t => t.level === level)
  if (!tier) return undefined
  return tier.netGrowthAlternative === undefined ||
    club.membershipBase === undefined
    ? tier.members
    : Math.min(tier.members, club.membershipBase + tier.netGrowthAlternative)
}

/** April renewals still to come before they alone hold Distinguished. */
export function aprilRenewalsForDistinguished(
  club: ClubTrend,
  programYear?: string
): number {
  const needed = renewalsNeeded(club, 'Distinguished', programYear) ?? 0
  return Math.max(0, needed - (club.aprilRenewals ?? 0))
}

/**
 * The April renewals a provisional club has against what its level needs,
 * and the lower level they already confirm, if any.
 */
export function getProvisionalTooltip(
  club: ClubTrend,
  programYear?: string
): string {
  const level = club.distinguishedLevel
  const needed = renewalsNeeded(club, level, programYear)
  if (needed === undefined) return ''
  const facts = `April renewals: ${club.aprilRenewals ?? 0} of the ${needed} it needs.`

  const confirmed = getConfirmedLevel(club, programYear)
  return confirmed === 'NotDistinguished' || confirmed === level
    ? facts
    : `${facts} It is confirmed as ${tierName(confirmed)} so far.`
}

function tierName(level: DistinguishedLevel): string {
  if (level === 'Distinguished') return level
  return `${level === 'President' ? "President's" : level} Distinguished`
}
