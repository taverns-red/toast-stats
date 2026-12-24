/**
 * @taverns-red/analytics-core
 *
 * Shared analytics computation logic for Toastmasters statistics.
 * This package provides the core algorithms and types used by both
 * collector-cli (for pre-computing analytics) and backend (for validation).
 */

// Version and compatibility
export {
  ANALYTICS_SCHEMA_VERSION,
  COMPUTATION_VERSION,
  isCompatibleVersion,
} from './version.js'

// Data transformation
export { DataTransformer } from './transformation/index.js'
export type { Logger, DataTransformerConfig } from './transformation/index.js'

// Club risk-factor messages, shared so the frontend rewrite is tested
// against the published strings (#2655)
export { RISK_FACTOR_MESSAGES } from './analytics/riskFactorMessages.js'

// Snapshot diff engine ("What Changed", epic #797)
export { diffSnapshots } from './analytics/diffSnapshots.js'

// Reinstatement rule: who can be reinstated, and whether it adds to the club
// base (#3007)
export {
  classifyReinstatement,
  CYCLE_TOLERANCE_DAYS,
} from './analytics/reinstatement.js'
export type {
  ReinstatementInput,
  ReinstatementReason,
  ReinstatementResult,
} from './analytics/reinstatement.js'

// Shared DCP goal definitions — single source of truth (epic #1095, #1118)
export {
  DCP_GOAL_DEFINITIONS,
  hasDcpGoalColumns,
  missingDcpGoalHeaders,
  readDcpGoalColumn,
  readLevelAwards,
  isDcpGoalAchieved,
  computeDcpGoalsAchieved,
  suspectedDcpGoalHeaderRenames,
} from './analytics/dcpGoalDefinitions.js'
export type {
  DcpGoalColumn,
  DcpGoalDefinition,
  SuspectedDcpGoalHeaderRename,
} from './analytics/dcpGoalDefinitions.js'

// Officer-training roll-up (#2296) — reads goal 9's columns
export {
  summarizeOfficerTraining,
  officersTrainedInRound,
  OFFICER_TRAINING_ROUND_COLUMNS,
  OFFICER_TRAINING_DCP_THRESHOLD,
  OFFICER_TRAINING_MAX_OFFICERS,
} from './analytics/officerTraining.js'
export {
  OFFICER_TRAINING_ROUND_RULES,
  getOfficerTrainingRounds,
  officerTrainingRoundsOn,
  daysLeftInRound,
  dayOfRound,
} from './analytics/officerTrainingRounds.js'
export type {
  OfficerTrainingRoundRule,
  OfficerTrainingRoundWindow,
  OfficerTrainingRoundsOn,
} from './analytics/officerTrainingRounds.js'

// Analytics computation
export {
  AnalyticsComputer,
  MembershipAnalyticsModule,
  ClubHealthAnalyticsModule,
  DistinguishedClubAnalyticsModule,
  DivisionAreaAnalyticsModule,
  LeadershipAnalyticsModule,
  AreaDivisionRecognitionModule,
  // Utility functions
  parseIntSafe,
  parseIntOrUndefined,
  ensureString,
  getDCPCheckpoint,
  getCurrentProgramMonth,
  getMonthName,
  findPreviousProgramYearDate,
  calculatePercentageChange,
  determineTrend,
  // Risk factors conversion utilities (Requirements 2.6)
  riskFactorsToStringArray,
  stringArrayToRiskFactors,
  RISK_FACTOR_LABELS,
  // Target calculation utilities (Requirements 2.1-2.6, 3.1-3.6, 4.1-4.6, 5.1-5.6)
  calculateGrowthTargets,
  calculatePercentageTargets,
  determineAchievedLevel,
  growthTarget,
  percentageTarget,
  GROWTH_PERCENTAGES,
  DISTINGUISHED_PERCENTAGES,
  // Club eligibility utilities
  classifyDistinguishedTier,
  determineDistinguishedLevel,
  determineDistinguishedLevelAtSnapshot,
  distinguishedMembershipBasis,
  getConfirmedDistinguishedLevel,
  clubTiersForProgramYear,
  getCSPStatus,
  readCSPCell,
  isClubSmedleyAvailable,
  isCspRequired,
  cspDueDate,
  isCspOverdue,
  CSP_REQUIRED_FROM_PROGRAM_YEAR,
  isDistinguishedProvisional,
} from './analytics/index.js'

