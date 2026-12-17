/**
 * Where a club stands (#3448, #3587, #3595): the ranking rules the club
 * page and `snapshots/{date}/club-standing.json` share.
 */

import type {
  GlobalClubRaceValueSpread,
  ScrapedRecord,
} from '@taverns-red/shared-contracts'

export type StandingMeasure =
  'membershipKept' | 'netGrowth' | 'levelAwards' | 'members'

export const STANDING_MEASURES: readonly StandingMeasure[] = [
  'membershipKept',
  'netGrowth',
  'levelAwards',
  'members',
]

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

export type GroupRanks = Record<StandingMeasure, GroupRank | null>

export interface LocalStanding {
  club: ClubMeasures
  areaLabel: string
  divisionLabel: string
  area: GroupRanks
  division: GroupRanks
  district: GroupRanks
}

export const NOT_AVAILABLE = 'Not available'

const notYet = (): never => {
  throw new Error('club standing: not implemented')
}

export function clubMeasures(
  _club: StandingClub,
  _rawRow: ScrapedRecord | null
): ClubMeasures {
  return notYet()
}

export function rankAmong(
  _values: readonly (number | null)[],
  _value: number | null
): GroupRank | null {
  return notYet()
}

export function spreadStanding(
  _spread: GlobalClubRaceValueSpread | undefined,
  _value: number | null
): SpreadStanding | null {
  return notYet()
}

export function formatSpreadStanding(_standing: SpreadStanding | null): string {
  return notYet()
}

export function buildLocalStanding(
  _clubs: readonly StandingClub[],
  _rawRows: readonly ScrapedRecord[],
  _clubId: string
): LocalStanding | null {
  return notYet()
}
