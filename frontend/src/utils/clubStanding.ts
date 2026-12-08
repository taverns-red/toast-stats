/* #3448 — stub for the red commit; the implementation follows. */

import type {
  GlobalClubRaceValueSpread,
  ScrapedRecord,
} from '@taverns-red/shared-contracts'

export type StandingMeasure = 'membershipKept' | 'netGrowth' | 'levelAwards'

export type ClubMeasures = Record<StandingMeasure, number | null>

export interface StandingClub {
  clubId: string
  divisionId: string
  areaId: string
  divisionName?: string
  areaName?: string
  membershipCount: number
  membershipBase: number
}

export interface GroupRank {
  rank: number
  of: number
  tied: boolean
}

export interface SpreadStanding {
  topPercent: number
  aheadPercent: number
  samePercent: number
}

export interface LocalStanding {
  club: ClubMeasures
  areaLabel: string
  divisionLabel: string
  area: Record<StandingMeasure, GroupRank | null>
  division: Record<StandingMeasure, GroupRank | null>
  district: Record<StandingMeasure, GroupRank | null>
}

export function clubMeasures(
  _club: StandingClub,
  _rawRow: ScrapedRecord | null
): ClubMeasures {
  return { membershipKept: null, netGrowth: null, levelAwards: null }
}

export function rankAmong(
  _values: readonly (number | null)[],
  _value: number | null
): GroupRank | null {
  return null
}

export function spreadStanding(
  _spread: GlobalClubRaceValueSpread | undefined,
  _value: number | null
): SpreadStanding | null {
  return null
}

export function formatGroupRank(_rank: GroupRank | null): string {
  return ''
}

export function formatSpreadStanding(_standing: SpreadStanding | null): string {
  return ''
}

export function buildLocalStanding(
  _clubs: readonly StandingClub[],
  _rawRows: readonly ScrapedRecord[],
  _clubId: string
): LocalStanding | null {
  return null
}