export type {
  CspDueDateInput,
  DistinguishedLevelAtSnapshotInput,
  DistinguishedMembershipBasis,
  DistinguishedTierCode,
  MultiYearTrendDirection,
} from './analytics/index.js'

// Confirmed / provisional Distinguished counts per level (#2553)
export {
  classifyClubDistinguished,
  computeDistinguishedCounts,
  computeSnapshotDistinguishedCounts,
  distinguishedCountBasis,
  tallyDistinguished,
  addDistinguishedCounts,
  emptyDistinguishedCounts,
  type AreaDistinguishedCounts,
  type ClubDistinguishedClassification,
  type CountedDistinguishedLevel,
  type DistinguishedClassificationInput,
  type DistinguishedClassificationOptions,
  type DistinguishedCountBasis,
  type DivisionDistinguishedCounts,
} from './analytics/distinguishedCounts.js'

// Goal Achievement Timeline primitive (#621)
export {
  goalsMetAtDate,
  TOTAL_DCP_GOALS,
  type GoalsMetResult,
} from './analytics/goalsMetAtDate.js'

// Type definitions
export type {
  // Metadata
  AnalyticsMetadata,

  // Membership trends
  MembershipTrendPoint,
  PaymentsTrendPoint,
  YearOverYearComparison,
  MembershipTrendData,

  // Club health
  ClubRiskFactors,
  ClubHealthStatus,
  DistinguishedLevel,
  DcpGoalsTrendPoint,
  ClubTrend,
  ClubHealthData,

  // Division and area
  DivisionRanking,
  AreaPerformance,
  TrendDirection,
  DivisionAnalytics,
  AreaAnalytics,
  DivisionHeatmapData,
  HeatmapCell,

  // Distinguished clubs
  DistinguishedProjection,
  DistinguishedClubSummary,
  DistinguishedClubCounts,

  // Distinguished Club Analytics types (Requirements 5.1, 5.2)
  DistinguishedClubAchievement,
  DCPGoalAnalysis,
  DistinguishedClubAnalytics,

  // Core analytics
  DateRange,
  DistrictAnalytics,
  AnalyticsComputationResult,
  ComputeOptions,

  // File structures
  PreComputedAnalyticsFile,
  AnalyticsManifestEntry,
  AnalyticsManifest,

  // Membership Analytics types (Requirements 1.2)
  SeasonalPattern,
  MembershipYearOverYearComparison,
  MembershipAnalytics,
  MembershipAnalyticsData,
  GrowthVelocity,

  // Leadership Insights types (Requirements 4.2)
  LeadershipEffectivenessScore,
  LeadershipChange,
  AreaDirectorCorrelation,
  LeadershipInsights,
  LeadershipInsightsData,

  // Extended Year-Over-Year Comparison types (Requirements 6.2, 6.3)
  ExtendedYearOverYearComparison,

  // Year-Over-Year Data types (Requirements 6.1, 6.2, 6.3)
  MetricComparison,
  MultiYearTrend,
  YearOverYearData,

  // Performance Targets Data types (Requirements 7.1, 7.2)
  PerformanceTargetsData,

  // District Performance Targets types (Requirements 7.2)
  RecognitionLevel,
  RecognitionTargets,
  MetricTargets,
  RegionRankData,
  MetricRankings,
  DistrictPerformanceTargets,

  // Vulnerable Clubs Data types (Requirements 3.2)
  VulnerableClubsData,

  // Club Trends Index types (Requirements 2.2)
  ClubTrendsIndex,

  // Area recognition types (per-area club counts; Requirements 7.1)
  AreaRecognition,

  // Distinguished Club Analytics Data types (Requirements 5.1, 5.2)
  DistinguishedClubAnalyticsData,

  // Extended Analytics Computation Result (Requirements 1.1, 2.1, 3.1, 4.1, 5.1, 6.1, 7.1)
  ExtendedAnalyticsComputationResult,
} from './types.js'

