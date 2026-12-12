/**
 * Values the region district rankings cells and the CSV export both read, so
 * the file says what the table says. regionRankingsCsv.test.ts checks the
 * CSV side of each value.
 */

import { getDistinguishedCountdown } from '../utils/distinguishedCountdown'
import type { DistinguishedDistrictTier } from '../services/cdn'
import type {
  RegionRankedDistrict,
  RegionRankingsTableMeta,
} from './regionRankingsTableFeatures'

export const countdownOf = (
  d: RegionRankedDistrict,
  meta: RegionRankingsTableMeta
): ReturnType<typeof getDistinguishedCountdown> =>
  getDistinguishedCountdown(d.districtId, meta.awards, {
    paidClubBase: d.paidClubBase ?? 0,
    paymentBase: d.paymentBase ?? 0,
    paidClubs: d.paidClubs ?? 0,
    totalPayments: d.totalPayments ?? 0,
    distinguishedClubs: d.distinguishedClubs ?? 0,
  })

export type AchievedTier = Exclude<
  DistinguishedDistrictTier,
  'NotDistinguished' | 'Unknown'
>

export const TIER_LABEL: Record<AchievedTier, string> = {
  Distinguished: 'Distinguished',
  Select: 'Select',
  Presidents: "President's",
  Smedley: 'Smedley',
}

/** Payments now minus the base; signed, never clamped. */
export const paymentsChange = (d: RegionRankedDistrict): number =>
  (d.totalPayments ?? 0) - (d.paymentBase ?? 0)

/** The district's achieved tier, or null when it has none. */
export const achievedTierOf = (
  d: RegionRankedDistrict,
  meta: RegionRankingsTableMeta
): AchievedTier | null => {
  const tier =
    meta.awards?.distinguishedDistrict?.[d.districtId]?.currentTier ?? null
  if (!tier || tier === 'NotDistinguished' || tier === 'Unknown') return null
  return tier
}
