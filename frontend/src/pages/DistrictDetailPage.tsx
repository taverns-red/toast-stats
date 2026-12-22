import { districtDisplayName } from '@taverns-red/shared-contracts'
import React, { useMemo } from 'react'
import {
  Link,
  Navigate,
  useParams,
  useNavigate,
  useSearchParams,
} from 'react-router-dom'
import { redirectLegacyDistrictTab } from '../utils/legacyTabRedirect'
import { useDistricts } from '../hooks/useDistricts'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { districtSectionHeading } from '../config/districtSections'
import { DistrictDetailHeader } from '../components/DistrictDetailHeader'
import { NextDeadlineStrip } from '../components/NextDeadlineStrip'
import { DistrictSubnav } from '../components/DistrictSubnav'
import { useDistrictAnalytics } from '../hooks/useDistrictAnalytics'
import { useAggregatedAnalytics } from '../hooks/useAggregatedAnalytics'
import { usePerformanceTargets } from '../hooks/usePerformanceTargets'
import { resolveDistinguishedCounts } from '../utils/distinguishedCounts'
import { useDistrictCachedDates } from '../hooks/useDistrictData'
import { pickerDatesFrom } from '../utils/publishedDates'
import { useDistrictRankHistoryYears } from '../hooks/useDistrictRankHistoryYears'
import { type UrlWriteOptions } from '../hooks/useUrlProgramYear'
import { useDistrictProgramYearControls } from '../hooks/useDistrictProgramYearControls'
import { useUrlSuccessPlanTargets } from '../hooks/useUrlSuccessPlanTargets'
import { goalsForProgramYear } from '../utils/successPlanTargets'
import { SuccessPlanTargetsPanel } from '../components/SuccessPlanTargetsPanel'
import { ProgramYearSelector } from '../components/ProgramYearSelector'
import {
  filterDatesByProgramYear,
  getMostRecentDateInProgramYear,
  isPastProgramYearClose,
} from '../utils/programYear'
import type { ProgramYear } from '../utils/programYear'
import {
  DistrictOverview,
  DistrictOverviewSkeleton,
} from '../components/DistrictOverview'
import { NotableDatesSection } from '../components/NotableDatesSection'
import { LongestServingClubsLeaderboard } from '../components/LongestServingClubsLeaderboard'
import { MobileDisclosure } from '../components/MobileDisclosure'
import { DistinguishedDistrictTrophyCase } from '../components/DistinguishedDistrictTrophyCase'
import { useCompetitiveAwards } from '../hooks/useCompetitiveAwards'
import { membershipRetentionBadgeFor } from '../utils/membershipRetentionBadge'
import { useNewestProgramYearWithData } from '../hooks/useDefaultProgramYear'
import { useNearViewport } from '../hooks/useNearViewport'
import { usePrintRequested } from '../hooks/usePrintRequested'
import { useDistrictRanking } from '../hooks/useDistrictRanking'
import { ClubGrowthAchievementCard } from '../components/ClubGrowthAchievementCard'
import { useClubGrowthMilestones } from '../hooks/useClubGrowthMilestones'

import {
  DistrictKpiStrip,
  type DistrictKpiStripData,
} from '../components/DistrictKpiStrip'
import { DistrictKpiStickyLine } from '../components/DistrictKpiStickyLine'
import { DistrictOverviewHub } from '../components/DistrictOverviewHub'
import { useDistrictStatistics } from '../hooks/useMembershipData'
import { isTrainingFinalStretch } from '../utils/actionListData'
import { trainingClubsFromSnapshot } from '../utils/officerTraining'
import { DISTRICT_HUB_QUERY } from '../utils/districtHub'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { DistrictRegionMoveBanner } from '../components/DistrictRegionMoveBanner'
import { useDistrictRegionHistory } from '../hooks/useDistrictRegionHistory'

// Synthetic rankings used when performance-targets CDN data is missing
// and the inline analytics rollup is the only source. Stable module-level
// const so the kpiStripData memo stays referentially clean.
const NULL_RANKINGS = {
  worldRank: null,
  worldPercentile: null,
  regionRank: null,
  totalDistricts: 0,
  totalInRegion: 0,
  region: null,
}

import ErrorBoundary from '../components/ErrorBoundary'
import NotFoundPanel from '../components/NotFoundPanel'
import { RedVotePromo } from '../components/RedVotePromo'
import { useAfterIdle } from '../hooks/useAfterIdle'
import { ErrorDisplay, EmptyState } from '../components/ErrorDisplay'

// Lazy (#1901): this tab renders only in the "limited data" branch for
// untracked districts, and it is the page's only static path to Recharts
// (via FullYearRankingChart). Imported statically, it made the hub, and its
// LCP caption, wait for the 116 KB charts chunk on every visit.
// `routeChartsGraph.test.ts` keeps Recharts off this route's static graph.
const GlobalRankingsTab = React.lazy(
  () => import('../components/GlobalRankingsTab')
)

// Lazy, and loaded only after the Overview has rendered and gone idle
// (#2427): it shows on new districts only, far below the fold. Static, it put
// ~2.4 KB gz and one more chunk on the route's pre-LCP chain, and mobile LCP
// on /district/61 rose ~130 ms. `routeChartsGraph.test.ts` keeps it lazy.
const PredecessorHistoryPanel = React.lazy(() =>
  import('../components/PredecessorHistoryPanel').then(m => ({
    default: m.PredecessorHistoryPanel,
  }))
)

