/**
 * Where a club stands in its Area, Division, District and worldwide
 * (#3448, members #3587) on four measures:
 *
 * - membership kept: active members ÷ the July 1 membership base, whole
 *   percent. Our measure, not a TI renewal rate.
 * - net growth: active members − base (TI's `Net Growth` column).
 * - Level awards this program year: the six education goal columns.
 * - members: active members on the date shown, TI's `Active Members` column.
 *
 * One implementation for the club page and for
 * `snapshots/{date}/club-standing.json` (#3595), so the card and the file
 * cannot disagree. A club without a figure is left out of every group and
 * never ranked as 0.
 *
 * Area, Division and District are ranks ("2nd of 9"). Worldwide is a share
 * ("Top 20%"): the worldwide file has no per-club list, so a club is never
 * numbered among 14,000.
 */

import {
  clubIdsMatch,
  normalizeClubId,
  type GlobalClubRaceValueSpread,
  type ScrapedRecord,
} from '@taverns-red/shared-contracts'
import { readLevelAwards } from '../analytics/dcpGoalDefinitions.js'
import { membershipKeptPercent } from './globalClubRace.js'

export type StandingMeasure =
  'membershipKept' | 'netGrowth' | 'levelAwards' | 'members'

export const STANDING_MEASURES: readonly StandingMeasure[] = [
  'membershipKept',
  'netGrowth',
  'levelAwards',
  'members',
]

export type ClubMeasures = Record<StandingMeasure, number | null>

/** The district snapshot's `clubs[]` fields this reads. */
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
  /** 1 + the clubs with a higher figure: tied clubs share a place. */
  rank: number
  /** Clubs in the group with a figure, this club included. */
  of: number
  tied: boolean
}

export interface SpreadStanding {
  /** Share at or above the club, rounded up, the club itself counted. */
  topPercent: number
  /** 100 − topPercent: the share strictly below, never rounded up. */
  aheadPercent: number
  /** Share at exactly the club's figure, rounded up, the club counted. */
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

const finite = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n)

export function clubMeasures(
  club: StandingClub,
  rawRow: ScrapedRecord | null
): ClubMeasures {
  const hasCounts = finite(club.membershipCount) && finite(club.membershipBase)
  return {
    membershipKept: hasCounts
      ? membershipKeptPercent(club.membershipCount, club.membershipBase)
      : null,
    netGrowth: hasCounts ? club.membershipCount - club.membershipBase : null,
    levelAwards: rawRow ? readLevelAwards(rawRow) : null,
    members: finite(club.membershipCount) ? club.membershipCount : null,
  }
}

/** Competition ranking, highest first; clubs without a figure left out. */
export function rankAmong(
  values: readonly (number | null)[],
  value: number | null
): GroupRank | null {
  if (value === null) return null
  let of = 0
  let above = 0
  let same = 0
  for (const v of values) {
    if (v === null) continue
    of += 1
    if (v > value) above += 1
    else if (v === value) same += 1
  }
  return { rank: above + 1, of, tied: same > 1 }
}

export function spreadStanding(
  spread: GlobalClubRaceValueSpread | undefined,
  value: number | null
): SpreadStanding | null {
  if (!spread || value === null) return null
  let total = 0
  let atOrAbove = 0
  let same = 0
  spread.values.forEach((v, i) => {
    const count = spread.counts[i] ?? 0
    total += count
    if (v >= value) atOrAbove += count
    if (v === value) same += count
  })
  if (total === 0) return null
  const share = (n: number): number =>
    Math.min(100, Math.ceil((Math.max(1, n) / total) * 100))
  const topPercent = share(atOrAbove)
  return {
    topPercent,
    aheadPercent: 100 - topPercent,
    samePercent: share(same),
  }
}

/** Clubs with a figure in a spread: what a worldwide share is a share of. */
export function spreadTotal(spread: GlobalClubRaceValueSpread): number {
  return spread.counts.reduce((sum, count) => sum + count, 0)
}

/** As the worldwide card: "Top X%" in the upper half, "Ahead of N%" below
 *  it. A club with no club below it is never "ahead of 0%" (#2655): it is in
 *  the bottom group, which is N% of clubs. */
