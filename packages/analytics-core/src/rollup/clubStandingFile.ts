/**
 * `snapshots/{date}/club-standing.json`: every club's figures and ranks, built
 * from the date's district files and the race file's worldwide spreads with
 * the club page's own rules. Clubs are copied field by field into the
 * allowlist (clubStandingFile.test.ts "publishes exactly the allowlisted keys").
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
  SPREAD_KEYS,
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
