import { useQuery } from '@tanstack/react-query'
import {
  fetchLatestSnapshotDate,
  fetchCdnDistrictReports,
} from '../services/cdn'
import { districtAnalyticsFileQueryOptions } from './districtAnalyticsFileQuery'
import type {
  ClubHealthStatus,
  DistrictReportsDataset,
  MeetingScheduleEntry,
  ProspectiveClub,
} from '@taverns-red/shared-contracts'
import {
  applyDuesRenewalOverlay,
  buildDuesRenewalLookup,
  type ClubStatusOverlay,
} from '../utils/clubStatusOverlay'
import type { SnapshotDate } from '../types/snapshotDate'
import {
  applyCoachOverlay,
  buildCoachLookup,
  type ClubCoach,
} from '../utils/clubCoach'

// Re-export for backward compatibility with existing imports
export type { ClubHealthStatus, ProspectiveClub }

export interface ClubTrend {
  clubId: string
  clubName: string
  divisionId: string
  divisionName: string
  areaId: string
  areaName: string
  membershipTrend: Array<{ date: string; count: number }>
  dcpGoalsTrend: Array<{ date: string; goalsAchieved: number }>
  membershipBase?: number
  currentStatus: ClubHealthStatus
  riskFactors: string[]
  distinguishedLevel:
    'NotDistinguished' | 'Smedley' | 'President' | 'Select' | 'Distinguished'
  // Membership payment fields
  octoberRenewals?: number
  aprilRenewals?: number
  newMembers?: number
  dcpGoalsAchieved?: boolean[]
  /**
   * Club operational status from Toastmasters dashboard
   * Values: "Active", "Suspended", "Ineligible", "Low", or undefined
   */
  clubStatus?: string
  /**
   * Read-time coach status from the daily Coaches report (#1954), joined at
   * the same single site as `statusOverlay`. Absent when the club has no coach
   * row. Status and begin date only — never a coach identity.
   */
  coach?: ClubCoach
  /**
   * Read-time augmented status from the daily Dues Renewal report (epic #1062
   * Sprint 4 #1069). Present only when the renewal report promotes a non-Active
   * club to Active (`Verified complete`); carries provenance so the UI can show
   * "Active (renewal verified <date>)" without silently overwriting the frozen
   * base `clubStatus`. Absent when no overlay applies. @see clubStatusOverlay
   */
  statusOverlay?: ClubStatusOverlay
  /** Whether Distinguished status is provisional (pre-April, unconfirmed) */
  isProvisionallyDistinguished?: boolean
  /** Club Success Plan submission status (2025-2026+). Undefined for pre-2025 data. */
  cspSubmitted?: boolean
  /**
   * Officers trained in each round, out of the 7 officer roles (#3449,
   * pipeline #3522). Absent on snapshots built before the pipeline wrote it.
   */
  officersTrained?: { round1: number; round2: number }
  /**
   * Find-A-Club enrichment fields (#429 / #432 / #503). All optional.
   * Populated by FindAClubMerger from the public TI Find-A-Club Search
   * endpoint and propagated through ClubHealthAnalyticsModule onto
   * each ClubTrend in the analytics JSON. Absent until the daily
   * pipeline has run with the merger active for the snapshot.
   */
  charterDate?: string
  coordinates?: { lat: number; lng: number }
  address?: {
    street?: string
    city?: string
    region?: string
    postalCode?: string
    country?: string
  }
  email?: string
  phone?: string
  website?: string
  facebookLink?: string
  twitterLink?: string
  meetingDay?: string
  meetingTime?: string
  allowsVirtualAttendance?: boolean
  isProspective?: boolean
  /**
   * Parsed FAC schedule (#1789): weekday, cadence, 24-hour time, mode.
   * Absent / null when the day text names no weekday — the meeting heatmap
   * (#1796) counts such a club as "unknown", never drops it.
   */
  meetingSchedule?: MeetingScheduleEntry[] | null
  meetingFormat?: 'in-person' | 'online' | 'hybrid'
  /** The listing names a meeting place (#3458). */
  namesMeetingPlace?: boolean
  /**
   * #2160 / #2174 — the club meets only online (FAC virtual attendance and
   * every parsed meeting online; hybrid clubs are not flagged). It keeps its
   * Find-A-Club point, but the maps draw no pin for it: no proxy location.
   */
  meetsOnline?: true
}

