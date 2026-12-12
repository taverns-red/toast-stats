import React, { useMemo, useRef } from 'react'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useQuery } from '@tanstack/react-query'
import { fetchCdnRankings, fetchCdnRankingsForDate } from '../services/cdn'
import { aggregateRegions } from '../utils/aggregateRegions'
import { RegionsLeaderboard } from '../components/RegionsLeaderboard'
import { RegionFinder } from '../components/RegionFinder'
import { RegionsPageLoadingShell } from '../components/RegionLoadingShells'
import { ErrorDisplay } from '../components/ErrorDisplay'
import { useUrlState } from '../hooks/useUrlState'
import { useProgramYearControls } from '../hooks/useProgramYearControls'
import { DataControlsBar } from '../components/DataControlsBar'
import { RegionSubnav } from '../components/rollups/RegionSubnav'
import { useRegionTrends } from '../hooks/useRegionTrends'
import { useRegionRollups } from '../hooks/useRegionRollups'
import { DistinguishedBasisNote } from '../components/DistinguishedCount'
import { regionProvisionalMap } from '../utils/rollupDistinguished'
import { useIsMobile } from '../hooks/useIsMobile'
import { regionsTrainingOverview } from '../utils/regionTraining'
import { RegionsTrainingWorld } from '../components/RegionsTrainingWorld'
import { ContextBar } from '../components/ContextBar'
import { ContextSheetControls } from '../components/ContextSheetControls'
import { formatFreshnessLine } from '../utils/contextBar'
import { isEndedProgramYear } from '../utils/latestDateLabel'
import {
  countUnassignedDistricts,
  formatRegionCount,
} from '../utils/regionCount'

/* Region selection is URL state (#979) so it survives reload, back, and shared
   links — `?region=07`. Module-level options keep a stable reference so
   useUrlState's value memo isn't busted each render. `null` ("All regions")
   serialises to '' and is dropped from the URL, keeping the default clean. */
const REGION_URL_OPTIONS = {
  parse: (raw: string): string | null => raw || null,
  serialize: (value: string | null): string => value ?? '',
}

/* RegionsPage (#496) — overview of all 14 numbered regions.

   Composes the Sprint A utility + Sprint B components against the
   shared rankings.json feed. No new data; no pipeline changes; the
   /regions surface is purely a client-side grouping of the existing
   per-district feed.

   DNAR (District-Not-Assigned-Region) districts are filtered OUT of
   the table. When non-zero, they're surfaced as a small footnote so the
   count is visible without polluting the leaderboard. */

