import { districtDisplayName } from '@taverns-red/shared-contracts'
import { DistinguishedBasisNote } from '../components/DistinguishedCount'
import React, { useMemo } from 'react'
import { useParams } from 'react-router-dom'
import { useDistricts } from '../hooks/useDistricts'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { districtSectionHeading } from '../config/districtSections'
import { useDistrictCachedDates } from '../hooks/useDistrictData'
import { pickerDatesFrom } from '../utils/publishedDates'
import { useDistrictStatistics } from '../hooks/useMembershipData'
import { useDistrictAnalytics } from '../hooks/useDistrictAnalytics'
import { useUrlProgramYear } from '../hooks/useUrlProgramYear'
import { useUrlStringSet } from '../hooks/useUrlStringSet'
import {
  getAvailableProgramYears,
  filterDatesByProgramYear,
  getMostRecentDateInProgramYear,
  isDateInProgramYear,
} from '../utils/programYear'
import { extractDivisionPerformance } from '../utils/extractDivisionPerformance'
import { applyPipelineDistinguished } from '../utils/divisionAreaDistinguished'
import { DistrictDetailHeader } from '../components/DistrictDetailHeader'
import { DistrictSubnav } from '../components/DistrictSubnav'
import { DivisionPerformanceCards } from '../components/DivisionPerformanceCards'
import DistinguishedProgramCriteriaExplainer from '../components/DistinguishedProgramCriteriaExplainer'
import { DivisionAreaRecognitionPanel } from '../components/DivisionAreaRecognitionPanel'
import { isDistrictSlotPending } from '../utils/districtSlotPending'
import ErrorBoundary from '../components/ErrorBoundary'

/* District Divisions Page (#571, epic #568 Phase 3).
   Dedicated route for the divisions / areas subview. Shows DDP criteria,
   per-division performance cards, and the area-level recognition panel.
   Reused from the previous Divisions tab body in DistrictDetailPage. */

const DistrictDivisionsPage: React.FC = () => {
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

  const {
    data: districtStatistics,
    isLoading: isLoadingStatistics,
    isError: isStatisticsError,
  } = useDistrictStatistics(
    hasValidDates ? districtId || null : null,
    effectiveEndDate ?? undefined,
    'divisions'
  )

  // The published confirmed / provisional counts per division and area
  // (#2580), from the district analytics read the other district pages share
  // through the query cache. Nothing waits for it (#1901): the cards render
  // their snapshot-only columns at once and placeholders hold the status and
  // counts until the published ones land, so nothing flips. If
  // it fails or the file predates the field, the snapshot's count stands.
  const { data: analytics, isLoading: isLoadingCounts } = useDistrictAnalytics(
    hasValidDates ? districtId || null : null,
    undefined,
    effectiveEndDate ?? undefined
  )
  const publishedCounts = analytics?.distinguishedCountsByDivision

  // #1837: reserve both data slots from first paint until the statistics
  // settle — including the date-index window, where the query is disabled and
  // reports `isLoading: false`. Rendering nothing there put the static DDP
  // criteria at the top and landed the division list above it (CLS 0.20).
  const isSlotPending = isDistrictSlotPending(
    { hasData: !!districtStatistics, isError: !!isStatisticsError },
    { hasValidDates, datesSettled: !isDatesPending }
  )

  // Open divisions in the phone progress summary (#1862): `?summary=A,B`,
  // page-owned so a shared link or a division-page round trip restores them.
  const [openSummaryDivisions, setOpenSummaryDivisions] =
    useUrlStringSet('summary')

  const rawName = selectedDistrict?.name || districtId || ''
  const districtName = districtDisplayName(rawName)
  useDocumentTitle(
    districtName ? districtSectionHeading(districtName, 'divisions') : null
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

          <div className="space-y-4 sm:space-y-6">
            {districtStatistics && effectiveEndDate ? (
              <DivisionPerformanceCards
                districtSnapshot={districtStatistics}
                isLoading={isLoadingStatistics}
                countsPending={isLoadingCounts}
                snapshotTimestamp={effectiveEndDate}
                districtId={districtId}
                distinguishedCountsByDivision={publishedCounts}
              />
            ) : isSlotPending ? (
              <DivisionPerformanceCards
                districtSnapshot={undefined}
                isLoading
                snapshotTimestamp={effectiveEndDate ?? ''}
                districtId={districtId}
              />
            ) : (
              isStatisticsError && (
                // Same panel chrome as the loaded list, so a failed read does
                // not collapse the slot either (Lesson 125).
                <DivisionPerformanceCards
                  districtSnapshot={undefined}
                  snapshotTimestamp={effectiveEndDate ?? ''}
                  districtId={districtId}
                />
              )
            )}

            {publishedCounts?.some(
              d => d.distinguishedCounts.provisional > 0
            ) && <DistinguishedBasisNote className="text-sm" />}

            {districtStatistics && effectiveEndDate ? (
              <>
                <DistinguishedProgramCriteriaExplainer />
                <DivisionAreaRecognitionPanel
                  divisions={applyPipelineDistinguished(
                    extractDivisionPerformance(
                      districtStatistics,
                      effectiveEndDate
                    ),
                    publishedCounts,
                    effectiveEndDate
                  )}
                  isLoading={isLoadingStatistics || isLoadingCounts}
                  openDivisions={openSummaryDivisions}
                  onOpenDivisionsChange={setOpenSummaryDivisions}
                />
              </>
            ) : isSlotPending ? (
              // Nothing is drawn under the skeleton list: the real list has
              // 6 to 9 rows, so anything there moved when it landed (130px on
              // D86, #2793). The criteria and panel arrive with the list
              // instead, and this reserve keeps the shell footer off screen
              // (DistrictDivisionsPage.test.tsx, district-subpages-cls.smoke.ts).
              <div
                data-testid="divisions-below-reserve"
                aria-hidden="true"
                style={{ minHeight: '100vh' }}
              />
            ) : (
              <DistinguishedProgramCriteriaExplainer />
            )}
          </div>
        </div>
      </div>
    </ErrorBoundary>
  )
}

export default DistrictDivisionsPage
