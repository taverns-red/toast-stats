/**
 * `snapshots/{date}/club-standing.json` (#3595): the "Where this club
 * stands" figures and ranks of every club worldwide, for other club tools
 * to pull once a day or once a week.
 *
 * A projection of what the pipeline already holds: the date's district
 * files (the same scope as `global-club-race.json`) and that file's
 * worldwide spreads. The rules are the club page's own (`./clubStanding`),
 * so a club reads the same number in the file as on its page.
 *
 * Allowlist: each club is copied field by field into the output shape. The
 * district files carry a street, a location, links and coordinates for a
 * club; none of them is read here (#3593).
 *
 * Pure: reads no files.
 *
 * @module @taverns-red/analytics-core/rollup
 */

import {
  CLUB_STANDING_FORMAT,
  CLUB_STANDING_SCHEMA_VERSION,
  normalizeClubId,
  type ClubStanding,
  type ClubStandingClub,
  type ClubStandingMeasure,
  type DistrictRanking,
  type GlobalClubRaceDistribution,
} from '@taverns-red/shared-contracts'
import {
  STANDING_MEASURES,
  buildDistrictStandings,
  formatSpreadStanding,
  spreadStanding,
  spreadTotal,
  type GroupRank,
  type LocalStanding,
  type StandingMeasure,
} from './clubStanding.js'
import {
  districtsInScope,
  type GlobalClubRaceDistrictInput,
} from './globalClubRace.js'

export interface ClubStandingInput {
  /** The snapshot's own date (YYYY-MM-DD). */
  readonly snapshotDate: string
  /** The date's own `all-districts-rankings.json` rows: the district set. */
  readonly rankings: readonly DistrictRanking[]
  /** Every district file found for the date. */
  readonly districts: readonly GlobalClubRaceDistrictInput[]
  /** The same date's `global-club-race.json` worldwide spreads. */
  readonly distribution: GlobalClubRaceDistribution
  /** ISO timestamp to stamp; defaults to now. Injected so tests can freeze it. */
  readonly generatedAt?: string
}

/** The spread each measure is placed in, as the club page reads it. */
const SPREAD_KEYS = {
  membershipKept: 'membershipKeptPercent',
  netGrowth: 'netGrowth',
  levelAwards: 'levelAwards',
  members: 'members',
} as const satisfies Record<StandingMeasure, keyof GlobalClubRaceDistribution>

const rankOf = (rank: GroupRank | null): GroupRank | null =>
  rank === null ? null : { rank: rank.rank, of: rank.of, tied: rank.tied }

function measureOf(
  measure: StandingMeasure,
  standing: LocalStanding,
  distribution: GlobalClubRaceDistribution
): ClubStandingMeasure {
  const value = standing.club[measure]
  const spread = distribution[SPREAD_KEYS[measure]]
  const worldwide = spreadStanding(spread, value)
  return {
    value,
    area: rankOf(standing.area[measure]),
    division: rankOf(standing.division[measure]),
    district: rankOf(standing.district[measure]),
    worldwide:
      worldwide === null || spread === undefined
        ? null
        : {
            label: formatSpreadStanding(worldwide),
            topPercent: worldwide.topPercent,
            aheadPercent: worldwide.aheadPercent,
            samePercent: worldwide.samePercent,
            clubsWithFigure: spreadTotal(spread),
          },
  }
}

export function buildClubStanding(input: ClubStandingInput): ClubStanding {
  const { filesByDistrict } = districtsInScope(input.rankings, input.districts)

  const clubs: Record<string, ClubStandingClub> = {}
  for (const [districtKey, district] of filesByDistrict) {
    for (const { club, standing } of buildDistrictStandings(
      district.clubs,
      district.clubPerformance ?? []
    )) {
      const clubNumber = normalizeClubId(club.clubId)
      if (clubNumber === '') continue
      const measures = {} as ClubStandingClub['standing']
      for (const measure of STANDING_MEASURES) {
        measures[measure] = measureOf(measure, standing, input.distribution)
      }
      clubs[clubNumber] = {
        clubNumber,
        clubName: club.clubName,
        districtId: districtKey,
        divisionId: club.divisionId,
        divisionLabel: standing.divisionLabel,
        areaId: club.areaId,
        areaLabel: standing.areaLabel,
        standing: measures,
      }
    }
  }

  return {
    _format: { ...CLUB_STANDING_FORMAT },
    schemaVersion: CLUB_STANDING_SCHEMA_VERSION,
    date: input.snapshotDate,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    clubs,
  }
}