/** One division's published Distinguished counts, and its areas' (#2553). */
export interface DivisionDistinguishedCountsRow {
  divisionId: string
  distinguishedCounts: { confirmed: number; provisional: number }
  areas: {
    areaId: string
    distinguishedCounts: { confirmed: number; provisional: number }
  }[]
}

export interface DivisionAnalytics {
  divisionId: string
  divisionName: string
  totalClubs: number
  totalDcpGoals: number
  averageClubHealth: number
  rank: number
  trend: 'improving' | 'stable' | 'declining'
}

export interface AreaAnalytics {
  areaId: string
  areaName: string
  divisionId: string
  totalClubs: number
  averageClubHealth: number
  totalDcpGoals: number
  normalizedScore: number
}

// ========== Distinguished Area Program (DAP) Types ==========

export interface DistrictAnalytics {
  districtId: string
  dateRange: { start: string; end: string }
  totalMembership: number
  membershipChange: number
  memberCountChange?: number
  membershipTrend: Array<{ date: string; count: number }>
  paymentsTrend?: Array<{ date: string; payments: number }>
  topGrowthClubs: Array<{ clubId: string; clubName: string; growth: number }>
  allClubs: ClubTrend[]
  vulnerableClubs: ClubTrend[] // Contains only vulnerable clubs (not intervention-required)
  thrivingClubs: ClubTrend[]
  interventionRequiredClubs: ClubTrend[]
  distinguishedClubs: {
    smedley: number
    presidents: number
    select: number
    distinguished: number
    total: number
  }
  /**
   * The pipeline's one confirmed / provisional Distinguished count for the
   * district (#2553). Optional: files written before the daily run that
   * publishes it do not carry it (ADR 0019).
   */
  distinguishedCounts?: {
    confirmed: number
    provisional: number
    /** The same pair per level; the composition reads `confirmed`. */
    byTier?: Record<
      'smedley' | 'presidents' | 'select' | 'distinguished',
      { confirmed: number; provisional: number }
    >
  }
  /**
   * The same count for each division, and each area within it (#2553,
   * PR #2559). The divisions sum to `distinguishedCounts`. Optional: files
   * written before the field existed lack it (ADR 0019).
   */
  distinguishedCountsByDivision?: DivisionDistinguishedCountsRow[]
  /**
   * Distinguished projection - can be a number (from analytics-summary)
   * or an object (from full analytics endpoint)
   */
  distinguishedProjection:
    | number
    | {
        projectedDistinguished: number
        projectedSelect: number
        projectedPresident: number
        currentDistinguished?: number
        currentSelect?: number
        currentPresident?: number
        projectionDate?: string
      }
  divisionRankings: DivisionAnalytics[]
  topPerformingAreas: AreaAnalytics[]
  yearOverYear?: {
    membershipChange: number
    distinguishedChange: number
    clubHealthChange: number
  }
  /**
   * Performance targets and rankings data for district overview
   * Contains targets for paid clubs, membership payments, and distinguished clubs
   * along with world rank, region rank, and world percentile for each metric
   * Null if base values are unavailable
   * Requirements: 7.1, 7.2, 7.3, 7.4
   */
  performanceTargets?: DistrictPerformanceTargets

  /**
   * Clubs in TI's public Find-A-Club registry that aren't yet in
   * clubPerformance — typically ATOs (Applications To Organize) or
   * freshly-chartered clubs that haven't appeared in the dashboard
   * roster yet. Always an array (possibly empty). Deliberately NOT
   * included in rankings, distinguished counts, or membership trends.
   *
   * @see Issue #489
   */
  prospectiveClubs: ProspectiveClub[]
}

// ========== District Performance Targets Types (from districts.ts) ==========

/**
 * Recognition levels for district performance targets
 */
export type RecognitionLevel =
  'distinguished' | 'select' | 'presidents' | 'smedley'

/**
 * Target values for each recognition level
 */
export interface RecognitionTargets {
  distinguished: number
  select: number
  presidents: number
  smedley: number
}

/**
 * Complete ranking data for a metric
 */
export interface MetricRankings {
  worldRank: number | null
  worldPercentile: number | null
  /** Every district has the same value for the ranked measure (#2613). */
  worldTied?: boolean
  regionRank: number | null
  totalDistricts: number
  totalInRegion: number
  region: string | null
}

/**
 * Performance data for a single metric
 */
