import { districtDisplayName } from '@taverns-red/shared-contracts'
import React, { useMemo } from 'react'
import { useParams } from 'react-router-dom'
import { useDistricts } from '../hooks/useDistricts'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { districtSectionHeading } from '../config/districtSections'
import { useDistrictCachedDates } from '../hooks/useDistrictData'
import { pickerDatesFrom } from '../utils/publishedDates'
import { useAggregatedAnalytics } from '../hooks/useAggregatedAnalytics'
import { useTimeSeries } from '../hooks/useTimeSeries'
import { usePerformanceTargets } from '../hooks/usePerformanceTargets'
import { usePaymentsTrend } from '../hooks/usePaymentsTrend'
import type { MultiYearPaymentData } from '../hooks/usePaymentsTrend'
import {
  computeYearOverYear,
  computePaymentYoYFromTimeSeries,
  getLatestPayments,
  detectTimeSeriesReformationDiscontinuity,
} from '../hooks/useTimeSeriesYoY'
import { useUrlProgramYear } from '../hooks/useUrlProgramYear'
import { useUrlSuccessPlanTargets } from '../hooks/useUrlSuccessPlanTargets'
import { goalsForProgramYear } from '../utils/successPlanTargets'
import {
  getAvailableProgramYears,
  filterDatesByProgramYear,
  getMostRecentDateInProgramYear,
  isDateInProgramYear,
  calculateProgramYearDay,
} from '../utils/programYear'
import { DistrictDetailHeader } from '../components/DistrictDetailHeader'
import { DistrictSubnav } from '../components/DistrictSubnav'
import {
  LazyMembershipTrendChart as MembershipTrendChart,
  LazyMembershipPaymentsChart as MembershipPaymentsChart,
  LazyYearOverYearComparison as YearOverYearComparison,
} from '../components/LazyCharts'
import { YearOverYearComparisonSkeleton } from '../components/YearOverYearComparisonSkeleton'
import { TrendChartSkeleton } from '../components/TrendChartSkeleton'
import { isDistrictSlotPending } from '../utils/districtSlotPending'
import ErrorBoundary from '../components/ErrorBoundary'
import { ChartSparklineExpand } from '../components/ChartSparklineExpand'

/* District Trends Page (#680, epic #674 Sprint 6, ADR-005 §1).
   Dedicated deep-linkable route for the membership / payments / YoY trend
   charts that previously scroll-stacked on the Overview hub. Lifted verbatim
   from DistrictDetailPage so the data wiring (#170 time-series preference,
   #243 multi-year payments, #269/#319 YoY override) is unchanged — only the
   address moved. PY / as-of-date state is URL-synced via useUrlProgramYear,
   so the route is shareable and survives reload + back. */