const RegionsPage: React.FC = () => {
  useDocumentTitle('Regions')
  // PY selector state (#1301) — the page owns program year/date (R3) and
  // threads the selected snapshot date into its own rankings query so
  // switching the year re-queries.
  const {
    selectedProgramYear,
    setSelectedProgramYear,
    selectedDate,
    setSelectedDate,
    availableProgramYears,
    cachedDates,
    effectiveDate,
    isLatestSnapshot,
    isDatesPending,
  } = useProgramYearControls()

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['district-rankings', effectiveDate ?? 'latest'],
    queryFn: async () => {
      if (effectiveDate) return fetchCdnRankingsForDate(effectiveDate)
      return fetchCdnRankings()
    },
    staleTime: 15 * 60 * 1000,
    // Keep the last rows only until the dates index answers. Rows from another
    // date would be drawn next to this date's rollups, which give the
    // "+N qualifying today" counts and the training figures
    // (RegionsPage.dateGate.test.tsx).
    placeholderData: prev => (effectiveDate === undefined ? prev : undefined),
  })

  const [selectedRegion, setSelectedRegion] = useUrlState<string | null>(
    'region',
    null,
    REGION_URL_OPTIONS
  )

  const rollups = useMemo(
    () => (data?.rankings ? aggregateRegions(data.rankings) : []),
    [data]
  )

  // Available region ids for the finder, sorted numerically (01, 02, … 14).
  const regionIds = useMemo(
    () => rollups.map(r => r.region).sort((a, b) => Number(a) - Number(b)),
    [rollups]
  )

  // One membership sparkline per region (#2127) from ONE file for the
  // page's own program year and pinned date (R3), not ~94 district series.
  const { trends, isPending: trendsPending } = useRegionTrends(
    regionIds,
    selectedProgramYear.label,
    effectiveDate
  )

  // Officer training per region and for the world (#2330), from ONE read
  // of the date's region-rollups.json (the file /regions/health and
  // /region/:n/training read, same query key), at the page's own program
  // year and date (R3). No file or no field = "not available", never 0%.
  const {
    rollups: regionRollups,
    snapshotDate: rollupsDate,
    isLoading: rollupsLoading,
  } = useRegionRollups(effectiveDate)
  const provisionalByRegion = useMemo(
    () => regionProvisionalMap(regionRollups),
    [regionRollups]
  )
  const trainingDate = rollupsDate ?? effectiveDate ?? null
  const training = useMemo(
    () =>
      trainingDate
        ? regionsTrainingOverview(
            regionRollups,
            trainingDate,
            selectedProgramYear.label
          )
        : null,
    [regionRollups, trainingDate, selectedProgramYear.label]
  )

  // The leaderboard owns the sort and the columns; it hands its export up here
  // for the phone's Page options (RegionsPage.phoneExport.test.tsx, #3573).
  const exportLeaderboardCsv = useRef<(() => void) | null>(null)

  const isPhone = useIsMobile(768)
  const worldTraining = training && <RegionsTrainingWorld overview={training} />

  // Derive (don't sync) the effective selection: a stale selection that a
  // refetch dropped self-heals to "All" at render time, so the user is never
  // stranded on an empty grid — and no setState-in-effect.
  const effectiveRegion =
    selectedRegion && regionIds.includes(selectedRegion) ? selectedRegion : null

  // Filter step (R11): "All" (null) shows every region; a selection isolates
  // one row in the leaderboard so the user can jump straight to it instead of
  // scanning all 14 (#685).
  const displayedRollups = useMemo(
    () =>
      effectiveRegion
        ? rollups.filter(r => r.region === effectiveRegion)
        : rollups,
    [rollups, effectiveRegion]
  )

  const dnarCount = useMemo(
    () => (data?.rankings ? countUnassignedDistricts(data.rankings) : 0),
    [data]
  )

  // The series file is tiny and fetched in parallel with the rankings; the
  // FIRST paint waits for its answer (file or 404) so the Trend column never
  // appears or vanishes under the reader (CLS). A later year switch keeps
  // the page up and reserves the column while the new year loads. The
  // region rollups (~9 KB, #2330) are waited for the same way, so the world
  // training line above the table never pushes it down.
  if (isLoading || ((trendsPending || rollupsLoading) && !error))
    return <RegionsPageLoadingShell />
  if (error || !data) {
    return (
      <div className="app-shell__page">
        <ErrorDisplay
          error={error ?? 'Failed to fetch'}
          title="Could not load regions"
          subject="the regions"
          onRetry={() => {
            refetch()
          }}
        />
      </div>
    )
  }

  const lede =
    'Aggregate ranking of the Toastmasters regions. Select a region to drill into its districts.'

  return (
    <div className="districts-page">
      {/* Phone context bar (#2653, as on /region/:n): below 768 it replaces
          the 212px header stack, so the first region row is on screen. PY and
          date are this page's own state (R3), set through the same setters. */}
      <ContextBar
        title="Regions"
        programYear={selectedProgramYear}
        date={effectiveDate}
        controls={
          <ContextSheetControls
            availableProgramYears={availableProgramYears}
            selectedProgramYear={selectedProgramYear}
            onProgramYearChange={setSelectedProgramYear}
            availableDates={cachedDates}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
            resolvedDate={effectiveDate}
            resolvedYearEnded={isEndedProgramYear(
              selectedProgramYear,
              availableProgramYears
            )}
            freshness={formatFreshnessLine({
              asOfDate: data?.asOfDate,
              snapshotDate: effectiveDate,
              isLatest: isLatestSnapshot,
            })}
          />
        }
        actions={
          <button
            type="button"
            className="context-sheet__action"
            disabled={displayedRollups.length === 0}
            onClick={() => exportLeaderboardCsv.current?.()}
          >
            Export CSV
          </button>
        }
        about={lede}
        trail={[{ label: 'Regions' }]}
      />
      <header className="districts-page-header">
        <div className="districts-page-header__intro">
          <p className="districts-page-header__eyebrow">
            All regions · {formatRegionCount(regionIds.length, dnarCount)}
          </p>
          <h1 className="districts-page-header__title">Regions</h1>
          <p className="districts-page-header__lede">{lede}</p>
        </div>
        <div className="districts-page-header__actions">
          <DataControlsBar
            latestSnapshotDate={effectiveDate}
            asOfDate={data?.asOfDate}
            isLatest={isLatestSnapshot}
            availableProgramYears={availableProgramYears}
            selectedProgramYear={selectedProgramYear}
            onProgramYearChange={setSelectedProgramYear}
            availableDates={cachedDates}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
            namesResolvedDate
            resolvedDate={effectiveDate}
            resolvedYearEnded={isEndedProgramYear(
              selectedProgramYear,
              availableProgramYears
            )}
            freshnessPending={isDatesPending}
          />
        </div>
      </header>

      <RegionSubnav base="/regions" label="Regions sections" />

      <RegionFinder
        regions={regionIds}
        selected={effectiveRegion}
        onSelect={setSelectedRegion}
      />

      {/* World training reference (#2330): above the table from 768,
          below it on phones so the table stays within the 375
          first-content budget (mobile-375-gate). Rendered in that place,
          not moved by CSS, so reading order matches what is seen. */}
      {!isPhone && worldTraining}

      <section className="my-6" aria-labelledby="regions-table-heading">
        <h2 id="regions-table-heading" className="sr-only">
          Region leaderboard
        </h2>
        <RegionsLeaderboard
          rollups={displayedRollups}
          trends={trends}
          training={rollupsLoading ? 'loading' : training}
          provisionalByRegion={provisionalByRegion}
          asOfDate={data.asOfDate}
          exportRef={exportLeaderboardCsv}
        />
        {provisionalByRegion.size > 0 && (
          <DistinguishedBasisNote className="text-sm mt-2" />
        )}
      </section>

      {isPhone && worldTraining}

      {dnarCount > 0 && (
        <p className="text-xs text-gray-500 theme-dark:text-gray-400 mt-6 italic">
          {dnarCount} district{dnarCount === 1 ? '' : 's'} not yet assigned to a
          region — not shown above.
        </p>
      )}
    </div>
  )
}

export default RegionsPage