export interface MetricPerformanceData {
  current: number
  base: number | null
  targets: RecognitionTargets | null
  achievedLevel: RecognitionLevel | null
  rankings: MetricRankings
}

/**
 * Performance targets and rankings for district overview
 */
export interface DistrictPerformanceTargets {
  paidClubs: MetricPerformanceData
  membershipPayments: MetricPerformanceData
  distinguishedClubs: MetricPerformanceData
}

/**
 * The analytics file plus the district reports dataset fetched alongside it
 * (#1592). `districtReports` is null when the snapshot has no reports file.
 */
export type DistrictAnalyticsWithReports = DistrictAnalytics & {
  districtReports?: DistrictReportsDataset | null
}

/**
 * Hook to fetch district analytics with caching for common date ranges
 */
export const useDistrictAnalytics = (
  districtId: string | null,
  startDate?: string,
  endDate?: SnapshotDate,
  options: { enabled?: boolean } = {}
) => {
  const { enabled = true } = options
  // Validate date range - don't make request if startDate > endDate
  const hasValidDateRange = !startDate || !endDate || startDate <= endDate

  return useQuery<DistrictAnalyticsWithReports, Error>({
    queryKey: ['districtAnalytics', districtId, startDate, endDate],
    queryFn: async ({ client }) => {
      if (!districtId) {
        throw new Error('District ID is required')
      }

      // Use the selected date for CDN URL; fall back to manifest latest
      const snapshotDate = endDate || (await fetchLatestSnapshotDate())
      // Read-time club-status overlay (epic #1062 Sprint 4 #1069): fetch the
      // base analytics and the daily Dues Renewal report in parallel (they are
      // independent once the snapshot date is known). The reports fetch is
      // tolerant (404/malformed ⇒ null ⇒ no overlay), so the daily-fresh
      // renewal data can promote a frozen-base club to Active during closing
      // WITHOUT mutating the base snapshot.
      //
      // The analytics file is read through the shared file entry (#2027): the
      // hub's useAggregatedAnalytics reads the same file.
      const [file, reports] = await Promise.all([
        client.fetchQuery(
          districtAnalyticsFileQueryOptions(districtId, snapshotDate)
        ),
        fetchCdnDistrictReports(snapshotDate, districtId),
      ])
      // The overlays below write onto club objects, and `file` is the shared
      // cached payload — copy the clubs so the cache is never mutated.
      const analytics: DistrictAnalytics = reports
        ? {
            ...file,
            allClubs: file.allClubs?.map(c => ({ ...c })),
            vulnerableClubs: file.vulnerableClubs?.map(c => ({ ...c })),
            thrivingClubs: file.thrivingClubs?.map(c => ({ ...c })),
            interventionRequiredClubs: file.interventionRequiredClubs?.map(
              c => ({ ...c })
            ),
          }
        : file

      // Single join site — build the lookup once, attach to every club array so
      // each consumer inherits `statusOverlay`.
      if (reports) {
        const lookup = buildDuesRenewalLookup(reports, snapshotDate)
        // Coach status (#1954) joins at the same single site.
        const coaches = buildCoachLookup(reports)
        for (const clubs of [
          analytics.allClubs,
          analytics.vulnerableClubs,
          analytics.thrivingClubs,
          analytics.interventionRequiredClubs,
        ]) {
          applyDuesRenewalOverlay(clubs ?? [], lookup)
          applyCoachOverlay(clubs ?? [], coaches)
        }
      }
      // Hand the same dataset to the education-award leaderboards (#1592) so
      // the page never issues a second reports request.
      return { ...analytics, districtReports: reports }
    },
    enabled: enabled && !!districtId && hasValidDateRange,
    staleTime: 10 * 60 * 1000, // 10 minutes - cache analytics calculations longer
    gcTime: 30 * 60 * 1000, // 30 minutes - keep in cache for common date ranges
    retry: (failureCount, error: unknown) => {
      // Don't retry on 404 (no data) or 400 (bad request)
      if (error && typeof error === 'object' && 'response' in error) {
        const axiosError = error as { response?: { status?: number } }
        if (
          axiosError.response?.status === 404 ||
          axiosError.response?.status === 400
        ) {
          return false
        }
      }
      // Retry up to 2 times for other errors
      return failureCount < 2
    },
    retryDelay: attemptIndex => Math.min(1000 * 2 ** attemptIndex, 30000), // Exponential backoff
  })
}
