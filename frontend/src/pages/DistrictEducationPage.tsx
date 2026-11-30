import { districtDisplayName } from '@taverns-red/shared-contracts'
import React, { useMemo } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { useDistricts } from '../hooks/useDistricts'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { districtSectionHeading } from '../config/districtSections'
import { useDistrictCachedDates } from '../hooks/useDistrictData'
import { pickerDatesFrom } from '../utils/publishedDates'
import { useDistrictAnalytics } from '../hooks/useDistrictAnalytics'
import { useDistrictStatistics } from '../hooks/useMembershipData'
import { useUrlProgramYear } from '../hooks/useUrlProgramYear'
import { useEducationRollupIndex } from '../hooks/useEducationRollup'
import {
  getAvailableProgramYears,
  filterDatesByProgramYear,
  getMostRecentDateInProgramYear,
  isDateInProgramYear,
} from '../utils/programYear'
import { buildDistrictEducation } from '../utils/districtEducation'
import { computeEducationAwardRankings } from '../utils/educationAwardRankings'
import { extractEducationLevels } from '../utils/extractEducationLevels'
import {
  districtEducationTrend,
  educationYearsSparkline,
  skipsProgramYears,
  type EducationTrendYear,
} from '../utils/educationTrend'
import { DistrictDetailHeader } from '../components/DistrictDetailHeader'
import { DistrictSubnav } from '../components/DistrictSubnav'
import { DistrictEducationView } from '../components/DistrictEducationView'
import { EducationAwardsLeaderboard } from '../components/EducationAwardsLeaderboard'
import { EducationLevelsCard } from '../components/EducationLevelsCard'
import { EducationYearBars } from '../components/education/EducationYearBars'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import ErrorBoundary from '../components/ErrorBoundary'

/* District Education page (#1793, epic #1781) — `/district/:id/education`.
   The DD/PQD view of education awards this program year to date: totals,
   level × path, which divisions and areas produce them, and the two
   education-award leaderboards (moved here from Analytics). Ledger only:
   it reads the reports sidecar the analytics hook already fetches for the
   snapshot — no new pipeline artifact. Program year and date come from the
   shared URL-synced page controls and are passed down (R3); the dataset's
   own `programYear` is only checked against them, never used instead. */

const shortPy = (py: string) => `${py.slice(0, 4)}-${py.slice(7)}`

/** The sparkline-expand headline: the selected PY's total (#1793). */
function yearsHeadline(
  programYear: string,
  selected: EducationTrendYear | null,
  isPriorProgramYear: boolean
): string {
  const py = shortPy(programYear)
  if (!selected) return `${py}: no row in the education rollup`
  if (!selected.totals) return `${py}: not available`
  const n = selected.totals.awards.toLocaleString()
  return `${py}: ${n} awards${isPriorProgramYear ? '' : ' to date'}`
}