// Interfaces
export type {
  // Raw data
  RawCSVData,

  // Statistics
  DistrictStatistics,
  ClubStatistics,
  DivisionStatistics,
  AreaStatistics,
  DistrictTotals,

  // Snapshots
  SnapshotMetadata,
  Snapshot,

  // Core interfaces
  IAnalyticsComputer,
  IDataTransformer,
} from './interfaces.js'

// Time-series computation
export {
  TimeSeriesDataPointBuilder,
  type DistrictStatisticsInput,
  type MembershipStats,
  type ScrapedRecord,
} from './timeseries/index.js'

// Rankings computation
export {
  BordaCountRankingCalculator,
  aprilRenewalsByClub,
  countConfirmedDistinguishedClubs,
  MetricRankingsCalculator,
  CompetitiveAwardsCalculator,
  type IRankingCalculator,
  type RankingLogger,
  type RankingDistrictStatistics,
  type DistrictRankingData,
  type BordaCountRankingCalculatorConfig,
  type MetricType,
  type RegionRankResult,
  type TiedCategories,
  type TieInputRow,
  type CompetitiveAwardRanking,
  type CompetitiveAwardsByDistrict,
  type CompetitiveAwardStandings,
  calculateMembershipRetention,
  type MembershipRetentionAward,
  type MembershipRetentionStanding,
  type MembershipRetentionStatus,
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
  ClubStrengthAwardCalculator,
  type ClubStrengthInput,
  type ClubStrengthResult,
  type ClubStrengthAwardStandings,
  LeadershipExcellenceCalculator,
  type LeadershipExcellenceInput,
  type LeadershipExcellenceResult,
  type LeadershipExcellenceStandings,
  OfficerAwardsCalculator,
  type OfficerAwardResult,
  type OfficerAwardStandings,
  calculateDistinguishedPercent,
  calculateCategoryRanking,
  rankDistricts,
  calculateAggregateRankings,
  type CategoryRanking,
  type AggregateRanking,
  type CategoryRankingLogger,
  parseDateFlexible,
  getProgramYearStartDate,
  parseCharterDateFromStatusField,
  parseSuspendDateFromStatusField,
} from './rankings/index.js'

// Worldwide rollup (#1466, promoted here by #1498, epic #1496)
export {
  rollUpGlobal,
  canonicalDistrictId,
  type ClubPaymentRow,
  type DistrictClubPayments,
  type GlobalRollupInput,
  type GlobalRollup,
  type DuplicateClub,
  type CountryClubCount,
} from './rollup/globalRollup.js'

export {
  buildGlobalTotals,
  programYearForSnapshotDate,
  type GlobalTotalsInput,
} from './rollup/globalTotals.js'

// Worldwide club race projection — snapshots/{date}/global-club-race.json (#1556)
export {
  buildGlobalClubRace,
  membershipKeptPercent,
  type GlobalClubRaceInput,
  type GlobalClubRaceDistrictInput,
} from './rollup/globalClubRace.js'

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
} from './rollup/clubStanding.js'
export {
  buildClubStanding,
  type ClubStandingInput,
} from './rollup/clubStandingFile.js'

// Region and world rollups — snapshots/{date}/region-rollups.json (#1799)
export {
  buildRegionRollups,
  type RegionRollupClub,
  type RegionRollupDistrictInput,
  type RegionRollupsInput,
  type RegionRollupsResult,
} from './rollup/regionRollups.js'

// Per-region club shards + world file — snapshots/{date}/clubs-by-region/ (#1800)
export {
  buildClubsByRegion,
  type ClubsByRegionClubInput,
  type ClubsByRegionDistrictInput,
  type ClubsByRegionInput,
  type ClubsByRegionResult,
} from './rollup/clubsByRegion.js'

// Meeting times per district — snapshots/{date}/meeting-times.json (#1814)
export {
  buildMeetingTimes,
  type MeetingTimesDistrictInput,
  type MeetingTimesInput,
  type MeetingTimesResult,
} from './rollup/meetingTimes.js'

// Region and world membership series — time-series/regions/{PY}.json (#2127)
export {
  buildRegionMembershipSeries,
  type RegionSeriesDistrictInput,
  type RegionMembershipSeriesInput,
} from './rollup/regionMembershipSeries.js'

export { reportedCount } from './transformation/reportedNumber.js'
