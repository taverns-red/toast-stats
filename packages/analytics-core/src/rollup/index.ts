/**
 * Worldwide rollup (#1466 / #1498, epic #1496) — one canonical module set.
 *
 * @module @taverns-red/analytics-core/rollup
 */

export {
  rollUpGlobal,
  canonicalDistrictId,
  normalizeClubId,
  type ClubPaymentRow,
  type DistrictClubPayments,
  type GlobalRollupInput,
  type GlobalRollup,
  type CountryClubCount,
  type DuplicateClub,
} from './globalRollup.js'

export {
  buildGlobalTotals,
  programYearForSnapshotDate,
  type GlobalTotalsInput,
} from './globalTotals.js'

export {
  buildGlobalClubRace,
  membershipKeptPercent,
  type GlobalClubRaceInput,
  type GlobalClubRaceDistrictInput,
} from './globalClubRace.js'

// Club standing rules shared by the club page and club-standing.json
export {
  SPREAD_KEYS,
  STANDING_MEASURES,
  NOT_AVAILABLE,
  buildDistrictStandings,
  buildLocalStanding,
  clubMeasures,
  formatSpreadStanding,
  rankAmong,
  spreadStanding,
  spreadTotal,
  type ClubMeasures,
  type GroupRank,
  type GroupRanks,
  type LocalStanding,
  type SpreadStanding,
  type StandingClub,
  type StandingMeasure,
} from './clubStanding.js'
export {
  buildClubStanding,
  type ClubStandingInput,
} from './clubStandingFile.js'

// Region and world rollups — snapshots/{date}/region-rollups.json (#1799)
export {
  buildRegionRollups,
  type RegionRollupClub,
  type RegionRollupDistrictInput,
  type RegionRollupsInput,
  type RegionRollupsResult,
} from './regionRollups.js'

// Per-region club shards + world file — snapshots/{date}/clubs-by-region/ (#1800)
export {
  buildClubsByRegion,
  type ClubsByRegionClubInput,
  type ClubsByRegionDistrictInput,
  type ClubsByRegionInput,
  type ClubsByRegionResult,
} from './clubsByRegion.js'

// Meeting times per district — snapshots/{date}/meeting-times.json (#1814)
export {
  buildMeetingTimes,
  type MeetingTimesDistrictInput,
  type MeetingTimesInput,
  type MeetingTimesResult,
} from './meetingTimes.js'

// Region and world membership series — time-series/regions/{PY}.json (#2127)
export {
  buildRegionMembershipSeries,
  type RegionSeriesDistrictInput,
  type RegionMembershipSeriesInput,
} from './regionMembershipSeries.js'