const DistrictEducationPage: React.FC = () => {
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
    // null is unreachable here — see getMostRecentDateInProgramYear (#1323).
    return getMostRecentDateInProgramYear(allCachedDates, effectiveProgramYear)
  }, [selectedDate, effectiveProgramYear, allCachedDates])

  const hasValidDates =
    effectiveProgramYear !== null && effectiveEndDate !== null

  const { data: analytics, isLoading: analyticsLoading } = useDistrictAnalytics(
    hasValidDates ? districtId || null : null,
    effectiveProgramYear?.startDate,
    effectiveEndDate ?? undefined
  )

  const clubs = useMemo(
    () =>
      (analytics?.allClubs ?? []).map(club => ({
        clubId: club.clubId,
        clubName: club.clubName,
        divisionId: club.divisionId,
        areaId: club.areaId,
        membershipBase: club.membershipBase ?? 0,
      })),
    [analytics]
  )

  const education = useMemo(() => {
    if (!effectiveProgramYear || !analytics) return null
    return buildDistrictEducation({
      reports: analytics.districtReports ?? null,
      programYear: effectiveProgramYear.label,
      clubs,
    })
  }, [analytics, clubs, effectiveProgramYear])

  // Any-date fallback (#2159, kept from the retired Analytics page): when the
  // ledger is absent for this date, the club performance report's education
  // columns still give level totals. Fetched only then — a date with the
  // ledger never reads the raw snapshot.
  const ledgerAbsent = education !== null && education.status !== 'available'
  const { data: districtStatistics } = useDistrictStatistics(
    ledgerAbsent ? districtId || null : null,
    effectiveEndDate ?? undefined,
    'divisions'
  )
  const csvEducationLevels = useMemo(
    () =>
      ledgerAbsent && districtStatistics
        ? extractEducationLevels(districtStatistics)
        : null,
    [ledgerAbsent, districtStatistics]
  )

  // Education-award leaderboards (#1592) — per-club ratios over the July 1
  // membership base, from the same reports dataset.
  const rankings = useMemo(() => {
    if (!analytics) return null
    return computeEducationAwardRankings(
      clubs,
      analytics.districtReports ?? null
    )
  }, [analytics, clubs])

  // Multi-year bars (#1807): the district's row of the #1801 rollup index,
  // ledger only. Independent of this date's report, so they show even when
  // the selected date has no ledger. Not published yet → no section.
  const { index: rollupIndex } = useEducationRollupIndex()
  const trend = useMemo(
    () => districtEducationTrend(rollupIndex, districtId || ''),
    [rollupIndex, districtId]
  )

  // Below 768 the bars collapse to sparkline-expand (#1793): the headline
  // is the page's selected PY (R3), "to date" while it is the newest PY.
  // Prior vs current PY, from the page's own PY selection against the
  // district's newest PY with data (R3), never reports.programYear.
  const isPriorProgramYear =
    effectiveProgramYear !== null &&
    availableProgramYears[0] !== undefined &&
    effectiveProgramYear.year < availableProgramYears[0].year

  // Below 768 the bars collapse to sparkline-expand (#1793): the headline
  // is the page's selected PY (R3), "to date" while it is the newest PY.
  const yearsSparkline = useMemo(() => {
    if (!effectiveProgramYear) return null
    const { series, selected } = educationYearsSparkline(
      trend,
      effectiveProgramYear.label
    )
    return {
      urlId: 'education-years',
      series,
      headline: yearsHeadline(
        effectiveProgramYear.label,
        selected,
        isPriorProgramYear
      ),
    }
  }, [trend, effectiveProgramYear, isPriorProgramYear])

  const rawName = selectedDistrict?.name || districtId || ''
  const districtName = districtDisplayName(rawName)
  useDocumentTitle(
    districtName ? districtSectionHeading(districtName, 'education') : null
  )

  const availableDates = cachedDatesInProgramYear.sort((a, b) =>
    b.localeCompare(a)
  )

  const loading =
    !hasValidDates || analyticsLoading || !education || !effectiveEndDate

  // In-page anchors (`#leaderboards`, the Analytics redirect target) exist
  // only once the content renders, so scroll to them then.
  const { hash } = useLocation()
  React.useEffect(() => {
    if (loading || !hash) return
    document
      .getElementById(decodeURIComponent(hash.slice(1)))
      ?.scrollIntoView?.({ block: 'start' })
  }, [loading, hash])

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

          {loading ? (
            <LoadingSkeleton variant="card" />
          ) : (
            <>
              <DistrictEducationView
                education={education}
                snapshotDate={effectiveEndDate}
                isPriorProgramYear={isPriorProgramYear}
                programYear={effectiveProgramYear.label}
                districtId={districtId}
              />
              {csvEducationLevels && csvEducationLevels.total > 0 && (
                <section
                  className="education-csv-fallback"
                  aria-label="Education levels from the club performance report"
                >
                  <p className="education-provenance">
                    From the club performance report for {effectiveEndDate}.
                    These are TI&apos;s DCP-credited counts, so they will not
                    match the education ledger exactly.
                  </p>
                  <EducationLevelsCard totals={csvEducationLevels} />
                </section>
              )}
              {trend.length > 0 && effectiveProgramYear && yearsSparkline && (
                <EducationYearBars
                  years={trend}
                  programYear={effectiveProgramYear.label}
                  sparkline={yearsSparkline}
                  note={
                    <>
                      Every ledger award in each program year; the current year
                      is to date. Legacy awards ended with the move to Pathways.
                      {skipsProgramYears(trend) &&
                        ' District numbers are reused: years this number was not a district are left out.'}
                    </>
                  }
                />
              )}
              {rankings && (
                <section
                  id="leaderboards"
                  className="education-leaderboards"
                  aria-label="Education award leaderboards"
                >
                  <EducationAwardsLeaderboard
                    rankings={rankings}
                    districtId={districtId}
                    isPriorProgramYear={isPriorProgramYear}
                  />
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </ErrorBoundary>
  )
}

export default DistrictEducationPage