const DistrictTrendsPage: React.FC = () => {
  const { districtId } = useParams<{ districtId: string }>()

  const {
    selectedProgramYear,
    setSelectedProgramYear,
    selectedDate,
    setSelectedDate,
  } = useUrlProgramYear()

  const { data: districtsData } = useDistricts()
  const selectedDistrict = districtsData?.districts?.find(
    d => d.id === districtId
  )

  const { data: cachedDatesData, isPending: isDatesPending } =
    useDistrictCachedDates(districtId || '')
  const allCachedDates = useMemo(
    () => cachedDatesData?.dates || [],
    [cachedDatesData?.dates]
  )
  const availableProgramYears = useMemo(
    () => getAvailableProgramYears(allCachedDates),
    [allCachedDates]
  )

  React.useEffect(() => {
    if (availableProgramYears.length > 0) {
      const has = availableProgramYears.some(
        py => py.year === selectedProgramYear.year
      )
      if (!has) {
        const mostRecent = availableProgramYears[0]
        if (mostRecent) setSelectedProgramYear(mostRecent)
      }
    }
  }, [availableProgramYears, selectedProgramYear.year, setSelectedProgramYear])

  const cachedDatesInProgramYear = useMemo(
    () =>
      filterDatesByProgramYear(
        pickerDatesFrom(cachedDatesData),
        selectedProgramYear
      ),
    [cachedDatesData, selectedProgramYear]
  )

  const effectiveProgramYear = useMemo(() => {
    if (availableProgramYears.length === 0) return null
    const has = availableProgramYears.some(
      py => py.year === selectedProgramYear.year
    )
    if (has) return selectedProgramYear
    return availableProgramYears[0] ?? null
  }, [availableProgramYears, selectedProgramYear])

  const effectiveEndDate = useMemo(() => {
    if (!effectiveProgramYear) return null
    if (
      selectedDate &&
      isDateInProgramYear(selectedDate, effectiveProgramYear)
    ) {
      return selectedDate
    }
    const mostRecent = getMostRecentDateInProgramYear(
      allCachedDates,
      effectiveProgramYear
    )
    // null is unreachable here — effectiveProgramYear comes from
    // getAvailableProgramYears(allCachedDates). See getMostRecentDateInProgramYear
    // for why, and why a `|| endDate` fallback must not come back (#1323).
    return mostRecent
  }, [selectedDate, effectiveProgramYear, allCachedDates])

  const hasValidDates =
    effectiveProgramYear !== null && effectiveEndDate !== null

  // District Success Plan payments target (#2297), from `?targets=` (or the
  // targets the Overview carried in this tab), bound to the year on screen.
  // Resolved here and passed down (R3).
  const { targets: planTargets } = useUrlSuccessPlanTargets(districtId)
  const planGoals = goalsForProgramYear(
    planTargets,
    (effectiveProgramYear ?? selectedProgramYear).year
  )

  const {
    data: aggregatedAnalytics,
    isLoading: isLoadingAggregated,
    isError: isAggregatedError,
  } = useAggregatedAnalytics(
    hasValidDates ? districtId || null : null,
    effectiveEndDate ?? undefined
  )

  const { data: timeSeries } = useTimeSeries(
    hasValidDates ? districtId || null : null,
    // #1184: thread the selected program year so the series, base membership,
    // and YoY comparison follow the selector instead of the calendar-current PY
    // (R3 — the parent holds the PY; don't let the child self-select).
    effectiveProgramYear?.label
  )

  const { data: performanceTargets } = usePerformanceTargets(
    hasValidDates ? districtId || null : null,
    effectiveEndDate ?? undefined
  )

  // #1442: the 2026-07-01 reformation merged and split districts. A surviving
  // id that absorbed another one is not the district that held that id last
  // year, so every year-over-year figure on this page must be suppressed
  // rather than presented as growth. The time series is the only source here
  // that carries club counts for BOTH years, so the verdict is resolved once
  // at this level and passed down (R3) — usePaymentsTrend's own paymentsTrend
  // has no club counts and could not derive it.
  const rosterDiscontinuity = useMemo(
    () => detectTimeSeriesReformationDiscontinuity(timeSeries ?? null),
    [timeSeries]
  )
  const yoyUnavailableReason = rosterDiscontinuity?.isDiscontinuous
    ? rosterDiscontinuity.message
    : null

  const {
    data: paymentsTrendData,
    isLoading: isLoadingPaymentsTrend,
    error: paymentsTrendError,
  } = usePaymentsTrend(
    hasValidDates ? districtId || null : null,
    undefined,
    effectiveEndDate ?? undefined,
    effectiveProgramYear ?? undefined,
    performanceTargets ?? null,
    rosterDiscontinuity
  )

  // #1837: every chart slot is reserved from first paint until its query
  // settles — including the date-index window, where the queries are
  // disabled and report `isLoading: false`, so the old `isLoading &&` arms
  // painted nothing. Skeletons take each chart's loaded shape
  // (TrendChartSkeleton): the payments chart used to land first under a
  // short membership placeholder and get pushed off-screen (0.05 at 1280).
  const trendDates = { hasValidDates, datesSettled: !isDatesPending }
  const isAggregatedPending = isDistrictSlotPending(
    { hasData: !!aggregatedAnalytics, isError: !!isAggregatedError },
    trendDates
  )
  const isPaymentsPending = isDistrictSlotPending(
    { hasData: !!paymentsTrendData, isError: !!paymentsTrendError },
    trendDates
  )

  // #875 (epic #876, CC-3): the membership/payments charts are multi-series
  // Recharts that smear at 375px. Derive the collapsed-mobile sparkline series
  // from the SAME points the charts plot, so the sparkline-then-expand wrapper
  // (ChartSparklineExpand) previews the real trend. Desktop is untouched — the
  // wrapper renders its children verbatim at and above the 768px breakpoint.
  const membershipTrendPoints = useMemo(
    () =>
      timeSeries?.years[timeSeries.currentProgramYear]?.dataPoints.map(dp => ({
        date: dp.date,
        count: dp.membership,
      })) ??
      aggregatedAnalytics?.trends.membership ??
      [],
    [timeSeries, aggregatedAnalytics]
  )
  const membershipSparkline = useMemo(
    () => membershipTrendPoints.map(p => p.count),
    [membershipTrendPoints]
  )
  const latestMembership =
    membershipTrendPoints[membershipTrendPoints.length - 1]?.count ?? null
  const paymentsSparkline = useMemo(
    () => (paymentsTrendData?.currentYearTrend ?? []).map(p => p.payments),
    [paymentsTrendData]
  )
  const latestPayments = paymentsSparkline[paymentsSparkline.length - 1] ?? null

  const rawName = selectedDistrict?.name || districtId || ''
  const districtName = districtDisplayName(rawName)
  useDocumentTitle(
    districtName ? districtSectionHeading(districtName, 'trends') : null
  )

  const availableDates = cachedDatesInProgramYear.sort((a, b) =>
    b.localeCompare(a)
  )

  if (!districtId) {
    return null
  }

  return (
    <ErrorBoundary>
      <div className="district-detail-page-root">
        <div className="district-detail-page">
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
            freshnessPending={isDatesPending}
          />

          <DistrictSubnav districtId={districtId} />

          <section
            aria-label="Membership and payment trends"
            className="space-y-4 sm:space-y-6"
          >
            {/* Membership Trend Chart */}
            {aggregatedAnalytics ? (
              // #675: charts are React.lazy code-split; reserve space with a
              // fixed-height div but do NOT gate rendering on viewport
              // intersection.
              <ChartSparklineExpand
                urlId="membership"
                title="Membership trend"
                sparklineData={membershipSparkline}
                headline={
                  <>
                    {latestMembership !== null
                      ? `${latestMembership.toLocaleString()} members`
                      : 'Membership trend'}
                  </>
                }
              >
                <div style={{ minHeight: '400px' }}>
                  <MembershipTrendChart
                    membershipTrend={membershipTrendPoints}
                    isLoading={isLoadingAggregated}
                    // #1705: the PY the plotted points belong to — the
                    // series' own year when the time series is in, else the
                    // selector's (R3: passed down, never inferred).
                    programYear={
                      timeSeries?.currentProgramYear ??
                      effectiveProgramYear?.label
                    }
                    priorYearTrends={
                      // #238: overlay prior years for YoY comparison
                      timeSeries
                        ? timeSeries.availableYears
                            .filter(y => y !== timeSeries.currentProgramYear)
                            .map(y => ({
                              label: y,
                              data:
                                timeSeries.years[y]?.dataPoints.map(dp => ({
                                  date: dp.date,
                                  count: dp.membership,
                                })) ?? [],
                            }))
                            .filter(yt => yt.data.length > 0)
                        : undefined
                    }
                  />
                </div>
              </ChartSparklineExpand>
            ) : (
              isAggregatedPending && (
                <TrendChartSkeleton
                  label="membership trend"
                  statTiles={4}
                  legend
                />
              )
            )}

            {/* Membership Payments Chart (#243) */}
            {paymentsTrendData ? (
              <ChartSparklineExpand
                urlId="payments"
                title="Payments trend"
                sparklineData={paymentsSparkline}
                headline={
                  <>
                    {latestPayments !== null
                      ? `${latestPayments.toLocaleString()} payments`
                      : 'Payments trend'}
                  </>
                }
              >
                <div style={{ minHeight: '450px' }}>
                  <MembershipPaymentsChart
                    paymentsTrend={paymentsTrendData.currentYearTrend}
                    multiYearData={
                      // #243: Build multi-year payment data from time-series CDN
                      // (analytics CDN only has current year payments)
                      timeSeries
                        ? ((): MultiYearPaymentData => {
                            const currentPY = timeSeries.currentProgramYear
                            const currentData =
                              timeSeries.years[currentPY]?.dataPoints.map(
                                dp => ({
                                  date: dp.date,
                                  payments: dp.payments,
                                  programYearDay: calculateProgramYearDay(
                                    dp.date
                                  ),
                                })
                              ) ?? []
                            const previousYears = timeSeries.availableYears
                              .filter(y => y !== currentPY)
                              .map(y => ({
                                label: y,
                                data:
                                  timeSeries.years[y]?.dataPoints.map(dp => ({
                                    date: dp.date,
                                    payments: dp.payments,
                                    programYearDay: calculateProgramYearDay(
                                      dp.date
                                    ),
                                  })) ?? [],
                              }))
                              .filter(yt => yt.data.length > 0)
                            return {
                              currentYear: {
                                label: currentPY,
                                data: currentData,
                              },
                              previousYears,
                            }
                          })()
                        : paymentsTrendData.multiYearData
                    }
                    statistics={
                      // #269: Override YoY when time-series data provides
                      // multi-year payment history (analytics CDN is
                      // current-year-only)
                      (() => {
                        const tsYoY = computePaymentYoYFromTimeSeries(
                          timeSeries ?? null
                        )
                        if (tsYoY) {
                          // Use time-series payments for consistency (#319)
                          const tsPayments = getLatestPayments(
                            timeSeries ?? null
                          )
                          return {
                            ...paymentsTrendData.statistics,
                            ...(tsPayments !== null && {
                              currentPayments: tsPayments,
                            }),
                            yearOverYearChange: tsYoY.yearOverYearChange,
                            trendDirection: tsYoY.trendDirection,
                          }
                        }
                        return paymentsTrendData.statistics
                      })()
                    }
                    isLoading={isLoadingPaymentsTrend}
                    planTarget={planGoals?.payments ?? null}
                  />
                </div>
              </ChartSparklineExpand>
            ) : (
              isPaymentsPending && (
                <TrendChartSkeleton
                  label="payments trend"
                  statTiles={3}
                  plotHeight={350}
                  legend
                />
              )
            )}

            {/* Year-Over-Year Comparison */}
            {aggregatedAnalytics ? (
              <div style={{ minHeight: '300px' }}>
                <YearOverYearComparison
                  {...(computeYearOverYear(timeSeries ?? null) && {
                    yearOverYear: computeYearOverYear(timeSeries ?? null)!,
                  })}
                  unavailableReason={yoyUnavailableReason}
                  currentYear={{
                    // Use time-series membership when available (#319) to match
                    // the membership chart above.
                    totalMembership:
                      timeSeries?.currentMembership ??
                      aggregatedAnalytics.summary.totalMembership,
                    distinguishedClubs:
                      aggregatedAnalytics.summary.distinguishedClubs.total,
                    thrivingClubs:
                      aggregatedAnalytics.summary.clubCounts.thriving,
                    totalClubs: aggregatedAnalytics.summary.clubCounts.total,
                  }}
                  isLoading={isLoadingAggregated}
                />
              </div>
            ) : (
              isAggregatedPending && <YearOverYearComparisonSkeleton />
            )}
          </section>
        </div>
      </div>
    </ErrorBoundary>
  )
}

export default DistrictTrendsPage
