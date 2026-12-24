/**
 * Rankings module for analytics-core.
 *
 * Provides ranking computation algorithms for district statistics.
 *
 * @module @taverns-red/analytics-core/rankings
 */

export {
  BordaCountRankingCalculator,
  type IRankingCalculator,
  type RankingLogger,
  type RankingDistrictStatistics,
  type DistrictRankingData,
  type AllDistrictsCSVRecord,
  type BordaCountRankingCalculatorConfig,
} from './BordaCountRankingCalculator.js'

export {
  aprilRenewalsByClub,
  countConfirmedDistinguishedClubs,
} from './confirmedDistinguished.js'

export {
  MetricRankingsCalculator,
  type MetricType,
  type RegionRankResult,
  type TiedCategories,
  type TieInputRow,
} from './MetricRankingsCalculator.js'

export {
  CompetitiveAwardsCalculator,
  type CompetitiveAwardRanking,
  type CompetitiveAwardsByDistrict,
  type CompetitiveAwardStandings,
} from './CompetitiveAwardsCalculator.js'

export {
  calculateMembershipRetention,
  type MembershipRetentionAward,
  type MembershipRetentionStanding,
  type MembershipRetentionStatus,
} from './MembershipRetentionCalculator.js'

export {
  DistinguishedDistrictCalculator,
  requiredPrerequisitesForProgramYear,
  districtTiersForProgramYear,
  remainingToDistrictTier,
  type DistrictRecognitionTier,
  type DistrictTierCounts,
  type DistinguishedDistrictTier,
  type DistinguishedDistrictPrerequisites,
  type DistinguishedDistrictGap,
  type DistinguishedDistrictStatus,
} from './DistinguishedDistrictCalculator.js'

export {
  ClubStrengthAwardCalculator,
  type ClubStrengthInput,
  type ClubStrengthResult,
  type ClubStrengthAwardStandings,
} from './ClubStrengthAwardCalculator.js'

export {
  LeadershipExcellenceCalculator,
  type LeadershipExcellenceInput,
  type LeadershipExcellenceResult,
  type LeadershipExcellenceStandings,
} from './LeadershipExcellenceCalculator.js'

export {
  OfficerAwardsCalculator,
  type OfficerAwardResult,
  type OfficerAwardStandings,
} from './OfficerAwardsCalculator.js'

export { calculateDistinguishedPercent } from './distinguishedPercent.js'

export {
  calculateCategoryRanking,
  rankDistricts,
  calculateAggregateRankings,
  type CategoryRanking,
  type AggregateRanking,
  type CategoryRankingLogger,
} from './bordaCount.js'

export {
  parseDateFlexible,
  getProgramYearStartDate,
  parseCharterDateFromStatusField,
  parseSuspendDateFromStatusField,
} from './programYearDates.js'