const DistrictDetailPageInner: React.FC = () => {
  const { districtId } = useParams<{ districtId: string }>()
  const navigate = useNavigate()

  // #571 (IA Phase 3) retired the tab strip. The page is now a single
  // scrollable narrative; the Clubs / Divisions / Rankings subviews
  // each live at their own route and the legacy `?tab=` URLs redirect
  // there via the outer DistrictDetailPage wrapper.

  // URL-synced program year and date (#272), validated against this district's
  // snapshots ONCE in the shared hook (#2635): a `?date=` with no snapshot
  // resolves to the closest one (with a notice), a date in another year
  // switches the year. `effectiveProgramYear` / `effectiveEndDate` are what
  // this page shows and fetches; the chip is told the same date.
  const {
    selectedProgramYear,
    setSelectedProgramYear,
    setSelectedDate,
    setProgramYearAndDate,
    availableProgramYears,
    effectiveProgramYear,
    effectiveEndDate,
    selectedDate,
    hasValidDates,
  } = useDistrictProgramYearControls(districtId)

  // Fetch cached dates for date selector
  const {
    data: cachedDatesData,
    isLoading: isLoadingCachedDates,
    isPending: isPendingCachedDates,
    error: datesError,
    refetch: refetchDates,
  } = useDistrictCachedDates(districtId || '')

  // Get all cached dates
  const allCachedDates = React.useMemo(
    () => cachedDatesData?.dates || [],
    [cachedDatesData?.dates]
  )

  // #1436 — the degraded "limited data" view's year source.
  //
  // `availableProgramYears` above is already per-district (it reads
  // `district-snapshot-index.json`), which is precisely why it cannot feed the
  // degraded selector: the branch below requires `!selectedDistrict`, and a
  // district WITH an index entry self-heals to its newest data year via the
  // effect that follows (#1398) and never degrades. The branch is reachable
  // only when the index has no entry — `index[id] ?? []` empty — so a selector
  // fed from it would render with nothing in it.
  //
  // The district's rank history is where it does appear. Gated on the index
  // having RESOLVED empty, so the happy path issues no extra request.
  const needsRankHistoryYears = !!cachedDatesData && allCachedDates.length === 0
  const {
    programYears: rankHistoryProgramYears,
    isLoading: isLoadingRankHistoryYears,
    isError: isRankHistoryError,
  } = useDistrictRankHistoryYears(districtId, needsRankHistoryYears)

  // The snapshot dates inside the program year on screen.
  const cachedDatesInProgramYear = React.useMemo(
    () =>
      filterDatesByProgramYear(
        pickerDatesFrom(cachedDatesData),
        effectiveProgramYear ?? selectedProgramYear
      ),
    [cachedDatesData, effectiveProgramYear, selectedProgramYear]
  )

  // Fetch district info. Scoped to the snapshot this page is DISPLAYING: the
  // roster below is an existence gate (see the `!selectedDistrict` branch), and
  // the current year's roster does not contain the districts realigned away
  // since — so a past-year URL for one of them fell through to the limited
  // Global-Rankings page (#1398). Declared after `effectiveEndDate` because it
  // consumes it; the gate itself is far below.
  const { data: districtsData } = useDistricts(effectiveEndDate ?? undefined)
  const selectedDistrict = districtsData?.districts?.find(
    d => d.id === districtId
  )

  // Fetch aggregated analytics for overview tab (summary, trends, yearOverYear)
  // CDN-only: fetches pre-computed analytics from Cloud CDN (#173)
  // Requirements: 5.1, 5.2
  const {
    data: aggregatedAnalytics,
    isLoading: isLoadingAggregated,
    error: aggregatedError,
    refetch: refetchAggregated,
  } = useAggregatedAnalytics(
    hasValidDates ? districtId || null : null,
    effectiveEndDate ?? undefined
  )

  // Fetch full analytics for the hub's overview surfaces (KPI strip, notable
  // dates, longest-serving leaderboard). The trend charts moved to /trends
  // (#680); the Top-Growth / Top-DCP lists went with the retired Analytics
  // page (#2159, now Clubs sorted by net change), so the hub no longer needs time-series, payments-trend, or
  // district-statistics data.
  const {
    data: analytics,
    isLoading: isLoadingAnalytics,
    error: analyticsError,
    refetch: refetchAnalytics,
  } = useDistrictAnalytics(
    hasValidDates ? districtId || null : null,
    effectiveProgramYear?.startDate,
    effectiveEndDate ?? undefined
  )

  // Fetch performance targets and rankings for overview cards (#183)
  const { data: performanceTargets, isLoading: isLoadingPerformanceTargets } =
    usePerformanceTargets(
      hasValidDates ? districtId || null : null,
      effectiveEndDate ?? undefined
    )

  const rawName = selectedDistrict?.name || districtId || ''
  const districtName = districtDisplayName(rawName)
  useDocumentTitle(
    districtName ? districtSectionHeading(districtName, '') : null
  )

  // Get all clubs from analytics
  const allClubs = analytics?.allClubs || []

  // This uses pre-computed data for faster initial load
  // Requirements: 5.1, 5.2
  const overviewData = React.useMemo(() => {
    if (!aggregatedAnalytics) return null

    return {
      // Summary metrics from aggregated endpoint
      totalMembership: aggregatedAnalytics.summary.totalMembership,
      membershipChange: aggregatedAnalytics.summary.membershipChange,
      clubCounts: aggregatedAnalytics.summary.clubCounts,
      distinguishedClubs: aggregatedAnalytics.summary.distinguishedClubs,
      distinguishedProjection:
        aggregatedAnalytics.summary.distinguishedProjection,
      // Trend data from time-series index
      membershipTrend: aggregatedAnalytics.trends.membership,
      // Year-over-year comparison
      yearOverYear: aggregatedAnalytics.yearOverYear,
      // Metadata
      dataSource: aggregatedAnalytics.dataSource,
      computedAt: aggregatedAnalytics.computedAt,
    }
  }, [aggregatedAnalytics])

  // Fetch competitive awards / Distinguished District status (#332). This
  // query resolves separately from (and later than) the page-analytics query;
  // once it is read, its loading flag keeps the trophy-case skeleton in the
  // slot to avoid the late-insert CLS shift (#1105 / Lesson 107). Before it is
  // read at all (held, below) a still placeholder of the same height holds
  // the slot.
  //
  // It waits for the date index to settle, so it reads the file once under
  // the date the page displays rather than `latest` first and the dated file
  // after (#2027). Settled includes "resolved empty" and "failed": both leave
  // `effectiveEndDate` null, and the read falls back to `latest`.
  const snapshotDateSettled = !isPendingCachedDates || !districtId
  // The file (~17 KB on the wire) feeds only the trophy case, which sits
  // below the first screen: hold the read until its slot nears the viewport
  // (#2513), the latch the predecessor panel uses. While held the card shows
  // a still placeholder at the skeleton's height (no pulse, no "Loading"
  // label, aria-hidden), so the page keeps its length and nothing shifts
  // when the read lands. Without IntersectionObserver the read is never held.
  const [trophySlot, setTrophySlot] = React.useState<HTMLElement | null>(null)
  // Printing releases both held reads: print.css prints both cards (#2571).
  const printRequested = usePrintRequested()
  const trophyNearViewport = useNearViewport(trophySlot) || printRequested
  const awardsReadWanted =
    trophyNearViewport || typeof IntersectionObserver !== 'function'
  const competitiveAwardsQuery = useCompetitiveAwards(
    effectiveEndDate ?? undefined,
    { enabled: snapshotDateSettled && awardsReadWanted }
  )
  const competitiveAwards = competitiveAwardsQuery.data
  // A held query still returns what the cache holds, and cached data costs no
  // bytes: the card is wanted at once, so Back from a club page restores the
  // full page instead of landing on held placeholders (#2513).
  const awardsWanted = awardsReadWanted || competitiveAwards !== undefined
  // `isLoading` is false while the query is held (disabled); the card's own
  // `held` prop covers that stretch.
  const isLoadingCompetitiveAwards =
    competitiveAwardsQuery.isLoading || !snapshotDateSettled
  const distinguishedDistrictStatus = React.useMemo(() => {
    if (!districtId || !competitiveAwards?.distinguishedDistrict) return null
    return competitiveAwards.distinguishedDistrict[districtId] ?? null
  }, [districtId, competitiveAwards])

  // Rankings row supplies the raw integer counts used to derive the
  // trophy-case tile integers when the canonical `*Remaining` fields
  // are absent or the target tier is above Distinguished (#840). Scoped to
  // `effectiveEndDate` like `useCompetitiveAwards` above — counting a past
  // year's `nextTierGap` down against the CURRENT year's paidClubs/payments
  // is the second half of #1396.
  const { ranking: districtRanking, isLoading: isLoadingRanking } =
    useDistrictRanking(districtId, effectiveEndDate ?? undefined)
  const distinguishedRankingInputs = React.useMemo(() => {
    if (!districtRanking) return null
    return {
      paidClubBase: districtRanking.paidClubBase,
      paymentBase: districtRanking.paymentBase,
      paidClubs: districtRanking.paidClubs,
      totalPayments: districtRanking.totalPayments,
      distinguishedClubs: districtRanking.distinguishedClubs,
    }
  }, [districtRanking])

  // District Club Growth Achievement (#1476, epic #1473). Yet another
  // separately-resolving query — it reads each checkpoint from a dated
  // rankings file (the first after TI closed that month, #3445), because a
  // district's charter count can fall mid-year without any charter being
  // revoked (clubs chartered this year move districts and take the credit
  // with them), so recomputing a September verdict from today's
  // numbers would silently rewrite history. Program year and as-of date are
  // passed down as props (R3); the card owns the PY-2026-2027 gate.
  // The checkpoint rankings files (~7 KB each) feed a card below the first
  // screen, so they wait for its slot to near the viewport (#2513).
  const [growthSlot, setGrowthSlot] = React.useState<HTMLElement | null>(null)
  const growthNearViewport = useNearViewport(growthSlot) || printRequested
  const growthReadWanted =
    growthNearViewport || typeof IntersectionObserver !== 'function'
  const { checkpoints: clubGrowthCheckpoints, isLoading: isLoadingClubGrowth } =
    useClubGrowthMilestones(
      districtId,
      effectiveProgramYear ?? selectedProgramYear,
      { enabled: growthReadWanted }
    )
  // Same rule as the awards: checkpoints already settled from the cache (or
  // needing no read) show the card at once (#2513).
  const growthWanted =
    growthReadWanted ||
    (clubGrowthCheckpoints.length > 0 &&
      clubGrowthCheckpoints.every(c => c.status !== 'loading'))

  // District → region history (#1821): drives the moved-region banner.
  const { history: regionHistory } = useDistrictRegionHistory()

  // Extract threshold + officer award results for this district (#333)
  const clubStrengthResult = React.useMemo(() => {
    if (!districtId || !competitiveAwards?.clubStrengthAward) return null
    return (
      competitiveAwards.clubStrengthAward.allDistricts.find(
        d => d.districtId === districtId
      ) ?? null
    )
  }, [districtId, competitiveAwards])

  const leadershipExcellenceResult = React.useMemo(() => {
    if (!districtId || !competitiveAwards?.leadershipExcellenceAward)
      return null
    return (
      competitiveAwards.leadershipExcellenceAward.allDistricts.find(
        d => d.districtId === districtId
      ) ?? null
    )
  }, [districtId, competitiveAwards])

  // Our President's Membership Retention Award estimate (#1614).
  // Site-wide, as on AwardsPage: this district's own index can end early (a
  // retired district, or a lag in July). Enforced by
  // membershipRetentionBadgeWiring.guard.test.ts.
  const newestProgramYearWithData = useNewestProgramYearWithData()
  const retentionYearClosed = isPastProgramYearClose(
    effectiveEndDate ?? undefined,
    cachedDatesInProgramYear,
    newestProgramYearWithData
  )
  const membershipRetentionBadge = React.useMemo(
    () =>
      membershipRetentionBadgeFor(
        competitiveAwards,
        districtId,
        retentionYearClosed
      ),
    [districtId, competitiveAwards, retentionYearClosed]
  )

  const officerAwardsResult = React.useMemo(() => {
    if (!districtId || !competitiveAwards?.officerAwards) return null
    return {
      educationTraining:
        competitiveAwards.officerAwards.educationTraining.find(
          d => d.districtId === districtId
        ) ?? null,
      clubGrowth:
        competitiveAwards.officerAwards.clubGrowth.find(
          d => d.districtId === districtId
        ) ?? null,
    }
  }, [districtId, competitiveAwards])

  // Determine if we have data for the overview tab
  // Use aggregated data if available, otherwise fall back to full analytics
  const hasOverviewData = overviewData !== null || analytics !== null

  // The predecessor history panel (#2427) loads once the Overview has data
  // and the page has gone idle, so it never competes with LCP.
  const predecessorPanelReady = useAfterIdle(
    hasOverviewData && effectiveProgramYear !== null
  )

  // Loading state for overview tab - prefer aggregated, but show loading if both are loading.
  // Also loading while the date index resolves (#1647): the analytics queries
  // stay disabled until there is a date to read, so without this the overview
  // reads as "not loading, no data" and its slots (KPI strip, Overview stack)
  // were not reserved — they inserted from 0px once the dates landed.
  const isLoadingOverview =
    (isLoadingAggregated && isLoadingAnalytics) || isLoadingCachedDates

  // Error state for overview - only show error if both fail, or if the date
  // index itself failed (#2636): the dated queries then stay disabled for ever
  // and the page sat on dashes/skeletons, or blamed the data ("no cached
  // data"), for what is a failed request.
  const overviewError =
    aggregatedError && analyticsError
      ? aggregatedError
      : (datesError as Error | null)
  const retryOverview = () => {
    // The dated queries are disabled while the date index is down; refetching
    // a disabled query ignores `enabled` and throws (#2636).
    if (datesError) {
      refetchDates()
      return
    }
    refetchAggregated()
    refetchAnalytics()
  }

  // Get available dates sorted in descending order (filtered by program year)
  const availableDates = cachedDatesInProgramYear.sort((a, b) =>
    b.localeCompare(a)
  )

  // Sticky KPI strip data (#572). Prefer the usePerformanceTargets CDN
  // hook; fall back to inline analytics so existing snapshots keep
  // working while the targets pipeline is catching up.
  // #1842 — phones (upright, or landscape with a short viewport) get the
  // Overview hub; tablets and desktops keep the KPI strip and CTA row.
  const isHubLayout = useMediaQuery(DISTRICT_HUB_QUERY)

  // District Success Plan targets (#2297): `?targets=` only, bound to the
  // year on screen. The page resolves the goals once and passes them down
  // (R3); the cards never read the URL.
  const { targets: planTargets, setTargets: setPlanTargets } =
    useUrlSuccessPlanTargets(districtId)
  const planYear = effectiveProgramYear ?? selectedProgramYear
  const planGoals = goalsForProgramYear(planTargets, planYear.year)
  const planPanel = (
    <SuccessPlanTargetsPanel
      programYear={planYear}
      targets={planTargets}
      onChange={setPlanTargets}
    />
  )

  // Next-deadline strip (#2298): the page's own PY and pinned date (R3).
  // Kept out of the shared header so the subpages (and the map route's JS
  // budget) do not carry it. Placed per layout in the render below.
  const deadlineAsOfDate =
    effectiveEndDate ?? cachedDatesData?.dateRange?.endDate ?? availableDates[0]
  const deadlineStrip = (
    <NextDeadlineStrip
      programYear={selectedProgramYear.label}
      asOfDate={deadlineAsOfDate}
      // The page auto-selects its newest date, so "latest" is the viewed
      // date being the district's newest snapshot, not an unset date (#2474).
      isLatest={
        !!deadlineAsOfDate &&
        deadlineAsOfDate === cachedDatesData?.dateRange?.endDate
      }
    />
  )

  // Officer training counts toward the hub's Needs attention only in the
  // last 30 days of an open round (#2296, Ron N10). The snapshot that holds
  // it is read only then, and only for the hub layout — no extra request on
  // the Overview the rest of the year.
  const trainingFinalStretch =
    isHubLayout &&
    effectiveEndDate !== null &&
    effectiveProgramYear !== null &&
    isTrainingFinalStretch(effectiveEndDate, effectiveProgramYear.label)
  const { data: trainingSnapshot } = useDistrictStatistics(
    trainingFinalStretch ? (districtId ?? null) : null,
    effectiveEndDate ?? undefined
  )
  const trainingClubs = useMemo(
    () =>
      trainingFinalStretch ? trainingClubsFromSnapshot(trainingSnapshot) : null,
    [trainingFinalStretch, trainingSnapshot]
  )

  const kpiStripData: DistrictKpiStripData | null = useMemo(() => {
    if (!analytics) return null
    // Hold the skeleton until the targets read settles (#1685). Rendering on
    // analytics alone painted every card without its rank line and bullet bar
    // (`targets: null`, NULL_RANKINGS) for the frames until targets landed —
    // an 88px-shorter strip at 1350px that then grew back: two shifts of the
    // whole Overview stack. A settled-empty read falls through to the
    // analytics-inline targets below, so a missing file never pins the
    // skeleton.
    if (isLoadingPerformanceTargets) return null
    const pt = performanceTargets ?? analytics.performanceTargets
    // The Distinguished card is the confirmed count with the provisional
    // clubs beside it, never summed (#2554). The pipeline's pair wins; until
    // it publishes, the rankings row is confirmed and performance-targets is
    // qualifying-today. Hold the skeleton while the fallback's rankings row
    // is still loading, so the tile never flashes the summed figure.
    if (!analytics.distinguishedCounts && isLoadingRanking) return null
    const distinguished = resolveDistinguishedCounts({
      counts: analytics.distinguishedCounts,
      rankingConfirmed: districtRanking?.distinguishedClubs,
      qualifyingToday:
        pt?.distinguishedClubs.current ?? analytics.distinguishedClubs.total,
      snapshotDate: effectiveEndDate ?? undefined,
      // Unknown when the file carries no per-club flag at all.
      flagged: analytics.allClubs.some(
        c => c.isProvisionallyDistinguished !== undefined
      )
        ? analytics.allClubs.filter(c => c.isProvisionallyDistinguished).length
        : null,
    })
    return {
      paidClubs: {
        current: pt?.paidClubs.current ?? analytics.allClubs.length,
        targets: pt?.paidClubs.targets ?? null,
        rankings: pt?.paidClubs.rankings ?? NULL_RANKINGS,
      },
      membershipPayments: {
        current: pt?.membershipPayments.current ?? analytics.totalMembership,
        targets: pt?.membershipPayments.targets ?? null,
        rankings: pt?.membershipPayments.rankings ?? NULL_RANKINGS,
      },
      distinguishedClubs: {
        current: distinguished.confirmed,
        provisional: distinguished.provisional ?? 0,
        // Step 3 has no confirmed source: label the figure (#2580).
        basis:
          distinguished.source === 'qualifying-today'
            ? ('qualifying-today' as const)
            : ('confirmed' as const),
        targets: pt?.distinguishedClubs.targets ?? null,
        rankings: pt?.distinguishedClubs.rankings ?? NULL_RANKINGS,
      },
      // #681 — Net Member Change = net change in district membership since
      // the program-year base. Sourced from `membershipChange`
      // (currentPayments − paymentBase, AnalyticsComputer.ts:387), which is
      // derived from the dense rankings paymentBase — NOT `memberCountChange`,
      // which is a last−first snapshot diff and resolves to 0 on the frontend's
      // single-snapshot analytics file (#185). TI membership is payment-based,
      // so this payment-vs-base delta IS the net member change.
      netMemberChange: {
        current: analytics.membershipChange ?? 0,
      },
    }
  }, [
    analytics,
    performanceTargets,
    isLoadingPerformanceTargets,
    districtRanking,
    isLoadingRanking,
    effectiveEndDate,
  ])

  // ── Degraded "limited data" view: program-year controls (#1436) ────────────
  //
  // Snapshot years when the district has them, rank-history years when it does
  // not. Declared unconditionally, above the early return — these are hooks.

  const degradedDataYears =
    availableProgramYears.length > 0
      ? availableProgramYears
      : rankHistoryProgramYears

  // The selected year is offered alongside the data years even when it has
  // none: a <select> whose value is absent from its options renders blank, and
  // the user has to be able to see where they currently are. It is the ONLY
  // year added — everything else in the list is a year this district really
  // appears in.
  const degradedYearOptions = React.useMemo(() => {
    const hasSelected = degradedDataYears.some(
      py => py.year === selectedProgramYear.year
    )
    const merged = hasSelected
      ? degradedDataYears
      : [...degradedDataYears, selectedProgramYear]
    return [...merged].sort((a, b) => b.year - a.year)
  }, [degradedDataYears, selectedProgramYear])

  // The most recent year with data OTHER than the one being viewed — what the
  // banner names so the user is not left guessing which year to try.
  const degradedSuggestedYear = React.useMemo(
    () =>
      degradedDataYears.find(py => py.year !== selectedProgramYear.year) ??
      null,
    [degradedDataYears, selectedProgramYear]
  )

  // Move BOTH `?py=` and `?date=` in one navigation. `useUrlProgramYear` reads
  // them independently, so a `?date=` left over from the previous year would
  // leave the page self-inconsistent — the hazard `searchIndex.ts` documents.
  // A district with no snapshots has no in-year date to offer, so the date is
  // dropped rather than carried across.
  const handleDegradedProgramYearChange = React.useCallback(
    (py: ProgramYear, options?: UrlWriteOptions) => {
      const dateInYear = getMostRecentDateInProgramYear(allCachedDates, py)
      // Forward the selector's USER_PICK so the pick pushes history (#2412).
      setProgramYearAndDate(py, dateInYear ?? undefined, options)
    },
    [allCachedDates, setProgramYearAndDate]
  )

  // If districts data has loaded but this district isn't in the tracked list,
  // show a limited page with Global Rankings (available for all districts)
  // instead of blank data. Only 6 districts have detailed per-district analytics.
  //
  // `cachedDatesData` gates the gate (#1398): the roster is only authoritative
  // once we know WHICH snapshot to read it from. Until the per-district date
  // index lands, `effectiveEndDate` is null and `useDistricts` is still on the
  // undated current-year entry — the roster that omits past-year districts. And
  // it loses that race routinely: the index is 388KB against rankings.json's
  // 88KB, so without this the past-year district page would flash the "limited
  // data" fallback before the dated roster arrived.
  if (cachedDatesData && districtsData && !selectedDistrict && districtId) {
    // The rank-history read finished (a 404 counts) and names no year, so
    // this id was never ranked. A failed read proves nothing: keep the
    // limited view. Enforced by degradedYearSelector.test.tsx.
    if (
      !isLoadingRankHistoryYears &&
      !isRankHistoryError &&
      degradedDataYears.length === 0
    ) {
      return (
        <NotFoundPanel
          heading={`${districtDisplayName(districtId)} isn't in Toast Stats`}
          message="We have no data for a district with this number. Check the number in the link, or pick a district from the list."
        />
      )
    }
    return (
      <ErrorBoundary>
        <div className="district-detail-page-root">
          <div className="container mx-auto px-4 py-4 sm:py-8">
            <div className="mb-4 sm:mb-6">
              <button
                onClick={() => navigate('/')}
                className="flex items-center gap-2 text-tm-loyal-blue hover:text-tm-loyal-blue-80 font-tm-headline font-medium transition-colors mb-4"
              >
                <svg
                  className="w-5 h-5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M15 19l-7-7 7-7"
                  />
                </svg>
                Back to Rankings
              </button>
              <h1 className="text-2xl sm:text-3xl font-tm-headline font-bold text-tm-black">
                {districtName}
              </h1>
              <p className="text-sm text-gray-600 mt-1">
                District Statistics & Performance Analytics
              </p>
            </div>

            {/* Limited data banner */}
            <div
              data-testid="limited-data-banner"
              className="bg-tm-happy-yellow/20 border border-tm-happy-yellow rounded-lg p-4 mb-6 flex items-start gap-3"
            >
              <svg
                className="w-5 h-5 text-tm-loyal-blue mt-0.5 flex-shrink-0"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
              <div>
                <p className="text-sm font-medium text-tm-black">
                  This district has limited data available.
                </p>
                {/* #1436 — "not tracked in THIS year" and "not tracked at all"
                    are different situations and must not read identically. The
                    first names a year that does have data, so the user is not
                    left guessing which year to try. */}
                {degradedSuggestedYear ? (
                  <p className="text-sm text-gray-600 mt-1">
                    Detailed analytics (clubs, divisions, trends) are not
                    tracked for this district in {selectedProgramYear.label}. It
                    does appear in {degradedSuggestedYear.label} — switch
                    program year below.
                  </p>
                ) : (
                  <p className="text-sm text-gray-600 mt-1">
                    Detailed analytics (clubs, divisions, trends) are not yet
                    tracked for this district. Global rankings are available
                    below.
                  </p>
                )}
              </div>
            </div>

            {/* #1436 — the way out. This branch returns before
                DistrictDetailHeader, which was the page's only year control, so
                a district viewable in another year was unreachable from its own
                page. Rendered only when there IS another year to reach — but
                the slot is reserved while the rank-history query is in flight,
                so the selector does not late-insert and push the rankings
                below it down (the Lesson 107 shape). */}
            {(isLoadingRankHistoryYears || degradedSuggestedYear) && (
              <div
                data-testid="degraded-program-year-selector"
                className="mb-6 max-w-xs"
              >
                <ProgramYearSelector
                  availableProgramYears={degradedYearOptions}
                  selectedProgramYear={selectedProgramYear}
                  onProgramYearChange={handleDegradedProgramYearChange}
                  isLoading={isLoadingRankHistoryYears}
                />
              </div>
            )}

            {/* Global Rankings tab for untracked districts */}
            <React.Suspense fallback={null}>
              <GlobalRankingsTab
                districtId={districtId}
                districtName={districtName}
                selectedProgramYear={selectedProgramYear}
              />
            </React.Suspense>
          </div>
        </div>
      </ErrorBoundary>
    )
  }

  return (
    <ErrorBoundary>
      <div className="district-detail-page-root">
        <div className="district-detail-page">
          {districtId && (
            <DistrictDetailHeader
              districtId={districtId}
              districtName={districtName}
              selectedProgramYear={selectedProgramYear}
              setSelectedProgramYear={setSelectedProgramYear}
              availableProgramYears={availableProgramYears}
              selectedDate={selectedDate}
              effectiveDate={effectiveEndDate ?? undefined}
              onDateChange={setSelectedDate}
              availableDates={availableDates}
              latestSnapshotDate={
                cachedDatesData?.dateRange?.endDate ?? availableDates[0]
              }
              /* Reserve the freshness pill's slot until the date index lands,
                 so the toolbar's wrap is settled from the first paint (#1647). */
              freshnessPending={isLoadingCachedDates}
            />
          )}

          {/* Lateral section nav (#678, ADR-005 §3). Landing-opt-IN — renders
              on the hub and every flat sub-page (unlike the breadcrumb). */}
          {districtId && <DistrictSubnav districtId={districtId} />}

          {/* Next-deadline strip (#2298), on the Overview only. Tablet and
              desktop: under the section nav. Phone: after the hub (below),
              which owns the first screen (#1842). */}
          {districtId && !isHubLayout && deadlineStrip}

          {/* Global Error State */}
          {/* On a phone the hub renders its own error state while it loads
              (#2636): one failure, one alert. */}
          {overviewError &&
            !(
              isHubLayout &&
              (hasOverviewData || isLoadingOverview) &&
              (!kpiStripData || !analytics?.allClubs)
            ) && (
              <ErrorDisplay
                error={overviewError}
                title="Failed to Load District Data"
                subject="this district"
                onRetry={retryOverview}
                showDetails={true}
              />
            )}

          {/* No Data Prompt */}
          {!isLoadingOverview &&
            !overviewError &&
            !hasOverviewData &&
            districtId && (
              <EmptyState
                title="No District Data Available"
                message="This district doesn't have any cached historical data yet. Data will be available after the next pipeline run."
                icon="data"
                action={{
                  label: 'Back to Rankings',
                  onClick: () => {
                    navigate('/')
                  },
                }}
              />
            )}

          {/* Sticky KPI strip (#572). Sits above the narrative so the
              4 numbers stay pinned as the user scrolls; mobile gets a
              collapse chevron. */}
          {districtId &&
            (hasOverviewData || isLoadingOverview) &&
            (isHubLayout ? (
              /* #1842 — phones get the Overview hub instead of the strip:
                 2×2 tiles, Needs attention, sections as rows. */
              <DistrictOverviewHub
                districtId={districtId}
                programYear={
                  (effectiveProgramYear ?? selectedProgramYear).label
                }
                snapshotDate={effectiveEndDate ?? undefined}
                kpis={kpiStripData}
                planGoals={planGoals}
                planTargetsPanel={
                  <SuccessPlanTargetsPanel
                    programYear={planYear}
                    targets={planTargets}
                    onChange={setPlanTargets}
                    variant="inline"
                  />
                }
                clubs={kpiStripData ? (analytics?.allClubs ?? null) : null}
                interventionClubs={analytics?.interventionRequiredClubs ?? null}
                trainingClubs={trainingClubs}
                loadError={overviewError}
                onRetry={retryOverview}
              />
            ) : (
              <DistrictKpiStrip kpis={kpiStripData} planGoals={planGoals} />
            ))}

          {/* One opaque line of the same figures, pinned once the block above
              has scrolled away (#2708, D4). Takes no layout space. */}
          {districtId && (hasOverviewData || isLoadingOverview) && (
            <DistrictKpiStickyLine kpis={kpiStripData} />
          )}

          {districtId && isHubLayout && deadlineStrip}

          {/* Success Plan targets entry (#2297): one collapsed row under the
              KPI strip from first paint, so it reserves its own slot. Phones
              (hub layout) open it from a button in the hub's Action List row
              instead: this row cost the 375px page 62px over its budget. */}
          {districtId &&
            !isHubLayout &&
            (hasOverviewData || isLoadingOverview) &&
            planPanel}

          {/* Narrative content. #571 retired the tab strip; #679 (ADR-005)
              trimmed the hub to a lean Overview — the inline Divisions and
              "Vs world" duplicates and the "On this page" anchor rail were
              removed (DistrictSubnav owns wayfinding at every width). The
              remaining sections scroll as one story, with CTAs at the bottom
              that link out to the dedicated routes. */}
          <div className="space-y-4 sm:space-y-6">
            {districtId && (hasOverviewData || isLoadingOverview) && (
              <section aria-label="District overview">
                {/* District Overview - Now uses global date selector */}
                {hasValidDates && effectiveProgramYear ? (
                  <DistrictOverview
                    districtId={districtId}
                    /* The year label this page owns (#1555, R3) — the same
                       value the trophy case and growth card receive below. */
                    programYear={effectiveProgramYear.label}
                    /* Unconditional: `hasValidDates` above already means
                       `effectiveEndDate !== null`, and the old conditional
                       spread left an undated path open — the one that showed
                       the wrong year's payments (#1396). */
                    selectedDate={effectiveEndDate ?? undefined}
                    programYearStartDate={effectiveProgramYear.startDate}
                    performanceTargets={performanceTargets ?? undefined}
                    /* On the phone hub the hub above IS the overview; this
                       panel is the detail under it (#1842). */
                    heading={isHubLayout ? 'Details' : 'Overview'}
                  />
                ) : (
                  /* While the date index resolves, hold the Overview's slot
                     with its structural skeleton (#1647) — it used to mount
                     only once the dates landed, inserting a 208–468px panel
                     above the rest of the stack. */
                  isLoadingOverview && (
                    <DistrictOverviewSkeleton
                      programYear={selectedProgramYear.label}
                      heading={isHubLayout ? 'Details' : 'Overview'}
                    />
                  )
                )}

                {/* Distinguished District Trophy Case (#332).
                    programYear is REQUIRED (#1354). `effectiveProgramYear` is
                    null only before any PY data has resolved, and in that
                    state the panel has no status to render anyway; falling
                    back to the URL-synced selection keeps the checklist honest
                    about the year being DISPLAYED rather than reverting to the
                    legacy five-gate shape by omission. */}
                <div ref={setTrophySlot} data-testid="trophy-case-slot">
                  <DistinguishedDistrictTrophyCase
                    held={!awardsWanted}
                    status={distinguishedDistrictStatus}
                    isLoading={isLoadingCompetitiveAwards}
                    programYear={
                      (effectiveProgramYear ?? selectedProgramYear).label
                    }
                    asOfDate={effectiveEndDate ?? undefined}
                    ranking={distinguishedRankingInputs}
                    clubStrengthQualifies={clubStrengthResult?.qualifies}
                    clubStrengthGrowth={clubStrengthResult?.growthPercent}
                    leadershipExcellenceQualifies={
                      leadershipExcellenceResult?.qualifies
                    }
                    leadershipExcellenceYears={
                      leadershipExcellenceResult?.consecutiveYears
                    }
                    leadershipExcellenceOnTrack={
                      leadershipExcellenceResult?.onTrack
                    }
                    educationTrainingQualifies={
                      officerAwardsResult?.educationTraining?.qualifies
                    }
                    clubGrowthQualifies={
                      officerAwardsResult?.clubGrowth?.qualifies
                    }
                    membershipRetention={membershipRetentionBadge}
                  />
                </div>

                {/* District Club Growth Achievement (#1476). The card owns the
                    effective-year gate — `clubGrowthAchievement.ts` holds the
                    one copy of it, and the log entry it belongs to is the
                    source of truth — so an out-of-scope year renders nothing
                    here rather than an empty or zeroed shell. The live running
                    total comes from the rankings row already fetched above;
                    each settled checkpoint comes from the first snapshot
                    after TI closed its month, via the hook (#3445). */}
                <div ref={setGrowthSlot} data-testid="growth-slot">
                  <ClubGrowthAchievementCard
                    held={!growthWanted}
                    programYear={
                      (effectiveProgramYear ?? selectedProgramYear).label
                    }
                    asOfDate={effectiveEndDate ?? undefined}
                    checkpointReads={clubGrowthCheckpoints}
                    isLoading={isLoadingClubGrowth}
                    toDateCount={districtRanking?.newCharteredClubs ?? null}
                  />
                </div>

                {/* Notable dates (#551) */}
                <NotableDatesSection
                  clubs={allClubs}
                  {...(districtId !== undefined && { districtId })}
                  {...(effectiveProgramYear?.year !== undefined && {
                    programYearStart: effectiveProgramYear.year,
                  })}
                />

                {/* Longest-serving clubs — secondary detail, folded behind a
                    disclosure below 768 px (audit §Epic B, #867). On desktop
                    MobileDisclosure renders the leaderboard directly. */}
                <MobileDisclosure
                  summaryLabel="Longest-serving clubs"
                  urlParam="clubsExpanded"
                >
                  <LongestServingClubsLeaderboard
                    clubs={allClubs}
                    {...(districtId !== undefined && { districtId })}
                  />
                </MobileDisclosure>
              </section>
            )}

            {/* Moved-region banner (#1821): the regions this district sat in
                in other program years, each linked for its own year. It
                mounts late (after the region-history file lands), so it sits
                BELOW the overview section: above it, the late mount pushed
                the whole stack down 237px (CLS 0.22–0.25 at 412px). Most
                districts never moved, so no slot is reserved for it. */}
            {districtId && (
              <DistrictRegionMoveBanner
                districtId={districtId}
                programYear={
                  (effectiveProgramYear ?? selectedProgramYear).label
                }
                history={regionHistory}
              />
            )}

            {/* Before this district existed (#2427): a new district's clubs
                under their former districts last year. It renders nothing
                until its slot nears the viewport and one history shard says
                the district is new, so established districts reserve no
                slot; it sits below the overview section for the same
                late-mount reason as the region banner above. */}
            {districtId &&
              hasOverviewData &&
              effectiveProgramYear &&
              predecessorPanelReady && (
                <React.Suspense fallback={null}>
                  <PredecessorHistoryPanel
                    districtId={districtId}
                    programYear={effectiveProgramYear.label}
                    clubs={allClubs}
                  />
                </React.Suspense>
              )}

            {/* #680 (ADR-005 §1): the membership/payment trend charts moved off
                the lean hub onto /trends. The DistrictSubnav above and the
                CTAs below are the entry points. */}

            {/* Subview CTAs — replace the retired tab strip. The inline
                Trends/Divisions/Vs-world content moved to its own
                routes (#679, #680, ADR-005); these CTAs are a secondary path
                alongside the subnav. */}
            {/* On the phone hub the sections are rows in the hub (#1842). */}
            {districtId && !isHubLayout && (
              <nav
                aria-label="District subviews"
                className="flex flex-wrap gap-2 pt-2"
              >
                <Link
                  to={`/district/${districtId}/clubs`}
                  className="inline-flex items-center px-4 py-2 min-h-[44px] rounded-md bg-tm-loyal-blue text-white font-tm-headline font-medium hover:bg-tm-loyal-blue-80"
                >
                  View all clubs →
                </Link>
                <Link
                  to={`/district/${districtId}/divisions`}
                  className="inline-flex items-center px-4 py-2 min-h-[44px] rounded-md border border-tm-loyal-blue text-tm-loyal-blue font-tm-headline font-medium hover:bg-tm-loyal-blue-10"
                >
                  Divisions &amp; areas →
                </Link>
                <Link
                  to={`/district/${districtId}/trends`}
                  className="inline-flex items-center px-4 py-2 min-h-[44px] rounded-md border border-tm-loyal-blue text-tm-loyal-blue font-tm-headline font-medium hover:bg-tm-loyal-blue-10"
                >
                  Membership &amp; payment trends →
                </Link>
                {/* The Analytics page is retired (#2159): its top-growth list
                    is the Clubs table sorted by net change. */}
                <Link
                  to={`/district/${districtId}/clubs?sort=netChange&dir=desc`}
                  className="inline-flex items-center px-4 py-2 min-h-[44px] rounded-md border border-tm-loyal-blue text-tm-loyal-blue font-tm-headline font-medium hover:bg-tm-loyal-blue-10"
                >
                  Top growing clubs →
                </Link>
                <Link
                  to={`/district/${districtId}/rankings`}
                  className="inline-flex items-center px-4 py-2 min-h-[44px] rounded-md border border-tm-loyal-blue text-tm-loyal-blue font-tm-headline font-medium hover:bg-tm-loyal-blue-10"
                >
                  Global rankings →
                </Link>
                {/* Council credentials (#2300) — a quiet text link here; the
                    page is also a district section since #2646 (D6). */}
                <Link
                  to={`/district/${districtId}/council`}
                  className="inline-flex items-center px-2 min-h-[44px] text-tm-loyal-blue font-tm-headline underline underline-offset-2"
                >
                  Council credentials
                </Link>
              </nav>
            )}

            {/* Red Vote promotion (#2090) — last on the Overview, and only
                once its data has rendered, so it never covers data or pushes
                it down. District-level only; never on club pages. Phones get
                it too since #2093 freed the hub's 4,000px page budget
                (e2e/district-overview-hub-mobile.smoke.ts). */}
            {districtId && hasOverviewData && !isLoadingOverview && (
              <RedVotePromo councilHref={`/district/${districtId}/council`} />
            )}
          </div>
        </div>
      </div>
    </ErrorBoundary>
  )
}

/**
 * Default export: thin wrapper that intercepts the legacy `?tab=…` URLs
 * (clubs / divisions / globalRankings) and redirects to their new routes
 * BEFORE the heavy DistrictDetailPageInner hooks run. Without this
 * guard, inner effects (date selection, etc.) would race against
 * `<Navigate>` and clobber the new URL's search params after the route
 * transition.
 */
const DistrictDetailPage: React.FC = () => {
  const { districtId } = useParams<{ districtId: string }>()
  const [searchParams] = useSearchParams()
  const legacyTarget = redirectLegacyDistrictTab(
    `http://localhost/district/${districtId ?? ''}?${searchParams.toString()}`,
    districtId
  )
  if (legacyTarget) {
    const [pathname, search = ''] = legacyTarget.split('?') as [string, string?]
    return (
      <Navigate to={{ pathname, search: search ? `?${search}` : '' }} replace />
    )
  }
  return <DistrictDetailPageInner />
}

export default DistrictDetailPage