export function formatSpreadStanding(standing: SpreadStanding | null): string {
  if (!standing) return NOT_AVAILABLE
  if (standing.topPercent <= 50) return `Top ${standing.topPercent}%`
  if (standing.aheadPercent > 0) return `Ahead of ${standing.aheadPercent}%`
  return `Bottom ${standing.samePercent}%`
}

/** Raw rows keyed on the canonical club id, as the pipeline reads them
 *  (globalClubRace.ts `rawRowsByClub`). */
function rawRowsByClub(
  rows: readonly ScrapedRecord[]
): Map<string, ScrapedRecord> {
  const byClub = new Map<string, ScrapedRecord>()
  for (const row of rows) {
    const raw = row['Club Number'] ?? row['ClubId'] ?? row['Club']
    if (raw === null || raw === undefined) continue
    const id = normalizeClubId(String(raw))
    if (id !== '') byClub.set(id, row)
  }
  return byClub
}

const NO_RANKS: GroupRanks = {
  membershipKept: null,
  netGrowth: null,
  levelAwards: null,
  members: null,
}

const hasId = (id: string | undefined): id is string => !!id?.trim()

function ranksWithin(
  group: readonly ClubMeasures[],
  club: ClubMeasures
): GroupRanks {
  const ranks = {} as GroupRanks
  for (const measure of STANDING_MEASURES) {
    ranks[measure] = rankAmong(
      group.map(m => m[measure]),
      club[measure]
    )
  }
  return ranks
}

interface MeasuredClub {
  club: StandingClub
  measures: ClubMeasures
}

function measureClubs(
  clubs: readonly StandingClub[],
  rawRows: readonly ScrapedRecord[]
): MeasuredClub[] {
  const rowsById = rawRowsByClub(rawRows)
  return clubs.map(c => ({
    club: c,
    measures: clubMeasures(c, rowsById.get(normalizeClubId(c.clubId)) ?? null),
  }))
}

function standingOf(
  self: MeasuredClub,
  measured: readonly MeasuredClub[]
): LocalStanding {
  const own = self.measures
  // Area ids repeat across divisions in some districts, so an Area is the
  // pair. A club with no id is not ranked among every other unassigned club.
  const hasDivision = hasId(self.club.divisionId)
  const hasArea = hasDivision && hasId(self.club.areaId)
  const inDivision = measured.filter(
    m => m.club.divisionId === self.club.divisionId
  )
  const inArea = inDivision.filter(m => m.club.areaId === self.club.areaId)

  return {
    club: own,
    areaLabel: hasArea
      ? self.club.areaName?.trim() || `Area ${self.club.areaId}`
      : 'Area',
    divisionLabel: hasDivision
      ? self.club.divisionName?.trim() || `Division ${self.club.divisionId}`
      : 'Division',
    area: hasArea
      ? ranksWithin(
          inArea.map(m => m.measures),
          own
        )
      : NO_RANKS,
    division: hasDivision
      ? ranksWithin(
          inDivision.map(m => m.measures),
          own
        )
      : NO_RANKS,
    district: ranksWithin(
      measured.map(m => m.measures),
      own
    ),
  }
}

/** Every club of one district file with its standing there: the club page's
 *  answer, worked out once per club for the whole district. */
export function buildDistrictStandings<T extends StandingClub>(
  clubs: readonly T[],
  rawRows: readonly ScrapedRecord[]
): Array<{ club: T; standing: LocalStanding }> {
  const measured = measureClubs(clubs, rawRows)
  return measured.map(m => ({
    club: m.club as T,
    standing: standingOf(m, measured),
  }))
}

export function buildLocalStanding(
  clubs: readonly StandingClub[],
  rawRows: readonly ScrapedRecord[],
  clubId: string
): LocalStanding | null {
  const self = clubs.find(c => clubIdsMatch(c.clubId, clubId))
  if (!self) return null
  const measured = measureClubs(clubs, rawRows)
  return standingOf(
    measured.find(m => m.club === self)!,
    measured
  )
}
