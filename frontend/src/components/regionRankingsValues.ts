/**
 * Values behind the region district rankings cells, shared by the cell
 * renderers and the CSV export so the file says what the table says.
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
