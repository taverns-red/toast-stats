import React, { useState, useRef, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { fetchCdnRankings, fetchCdnRankingsForDate } from '../services/cdn'
import { useCompetitiveAwards } from '../hooks/useCompetitiveAwards'
import {
  clubGrowthHoldings,
  useClubGrowthRecipients,
  type ClubGrowthHolding,
} from '../hooks/useClubGrowthRecipients'
import { AwardsRaceSection } from '../components/AwardsRaceSection'
import { LazyHistoricalRankChart as HistoricalRankChart } from '../components/LazyCharts'
import { ChartSparklineExpand } from '../components/ChartSparklineExpand'
import { useProgramYearControls } from '../hooks/useProgramYearControls'
import {
  DataControlsBar,
  FRESHNESS_PILL_WIDTH,
} from '../components/DataControlsBar'
import { isEndedProgramYear } from '../utils/latestDateLabel'
import { useRankHistory } from '../hooks/useRankHistory'
import InfoTooltip from '../components/InfoTooltip'
import { RecognitionLegend } from '../components/recognition/RecognitionLegend'
import { RecognitionFilterBar } from '../components/recognition/RecognitionFilterBar'
import {
  EMPTY_RECOGNITION_FILTER,
  districtMatchesRecognition,
  isRecognitionFilterActive,
} from '../components/recognition/recognitionFilter'
import { useUrlRecognitionFilter } from '../hooks/useUrlRecognitionFilter'
import { DistrictChipAndName } from '../components/DistrictChipAndName'
import { useMyDistrict } from '../hooks/useMyDistrict'
import { useLastVisit } from '../hooks/useLastVisit'
import { useUrlSort } from '../hooks/useUrlSort'
import { useUrlState } from '../hooks/useUrlState'
import { useUrlBoolean } from '../hooks/useUrlBoolean'
import { useUrlStringSet } from '../hooks/useUrlStringSet'
import { useDebounce } from '../hooks/useDebounce'
import { ProgramYearTitleSuffix } from '../components/ProgramYearTitleSuffix'
import { DistrictRanking } from '../types/districts'
import { LazyDistrictRankingsTable } from '../components/lazy/LazyDistrictRankingsTable'
import { preloadDistrictRankingsTable } from '../components/lazy/districtRankingsTableChunk'
import type { RankedDistrict } from '../components/rankingsTableFeatures'
import {
  formatNumber,
  formatPercentage,
  medalOf,
  rankBadgeClassName,
} from '../utils/rankingsFormat'
import { arrayToCSV, downloadCSV } from '../utils/csvExport'
import { myDistrictToggleLabel, signedDelta } from '../utils/displayFormat'
import {
  countUnassignedDistricts,
  formatRegionCount,
} from '../utils/regionCount'
import {
  PriorityColumnsTable,
  type PriorityMetric,
} from '../components/PriorityColumnsTable'
import { useIsMobile } from '../hooks/useIsMobile'
import { useScrollEdges } from '../hooks/useScrollEdges'
import { LandingContextBar } from '../components/LandingContextBar'
import { LandingSearch } from '../components/LandingSearch'
import {
  MyDistrictCard,
  MyDistrictCardReserve,
} from '../components/MyDistrictCard'
import { WorldPulse } from '../components/WorldPulse'
import { RedVoteBlock, RedVoteLine } from '../components/RedVoteBlock'
import { ErrorDisplay } from '../components/ErrorDisplay'
import {
  DistinguishedBasisNote,
  DistinguishedCount,
} from '../components/DistinguishedCount'
import { useRegionRollups } from '../hooks/useRegionRollups'
import {
  districtProvisionalMap,
  worldDistinguishedCounts,
} from '../utils/rollupDistinguished'

// #922 — pinned widths for the renderShell header-actions skeleton, one per
// loaded-toolbar item (measured at 390px, both engines). The widths only
// steer the flex WRAP (pill + PY chip on row 1, date chip wrapping to row 2
// at phone widths); the reserved height comes from the shared 44px
// touch-target floor + the real __actions container's gaps. If the loaded
// toolbar's content changes, e2e/landing-mobile-cls.smoke.ts fails the PR
// preview and these get re-measured.
const ACTIONS_SKELETON_WIDTHS = {
  // "Data fresh · <date>" pill — shares DataControlsBar's placeholder width
  // so the shell skeleton and the loaded toolbar's pending state agree.
  // Width tracks the date text; the pill+PY row has ~60px of slack at 390px
  // before a longer date changes the wrap. If the dates query ultimately
  // FAILS (settled, no date), the loaded toolbar renders 2 chips — one row
  // shorter than reserved; an accepted residual for that degraded path.
  freshnessPill: FRESHNESS_PILL_WIDTH,
  pyChip: 100, // "PY 26–27 ▾" picker (#2171 compact face, measured)
  // "Nov 26, 2026 · latest ▾" picker (#3440). A current-year face holds the
  // widest "latest" label (May 30: 111.5px) + 24 padding + 2 border + 6 gap +
  // 6.2 caret = 149.7px; the same sum for "year end" (128.5px) gives 166.7px,
  // the width measured on the #3576 preview. No rule changes the font or
  // padding from 768 up. Below 768 the skeleton is hidden;
  // e2e/landing-header-tablet.smoke.ts checks the shell against the header.
  dateChip: 150,
  // An ended year's face: 166.7px measured on the preview, rounded up.
  dateChipYearEnd: 167,
  exportBtn: 105, // "Export CSV" action button
  shareBtn: 85, // "Share" action button
} as const

// Shared parse/serialize for the comma-joined string-list URL param
// (?regions=). Module-level so their identity is stable across renders (#978).
// (`?pinned=` used the same helpers until select-to-compare was retired in
// #1364; an old link carrying the param is simply never read.)
const EMPTY_LIST: string[] = []
const parseList = (v: string): string[] =>
  v ? v.split(',').filter(Boolean) : []
const serializeList = (a: string[]): string => a.join(',')
const LIST_OPTS = { parse: parseList, serialize: serializeList }

/** The loading shell's reserve chips are disabled, so this never fires. */
const noopRecognitionChange = () => {}

/** Phone rankings reveal step — the MobileRowList "show more" rhythm. */
const PHONE_ROWS_STEP = 25

/* Phone identity cell (#1834): the my-district star (a 44px button, same
   labels as the full table's) beside the district chip, which links to the
   district. Award badges live in the full table. */
const PhoneDistrictIdentity: React.FC<{
  district: RankedDistrict
  isMine: boolean
  onToggleMine: () => void
  /** Set for a row pinned out of rank order: show where it really ranks. */
  pinnedRank?: number | undefined
}> = ({ district, isMine, onToggleMine, pinnedRank }) => (
  <span className="flex flex-wrap items-center gap-x-1 min-w-0">
    <button
      type="button"
      onClick={onToggleMine}
      aria-label={myDistrictToggleLabel(district.districtId, isMine)}
      aria-pressed={isMine}
      className={`districts-rankings-table__touch-btn flex-shrink-0 inline-flex items-center justify-center rounded ${
        isMine
          ? 'text-tm-loyal-blue'
          : 'text-[var(--ink-3)] hover:text-tm-loyal-blue'
      }`}
    >
      <svg
        className="w-4 h-4"
        fill={isMine ? 'currentColor' : 'none'}
        stroke="currentColor"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z"
        />
      </svg>
    </button>
    <Link to={`/district/${district.districtId}`} className="min-w-0">
      <DistrictChipAndName
        districtId={district.districtId}
        name={district.districtName}
        nameClassName="truncate text-sm font-medium"
      />
    </Link>
    {/* A pinned row sits out of rank order, so it says where it really
        ranks — on its own line, so the chip is never squeezed (Lesson 134). */}
    {pinnedRank != null && (
      <span
        className="basis-full text-sm text-gray-600 tabular-nums"
        title="Pinned to the top — its global rank"
      >
        Pinned · <span className="font-semibold">#{pinnedRank}</span>
      </span>
    )}
  </span>
)

const DistrictsPage: React.FC = () => {
  // URL-synced click-header sort (#851). Replaces the prior persisted
  // 4-option sortBy enum + dedicated toolbar buttons — sort now lives on
  // the table headers and round-trips through the URL so reload, back/
  // forward, and shared links carry the sort state.
  const SORT_FIELDS = [
    'aggregate',
    'clubs',
    'payments',
    'distinguished',
  ] as const
  type SortFieldT = (typeof SORT_FIELDS)[number]
  const { sort, toggleSort } = useUrlSort<SortFieldT>({
    fields: SORT_FIELDS,
    defaultField: 'aggregate',
    defaultDirection: 'desc',
  })
  const sortBy = sort.field
  // URL-synced search query (?q=, #978). The text input drives a LOCAL
  // searchQuery so filtering + the type-ahead stay instant (and the existing
  // synchronous search tests keep passing). A 300ms-debounced copy is pushed
  // OUT to ?q= only once it has SETTLED (`debounced === searchQuery`, Lesson
  // 130) — pushing the lagging debounced value during an external clear would
  // re-apply the query we just cleared. An inward render-phase sync pulls the
  // param (shared link / reload / back button) back into local state.
  const [qParam, setQParam] = useUrlState('q', '')
  const [searchQuery, setSearchQuery] = useState<string>(qParam)
  const [trackedQParam, setTrackedQParam] = useState<string>(qParam)
  if (qParam !== trackedQParam) {
    setTrackedQParam(qParam)
    setSearchQuery(qParam)
  }
  // #2689: the table is its own chunk; fetch it now so it lands with the data.
  useEffect(() => {
    preloadDistrictRankingsTable()
  }, [])
  const debouncedSearch = useDebounce(searchQuery, 300)
  useEffect(() => {
    if (debouncedSearch === searchQuery && debouncedSearch !== qParam) {
      setQParam(debouncedSearch)
    }
  }, [debouncedSearch, searchQuery, qParam, setQParam])

  // #2249 — the "/" shortcut goes to the hero omni-search (LandingSearch),
  // the page's primary job; the ?q= field above only filters the rows.
  const searchInputRef = useRef<HTMLInputElement>(null)
  const { myDistrictId, setMyDistrict, isMyDistrict } = useMyDistrict()

  // '/' keyboard shortcut focuses the hero search — but only when no
  // other input is currently focused (don't steal focus while typing).
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== '/') return
      const ae = document.activeElement
      if (
        ae instanceof HTMLInputElement ||
        ae instanceof HTMLTextAreaElement ||
        (ae instanceof HTMLElement && ae.isContentEditable)
      ) {
        return
      }
      e.preventDefault()
      searchInputRef.current?.focus()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  // URL-synced region filter (?regions=1,2,3, #978; was localStorage #416).
  // Empty = all regions, so a bare `/` stays bare and "All" / deselecting the
  // last chip drop the param (#2255). A link carrying the explicit full list
  // still reads as "All". #978 used to inflate the selection to that full
  // list on first data render, which `replaceState`d every cold visit to
  // `?regions=01,…,DNAR`. That extra commit was incidentally load-bearing for
  // CLS (Lesson 145: it folded a web-font-swap reflow of the rankings table
  // into the skeleton→table shift). The metric-matched font fallbacks of
  // #1373 removed that reflow, so #2255 retired the effect; its CLS is
  // re-measured on the PR preview and guarded by the e2e font-swap smoke and
  // the Lighthouse gate.
  const [selectedRegions, setSelectedRegions] = useUrlState<string[]>(
    'regions',
    EMPTY_LIST,
    LIST_OPTS
  )

  // URL-synced Recognition filter (?awards=extension,retention&tier=select,
  // #1362), following the same convention as ?regions= (#978) so a shared link
  // reproduces the exact filtered view. Two params, ONE writer: the two facets
  // change together, and two independent `useUrlState`s would resolve their
  // functional updates against the same pre-click params and lose one of them
  // (see the hook's own note).
  const [recognitionFilter, setRecognitionFilter] = useUrlRecognitionFilter()
  const clearRecognitionFilter = React.useCallback(
    () => setRecognitionFilter(EMPTY_RECOGNITION_FILTER),
    [setRecognitionFilter]
  )

  // URL-synced program year and date, with `?date=` validated against the
  // snapshots that exist (#2635) — one resolver shared with the other
  // aggregate pages instead of a hand-rolled derivation (#272).
  const {
    selectedProgramYear,
    setSelectedProgramYear,
    selectedDate,
    setSelectedDate,
    availableProgramYears,
    cachedDates,
    effectiveDate: effectiveRankingsDate,
    isLatestSnapshot,
    isDatesPending,
  } = useProgramYearControls()

  // Historical rank tracking state — URL-synced so a shared/reloaded link
  // restores the selection and its disclosure (#980, R3: the page owns it).
  const [selectedRegionsForHistory, setSelectedRegionsForHistory] =
    useUrlStringSet('historyRegions')
  // Mobile-friendly collapsible region filters
  const [isHistoryRegionExpanded, setIsHistoryRegionExpanded] =
    useUrlBoolean('historyExpanded')

  // Fetch rankings from CDN — date-aware (#301)
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['district-rankings', effectiveRankingsDate ?? 'latest'],
    queryFn: async () => {
      if (effectiveRankingsDate) {
        return fetchCdnRankingsForDate(effectiveRankingsDate)
      }
      return fetchCdnRankings()
    },
    staleTime: 15 * 60 * 1000, // 15 minutes
    // Wait for the dates index, so first load never draws "latest" rows and
    // then swaps them for the shell when the date resolves. Keep the last
    // rows only until the dates index answers: another date's rows would sit
    // next to this date's rollups and awards (DistrictsPage.dateGate.test.tsx).
    enabled: !isDatesPending,
    placeholderData: prev =>
      effectiveRankingsDate === undefined ? prev : undefined,
  })

  // Freshness pill: DataControlsBar derives the "as of" date + month-end
  // reconciliation state itself from the controls' raw facts (#1310).

  // Fetch competitive award standings for the same snapshot (#331).
  // isLoading reserves the AwardsRaceSection slot so its late arrival (this
  // query resolves separately from the rankings query above) doesn't shove
  // the toolbar + table down ~286px → CLS (#750).
  const { data: competitiveAwards, isLoading: isLoadingAwards } =
    useCompetitiveAwards(effectiveRankingsDate, { enabled: !isDatesPending })

  // District Club Growth Achievement holdings (#1537) for the rankings-table
  // badge. Program year + pinned date are the page's own (R3); each settled
  // checkpoint is judged inside the hook on the first rankings file after TI
  // closed its month (#3445), never on the rankings this page shows. Before
  // PY 2026-27 nothing is held.
  const clubGrowth = useClubGrowthRecipients(
    selectedProgramYear,
    effectiveRankingsDate
  )
  const clubGrowthHeld = React.useMemo(
    () =>
      clubGrowth.applicable
        ? clubGrowthHoldings(clubGrowth.checkpoints)
        : new Map<string, ClubGrowthHolding>(),
    [clubGrowth]
  )

  const rankings: DistrictRanking[] = React.useMemo(
    () => data?.rankings || [],
    [data?.rankings]
  )

  // Global KPI strip totals (#356) — must run unconditionally so it lives
  // at the top of the component, BEFORE the loading/error early returns
  // (rules of hooks).
  const kpiTotals = React.useMemo(() => {
    let paidClubs = 0
    let paidClubBase = 0
    let totalPayments = 0
    let paymentBase = 0
    let distinguishedClubs = 0
    for (const r of rankings) {
      paidClubs += r.paidClubs ?? 0
      paidClubBase += r.paidClubBase ?? 0
      totalPayments += r.totalPayments ?? 0
      paymentBase += r.paymentBase ?? 0
      distinguishedClubs += r.distinguishedClubs ?? 0
    }
    return {
      paidClubs,
      paidClubBase,
      totalPayments,
      paymentBase,
      distinguishedClubs,
      tracked: rankings.length,
    }
  }, [rankings])

  // The pipeline's confirmed / qualifying-today pair (#2553, #2580) from the
  // rollups file WorldPulse already loads (same key, one request). The page's
  // pinned date is passed in (R3). Until it is published, the headline is the
  // rankings sum and there is no extra.
  const { rollups, isLoading: rollupsLoading } = useRegionRollups(
    effectiveRankingsDate,
    { keepPrevious: true }
  )
  const worldCounts = worldDistinguishedCounts(rollups)
  const provisionalByDistrict = React.useMemo(
    () => districtProvisionalMap(rollups),
    [rollups]
  )
  const headlineDistinguished =
    worldCounts?.confirmed ?? kpiTotals.distinguishedClubs

  // #2249 — each KPI against the program-year base, from the same rows
  // (paidClubBase / paymentBase ride on every rankings row). Payments are
  // year-to-date against last year's full-year total, so the label says
  // YTD (re-review S2). The loading
  // shell holds the same line with an em dash so the strip's height is
  // data-independent.
  const kpiSub = (reserve: boolean) => {
    if (reserve || kpiTotals.tracked === 0) {
      return { paidClubs: '—', payments: '—', distinguished: '—' }
    }
    const pct =
      kpiTotals.paidClubs > 0
        ? Math.round((headlineDistinguished / kpiTotals.paidClubs) * 100)
        : null
    return {
      paidClubs: `${signedDelta(kpiTotals.paidClubs - kpiTotals.paidClubBase)} vs PY start`,
      payments: `${signedDelta(kpiTotals.totalPayments - kpiTotals.paymentBase)} YTD vs last year's total`,
      distinguished: pct === null ? '—' : `${pct}% of paid clubs`,
    }
  }

  // Get district IDs for selected regions
  const selectedDistricts = React.useMemo(() => {
    if (selectedRegionsForHistory.length === 0) return []
    return rankings
      .filter(r => selectedRegionsForHistory.includes(r.region))
      .map(r => r.districtId)
  }, [rankings, selectedRegionsForHistory])

  // Fetch historical rank data for selected districts
  const {
    data: rankHistoryData,
    isLoading: isLoadingRankHistory,
    isError: isErrorRankHistory,
    error: rankHistoryError,
    refetch: refetchRankHistory,
  } = useRankHistory({
    districtIds: selectedDistricts,
    startDate: selectedProgramYear.startDate,
    endDate: selectedProgramYear.endDate,
  })

  // #875 (epic #876, CC-3): collapsed-mobile sparkline for the multi-district
  // Historical Rank Progression chart. A single line can only preview one
  // series, so use the first selected district's aggregate-score history; the
  // headline names how many districts the expanded chart compares.
  const rankHistorySparkline = React.useMemo(
    () => (rankHistoryData?.[0]?.history ?? []).map(p => p.aggregateScore),
    [rankHistoryData]
  )

  // Get unique regions for filter
  const regions = React.useMemo(() => {
    const uniqueRegions = new Set(rankings.map(r => r.region))
    return Array.from(uniqueRegions).sort()
  }, [rankings])

  // #1846 — edge-aware fade for the phone region chip row (the Recognition
  // row tracks its own). Keyed on the region count so the row re-measures
  // when the regions land.
  const regionScrollerEdges = useScrollEdges<HTMLDivElement>(regions.length)

  // Filter by selected regions
  const filteredRankings = React.useMemo(() => {
    if (selectedRegions.length === 0) {
      return rankings
    }
    return rankings.filter(r => selectedRegions.includes(r.region))
  }, [rankings, selectedRegions])

  // Sort by selected column. Each comparator's BASE form is ascending —
  // dir flips to descending. For rank columns (clubsRank, paymentsRank,
  // distinguishedRank) low value = best, so asc = #1 first. For aggregate
  // (score) higher = better, so the user-visible default is desc.
  const sortedRankings = React.useMemo(() => {
    const sorted = [...filteredRankings]
    const dir = sort.direction === 'asc' ? 1 : -1
    switch (sortBy) {
      case 'clubs':
        return sorted.sort((a, b) => (a.clubsRank - b.clubsRank) * dir)
      case 'payments':
        return sorted.sort((a, b) => (a.paymentsRank - b.paymentsRank) * dir)
      case 'distinguished':
        return sorted.sort(
          (a, b) => (a.distinguishedRank - b.distinguishedRank) * dir
        )
      default:
        return sorted.sort(
          (a, b) => (a.aggregateScore - b.aggregateScore) * dir
        )
    }
  }, [filteredRankings, sortBy, sort.direction])

  // Use overallRank from CDN data — supports ties (#303)
  const rankedRankings = React.useMemo(
    () =>
      sortedRankings.map(d => ({
        ...d,
        displayRank: d.overallRank,
        distinguishedProvisional: provisionalByDistrict.get(d.districtId),
      })),
    [sortedRankings, provisionalByDistrict]
  )

  // Filter by Recognition (#1362) — a NEW step inserted AFTER ranking, beside
  // the search filter, not a replacement for one (R11). Placing it here is
  // what keeps `displayRank` the district's true GLOBAL rank: a table filtered
  // to the three Extension winners still reads #4, #17, #58, which is the
  // whole point of asking the question. Filtering before `rankedRankings`
  // would renumber them 1-2-3 and quietly answer a different question.
  const recognitionFilteredRankings = React.useMemo(() => {
    if (!isRecognitionFilterActive(recognitionFilter)) return rankedRankings
    return rankedRankings.filter(r =>
      districtMatchesRecognition(
        recognitionFilter,
        r.districtId,
        competitiveAwards
      )
    )
  }, [rankedRankings, recognitionFilter, competitiveAwards])

  // Filter by search query (district number or name) — rank is preserved
  const filteredRankingsBySearch = React.useMemo(() => {
    if (!searchQuery.trim()) return recognitionFilteredRankings
    const query = searchQuery.trim().toLowerCase()
    return recognitionFilteredRankings.filter(
      r =>
        r.districtId.toLowerCase().includes(query) ||
        r.districtName.toLowerCase().includes(query)
    )
  }, [recognitionFilteredRankings, searchQuery])

  // 'What changed since last visit' diff strip (#418). Compares the
  // current snapshot date + my-district rank to the previous-visit
  // snapshot stored in localStorage.
  const myDistrictCurrentRank = React.useMemo(() => {
    if (!myDistrictId) return null
    const row = rankedRankings.find(r => r.districtId === myDistrictId)
    return row?.displayRank ?? null
  }, [rankedRankings, myDistrictId])

  // #2249 — the starred district's row, for the card under the search.
  const myDistrictRow = React.useMemo(
    () =>
      myDistrictId
        ? rankedRankings.find(r => r.districtId === myDistrictId)
        : undefined,
    [rankedRankings, myDistrictId]
  )

  const { diff: lastVisitDiff, commit: commitLastVisit } = useLastVisit({
    currentAsOfDate: data?.asOfDate ?? null,
    currentMyRank: myDistrictCurrentRank,
    currentMyDistrictId: myDistrictId,
  })

  // Record this visit once the data lands. The baseline only moves when
  // the as-of date is later than the last one seen (#2254), so a same-day
  // reload keeps showing the movement since the previous data day.
  React.useEffect(() => {
    if (data?.asOfDate) commitLastVisit()
  }, [data?.asOfDate, commitLastVisit])

  // Sticky-pin 'my district' to the top of the rankings table (#417).
  // Reorder ONLY for visual placement; ranks stay correct.
  const displayRankings = React.useMemo(() => {
    if (!myDistrictId) return filteredRankingsBySearch
    const myRow = filteredRankingsBySearch.find(
      r => r.districtId === myDistrictId
    )
    if (!myRow) return filteredRankingsBySearch
    const rest = filteredRankingsBySearch.filter(
      r => r.districtId !== myDistrictId
    )
    return [myRow, ...rest]
  }, [filteredRankingsBySearch, myDistrictId])

  // Below 768 the rankings are a PriorityColumnsTable (#1834): district + 2
  // chosen metrics. It replaced the column-hiding scroll and the hard top-20
  // MOBILE_RANKINGS_CAP (#863) with the MobileRowList step pattern: 25 rows,
  // then "Show 25 more" / "Show all N". The reveal lives in ?rows= (a number
  // or `all`) so back and deep links keep it; a search shows every match.
  // A district named in ?district= (arriving from a district page) pins to
  // the top — after my district — and shows its true rank. Desktop always
  // renders every row.
  const visibleRankings = displayRankings
  const isMobile = useIsMobile(768)
  const [rowsParam, setRowsParam] = useUrlState('rows', String(PHONE_ROWS_STEP))
  const [pinDistrictId] = useUrlState('district', '')
  const isSearching = searchQuery.trim().length > 0
  const phoneAllRows = React.useMemo(() => {
    const pin = pinDistrictId
      ? visibleRankings.find(d => d.districtId === pinDistrictId)
      : undefined
    if (!pin || pin.districtId === myDistrictId) return visibleRankings
    const rest = visibleRankings.filter(d => d !== pin)
    const at = rest[0]?.districtId === myDistrictId ? 1 : 0
    return [...rest.slice(0, at), pin, ...rest.slice(at)]
  }, [visibleRankings, pinDistrictId, myDistrictId])
  const pinnedIds = new Set(
    [myDistrictId, pinDistrictId].filter(
      (id): id is string => !!id && phoneAllRows.some(d => d.districtId === id)
    )
  )
  const phoneStep =
    rowsParam === 'all'
      ? Infinity
      : Math.max(PHONE_ROWS_STEP, Number(rowsParam) || PHONE_ROWS_STEP)
  const phoneVisible = isSearching
    ? phoneAllRows.length
    : Math.min(phoneAllRows.length, pinnedIds.size + phoneStep)
  const phoneRows = phoneAllRows.slice(0, phoneVisible)
  const phoneHidden = phoneAllRows.length - phoneVisible
  const phoneReveal =
    isMobile && phoneHidden > 0 ? (
      <div className="priority-columns__reveal">
        <button
          type="button"
          className="mobile-row-list__more"
          onClick={() => {
            const next = phoneVisible - pinnedIds.size + PHONE_ROWS_STEP
            setRowsParam(
              next >= phoneAllRows.length - pinnedIds.size
                ? 'all'
                : String(next)
            )
          }}
        >
          Show {Math.min(PHONE_ROWS_STEP, phoneHidden)} more districts
          <span className="mobile-row-list__more-count">
            {' '}
            ({phoneHidden} hidden)
          </span>
        </button>
        <button
          type="button"
          className="mobile-row-list__more"
          onClick={() => setRowsParam('all')}
        >
          Show all {phoneAllRows.length} districts
        </button>
      </div>
    ) : null

  // Handle region selection for historical tracking
  const handleRegionSelection = (region: string) => {
    setSelectedRegionsForHistory(prev => {
      if (prev.includes(region)) {
        return prev.filter(r => r !== region)
      } else {
        return [...prev, region]
      }
    })
  }

  // The date control names the date on screen, and an ended year says
  // "year end". Worked out once here and passed down (R3).
  const resolvedYearEnded = isEndedProgramYear(
    selectedProgramYear,
    availableProgramYears
  )
  // #1846 — the phone context bar, mounted in the shell AND the loaded tree
  // so the data landing never inserts it (CLS). The sheet's how-to is worded
  // for touch; since #2249 it carries no district count (the sentence that
  // did is gone with the orientation paragraph).
  const landingContextBarProps = {
    resolvedYearEnded,
    selectedProgramYear,
    setSelectedProgramYear,
    availableProgramYears,
    cachedDates,
    selectedDate,
    setSelectedDate,
    effectiveDate: effectiveRankingsDate,
    asOfDate: data?.asOfDate,
    isLatestSnapshot,
    orientation:
      'Every Toastmasters district, ranked. Tap a district to drill into its clubs, divisions, and trends. Star (★) a district to keep it pinned at the top across visits.',
  }

  // #2249 — the hero's "find anything" field, first in the hero stack in
  // EVERY shell state. It needs no data (the index loads on focus), so the
  // real component is its own reserve and the data landing moves nothing.
  const heroSearch = (
    <div className="districts-toolbar__search--hero districts-hero-search">
      <LandingSearch inputRef={searchInputRef} />
    </div>
  )

  // #2249 — the ?q= row filter, now a labelled field in the toolbar (the
  // hero search navigates; this narrows the table). `reserve` renders the
  // same box disabled in the loading shell so the toolbar's height is exact.
  const rowFilter = (reserve: boolean) => (
    <div className="districts-toolbar__row districts-toolbar__row--filter">
      <span className="districts-toolbar__label" aria-hidden="true">
        Filter:
      </span>
      <div className="districts-toolbar__search">
        <div className="districts-toolbar__search-icon">
          <svg
            width="16"
            height="16"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M3 5h18M6 12h12M10 19h4"
            />
          </svg>
        </div>
        <input
          type="text"
          value={reserve ? '' : searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
          placeholder="Filter by number or name…"
          aria-label="Filter districts"
          disabled={reserve}
          className="districts-toolbar__search-input"
        />
        {!reserve && searchQuery && (
          <button
            type="button"
            aria-label="Clear filter"
            onClick={() => setSearchQuery('')}
            className="districts-toolbar__search-clear"
          >
            <svg
              className="w-5 h-5"
              fill="none"
              stroke="currentColor"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        )}
      </div>
    </div>
  )

  // #826 / #488 — Shared shell: the loading skeleton, both isError
  // branches, and the loaded page all sit inside .districts-page-root
  // > .districts-page > [header + KPI strip] > [state-specific body].
  // Holding the upper chrome (header text + KPI strip) constant across
  // all three states means only the lower content area transitions —
  // no upper geometry collapse like the 0.198 swap on PR #825.
  //
  // `reserveHeroSlots` (#1359) additionally holds the data-dependent hero
  // slots — Awards Race, region toolbar, hero search. Loading-only on
  // purpose: those slots pulse, and a permanently pulsing panel above an
  // error card reads as broken. The cost is that loading → error now
  // collapses the reserve, but that transition already swaps a 748px table
  // pulse for an error card of unrelated height, so it was never shift-free
  // and no user reaches a *loaded* page through it.
  const renderShell = (body: React.ReactNode, reserveHeroSlots = false) => (
    <div className="districts-page-root">
      <div className="districts-page">
        {/* Phone context bar (#1846): below 768 it replaces the header. */}
        <LandingContextBar {...landingContextBarProps} />
        <div className="districts-page-header">
          <div className="districts-page-header__intro">
            {/* #890 — `--py` scopes the mobile hide to the landing only; the
                shared .districts-page-header__eyebrow rule is left untouched so
                Region/Division/Area eyebrows (non-PY text) keep showing. */}
            <p className="districts-page-header__eyebrow districts-page-header__eyebrow--py">
              Program Year {selectedProgramYear.label.replace(/-/g, '–')}
            </p>
            <h1 className="districts-page-header__title">
              Find a district, club or region
              <ProgramYearTitleSuffix programYear={selectedProgramYear} />
            </h1>
            <p className="districts-page-header__lede districts-page-header__lede--keep">
              Rankings, trends and club health for every Toastmasters district,
              worldwide.
            </p>
          </div>
          {/* #922 — reserve the mobile-stacked header-actions slot
              (freshness pill + PY/date chips + Export/Share row) so the
              shell → loaded swap doesn't insert ~148px above the KPI strip
              at 390px (Lessons 107/125). Structural skeleton: the real
              __actions container + width-pinned 44px placeholders reproduce
              the loaded toolbar's wrap/gap geometry instead of hardcoding a
              height. Hidden ≥768px via CSS, where the toolbar lays out
              inline beside the intro (no vertical shift to reserve).
              Geometry verified live by e2e/landing-mobile-cls.smoke.ts. */}
          <div
            className="districts-page-header__actions districts-page-header__actions--skeleton"
            aria-hidden="true"
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="districts-actions-skeleton__chip"
                style={{ width: ACTIONS_SKELETON_WIDTHS.freshnessPill }}
              />
              <span
                className="districts-actions-skeleton__chip"
                style={{ width: ACTIONS_SKELETON_WIDTHS.pyChip }}
              />
              <span
                className="districts-actions-skeleton__chip"
                style={{
                  width: resolvedYearEnded
                    ? ACTIONS_SKELETON_WIDTHS.dateChipYearEnd
                    : ACTIONS_SKELETON_WIDTHS.dateChip,
                }}
              />
            </div>
            <span
              className="districts-actions-skeleton__btn"
              style={{ width: ACTIONS_SKELETON_WIDTHS.exportBtn }}
            />
            <span
              className="districts-actions-skeleton__btn"
              style={{ width: ACTIONS_SKELETON_WIDTHS.shareBtn }}
            />
          </div>
        </div>
        {/* #1359 — the shell's reserved slots now live in a real
            .districts-hero-stack, in the loaded tree's order, so the stack's
            own rules (the <768px `order: -1` search hoist, the 640–767px
            single-column step) apply to the reserve exactly as they apply to
            the thing reserved for. Previously the shell reserved only the
            KPI strip and the mobile search, leaving the Awards Race, the
            toolbar and the desktop search unreserved — a measured 452px jump
            at 1350px and 328px at 375px when the data landed. */}
        <div className="districts-hero-stack">
          {heroSearch}
          {/* #2249 — the my-district card is data-fed; reserve its box
              whenever a star is set (known synchronously from storage). */}
          {myDistrictId && <MyDistrictCardReserve />}
          <div className="districts-kpi-strip" aria-hidden="true">
            {[
              ['Paid Clubs · Global', 'kpi-paid-clubs'],
              ['Total Payments', 'kpi-total-payments'],
              ['Distinguished Clubs', 'kpi-distinguished-clubs'],
              ['Districts Tracked', 'kpi-districts-tracked'],
            ].map(([label, id], i) => (
              <div
                key={label}
                className={`districts-kpi-card${i > 0 ? ' districts-kpi-card--secondary' : ''}`}
              >
                <p className="districts-kpi-card__label">
                  {label}
                  {/* The loaded label's InfoTooltip trigger no longer floors
                    the line at 44px (#2644), so no reserve is needed. */}
                </p>
                <div
                  className="districts-kpi-card__value animate-pulse bg-gray-200 rounded-sm"
                  style={{ height: 30, width: '60%' }}
                />
                <p
                  className="districts-kpi-card__sub"
                  data-testid={`${id}-delta`}
                >
                  —
                </p>
              </div>
            ))}
          </div>
          {/* #2653 (D2) — phones: the one-line Red Vote pointer sits above the
              World pulse (static, so the real thing); the full block follows
              the table, as in the loaded tree. */}
          {reserveHeroSlots && isMobile && <RedVoteLine />}
          {/* #2249 — World pulse, reserved with the other data-fed slots. */}
          {reserveHeroSlots && (
            <WorldPulse
              rows={[]}
              date={effectiveRankingsDate}
              programYear={selectedProgramYear.label}
              reserve
            />
          )}
          {/* #2249 — the Red Vote block is static, so the real thing. */}
          {reserveHeroSlots && !isMobile && <RedVoteBlock />}
          {reserveHeroSlots && (
            <>
              {/* Region toolbar. One chip row, and since #1359 gap (c) that
                  is EXACT below 768px too: the loaded row is a single
                  horizontally-scrolling line whatever the region count, so
                  its height no longer depends on data the shell doesn't have.
                  (It was four wrapped lines at 375px — a 130px under-reserve
                  the shell could only have matched by guessing the count.)
                  At ≥768px the row still fits on one line, as before. */}
              <div className="districts-toolbar" aria-hidden="true">
                <div className="districts-toolbar__row">
                  <span className="districts-toolbar__label">Regions:</span>
                  <div className="districts-toolbar__scroller">
                    <span
                      className="districts-actions-skeleton__chip"
                      style={{ width: 52 }}
                    />
                    <span
                      className="districts-actions-skeleton__chip"
                      style={{ width: 44 }}
                    />
                  </div>
                </div>
                {/* Recognition row (#1362). Unlike the region row above it,
                    this one reserves EXACTLY: the chip set is the static
                    registry, not a district count that only becomes knowable
                    when the data lands. So the reserve is the REAL component
                    in `disabled` mode — same markup, same box, no tab stops —
                    and it cannot drift from the thing it reserves for. */}
                <RecognitionFilterBar
                  filter={EMPTY_RECOGNITION_FILTER}
                  onChange={noopRecognitionChange}
                  disabled
                />
                {rowFilter(true)}
              </div>
            </>
          )}
        </div>
        {/* #1361 — the Recognition legend sits between the hero stack and the
            rankings table in the loaded tree, so the shell must hold that slot
            or the legend appears on data-load and pushes the table down,
            handing back part of the CLS #1359 just recovered. It needs no
            data, so this is the REAL component, not a look-alike: the reserve
            cannot drift from the thing it reserves for. Gated with the other
            data-dependent slots because a legend for a table that failed to
            load explains nothing. */}
        {reserveHeroSlots && <RecognitionLegend />}
        {body}
        {reserveHeroSlots && isMobile && <RedVoteBlock />}
        {/* #2249 — the Awards Race sits below the table now (leaders-only,
            out of the first screen). Its own #750 skeleton — same component,
            so the reserve cannot drift from what it reserves for — is held
            here, after the loading body, in the loaded tree's order. Hidden
            <768px by .awards-race, where the mobile link takes over; the
            link is static, so it is the real thing. */}
        {reserveHeroSlots && (
          <>
            <AwardsRaceSection standings={null} isLoading />
            <Link to="/awards" className="awards-race-mobile-link">
              See Awards
              <span aria-hidden="true"> →</span>
            </Link>
          </>
        )}
      </div>
    </div>
  )

  // The rollups add "+N provisional" to the KPI and the rows, so the
  // rows wait for their answer (DistrictsPage.rollupsGate.test.tsx). A held
  // rankings query is not "loading", so the dates index is waited for here
  // (DistrictsPage.dateGate.test.tsx).
  if (isDatesPending || isLoading || (rollupsLoading && !isError)) {
    return renderShell(
      <div
        className="animate-pulse"
        role="status"
        aria-label="Loading district rankings"
      >
        <div className="h-20 bg-gray-100 rounded-sm mb-3" />
        <div className="h-12 bg-gray-100 rounded-sm mb-3" />
        <div className="space-y-3">
          {[...Array(8)].map((_, i) => (
            <div key={i} className="h-16 bg-gray-200 rounded-sm" />
          ))}
        </div>
      </div>,
      true
    )
  }

  if (isError) {
    // Check if this is a "no snapshots available" error
    // CDN: fetchCdnRankings throws Error('CDN rankings fetch failed: 404') when v1/rankings.json doesn't exist
    // Express (legacy): error.response.data.error.code === 'NO_SNAPSHOT_AVAILABLE'
    const errorMessage = (error as Error)?.message || ''
    const isCdn404 = errorMessage.includes('CDN rankings fetch failed: 404')
    const legacyResponse = (
      error as Error & {
        response?: {
          data?: {
            error?: {
              code?: string
            }
          }
        }
      }
    )?.response?.data?.error
    const isNoSnapshotError =
      isCdn404 || legacyResponse?.code === 'NO_SNAPSHOT_AVAILABLE'

    if (isNoSnapshotError) {
      // #826 — Render inside the shared shell so the header chrome +
      // KPI strip stay pinned (no upper-geometry collapse on the
      // skeleton → error swap).
      return renderShell(
        <div className="districts-page__state-card">
          <div
            className="bg-tm-happy-yellow/20 border border-tm-happy-yellow rounded-lg p-8 mx-auto"
            style={{ width: '100%', maxWidth: '42rem' }}
          >
            <div className="text-center">
              <div className="w-16 h-16 mx-auto mb-4 bg-tm-loyal-blue rounded-full flex items-center justify-center">
                <svg
                  className="w-8 h-8 text-white"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                  />
                </svg>
              </div>
              <h2 className="text-2xl font-bold text-tm-black mb-3">
                Welcome to Toast-Stats!
              </h2>
              <p className="text-tm-black mb-6 text-lg">
                No data snapshots are available yet. To get started, you'll need
                to fetch data from the Toastmasters dashboard.
              </p>

              <div className="bg-white rounded-lg p-6 mb-6 text-left">
                <h3 className="font-semibold text-tm-black mb-3">
                  What happens next:
                </h3>
                <ul className="space-y-2 text-tm-black">
                  <li className="flex items-start">
                    <span className="text-tm-loyal-blue mr-2">1.</span>
                    The data pipeline will automatically collect data from the
                    Toastmasters dashboard
                  </li>
                  <li className="flex items-start">
                    <span className="text-tm-loyal-blue mr-2">2.</span>
                    Once complete, district rankings and analytics will be
                    available
                  </li>
                </ul>
              </div>

              <div className="flex justify-center">
                <button
                  onClick={() => refetch()}
                  className="px-6 py-3 text-lg bg-tm-loyal-blue text-white rounded-lg hover:bg-tm-loyal-blue/90 transition-colors font-medium"
                >
                  Check Again
                </button>
              </div>

              <p className="text-sm text-tm-cool-gray mt-4">
                This is a one-time setup. Future visits will show your data
                immediately.
              </p>
            </div>
          </div>
        </div>
      )
    }

    // Handle other types of errors
    // #826 — Same shared shell as loading + loaded states.
    return renderShell(
      <div className="districts-page__state-card">
        <ErrorDisplay
          error={(error as Error) || 'Failed to load district rankings'}
          title="Error Loading Rankings"
          subject="the district rankings"
          onRetry={() => {
            refetch()
          }}
        />
      </div>
    )
  }

  // Phone priority columns (#1834): the metrics a visitor can pick 2 of.
  // Same values as the full table's cells; growth % rides under the value.
  // "+N provisional" stacks under the confirmed count at 14px (#2580).
  const valueWithGrowth = (
    value: number,
    rank: number,
    pct: number,
    qualifyingToday?: number
  ) => {
    const g = formatPercentage(pct)
    return (
      <>
        <span className="block font-medium">
          {qualifyingToday === undefined ? (
            formatNumber(value)
          ) : (
            <DistinguishedCount
              confirmed={value}
              provisional={qualifyingToday}
              stacked
            />
          )}
        </span>
        <span className="block">
          <span className="text-tm-loyal-blue">#{rank}</span>{' '}
          <span className={g.color}>{g.text}</span>
        </span>
      </>
    )
  }
  const phoneRankingMetrics: PriorityMetric<RankedDistrict, SortFieldT>[] = [
    {
      id: 'rank',
      label: 'Rank',
      title: 'Global rank',
      render: d => (
        <span
          data-medal={medalOf(d.displayRank)}
          className={rankBadgeClassName(d.displayRank)}
        >
          {d.displayRank}
        </span>
      ),
    },
    {
      id: 'clubs',
      label: 'Paid clubs',
      sortField: 'clubs',
      render: d =>
        valueWithGrowth(d.paidClubs, d.clubsRank, d.clubGrowthPercent),
    },
    {
      id: 'payments',
      label: 'Payments',
      title: 'Total payments',
      sortField: 'payments',
      render: d =>
        valueWithGrowth(
          d.totalPayments,
          d.paymentsRank,
          d.paymentGrowthPercent
        ),
    },
    {
      id: 'distinguished',
      label: 'Dist. clubs',
      title: 'Distinguished clubs',
      sortField: 'distinguished',
      render: d =>
        valueWithGrowth(
          d.distinguishedClubs,
          d.distinguishedRank,
          d.distinguishedPercent,
          provisionalByDistrict.get(d.districtId)
        ),
    },
    {
      id: 'score',
      label: 'Score',
      sortField: 'aggregate',
      render: d => (
        <span className="font-bold text-tm-loyal-blue">
          {formatNumber(Math.round(d.aggregateScore))}
        </span>
      ),
    },
  ]

  // #1362 on the phone view: a filter that matches nothing must say so.
  const rankingsEmptyState = (
    <div
      data-testid="rankings-empty-state"
      className="districts-rankings-table__empty"
    >
      No districts match the current filters.
      <span className="districts-rankings-table__empty-hint">
        Try removing a Recognition chip, widening the region selection, or
        clearing the search.
      </span>
      <button
        type="button"
        data-testid="rankings-empty-state-clear"
        className="districts-rankings-table__empty-clear"
        onClick={() => {
          clearRecognitionFilter()
          setSearchQuery('')
        }}
      >
        Clear filters
      </button>
    </div>
  )

  // "About these metrics" (#546): one visible "i" beside a quiet label. Sits in
  // the table toolbar beside the Columns menu at >=768, above the phone list
  // below that.
  const aboutMetrics = (
    <span
      data-testid="rankings-table-methodology-affordance"
      className="text-sm text-gray-500 inline-flex items-center"
    >
      About these metrics
      <InfoTooltip
        label="the rankings table metrics"
        text="Paid Clubs = clubs that have met renewal obligations for the program year. Total Payments = year-to-date membership payment count. Distinguished = clubs achieving Distinguished status or higher. Score = points from three rankings: paid club growth %, payment growth % and Distinguished %. Higher is better on all four."
      />
    </span>
  )

  // The rankings table as rendered at >=768 and, with every column, inside the
  // phone's full-table sheet (#1834). #2689: the shared DataTable; which
  // columns show is a choice (one Columns menu), never CSS.
  const rankingsTable = (variant: 'page' | 'sheet') => (
    <LazyDistrictRankingsTable
      variant={variant}
      rows={visibleRankings}
      sort={sort}
      onSort={toggleSort as (field: string) => void}
      asOfDate={data?.asOfDate}
      toolbarLead={variant === 'page' ? aboutMetrics : undefined}
      emptyState={rankingsEmptyState}
      isMyDistrict={isMyDistrict}
      setMyDistrict={setMyDistrict}
      competitiveAwards={competitiveAwards}
      clubGrowthHeld={clubGrowthHeld}
    />
  )

  // Shared by the desktop Export button and the phone sheet (#1846).
  const exportRankingsCsv = () => {
    const header = [
      'Rank',
      'District',
      'Region',
      'Paid Clubs',
      'Total Payments',
      'Distinguished Clubs',
      // Confirmed above; clubs qualifying today but not yet confirmed here,
      // blank when the pipeline has not published it (#2580).
      'Distinguished Qualifying Today (Not Yet Confirmed)',
      'Aggregate Score',
    ]
    const rows: (string | number)[][] = sortedRankings.map((r, i) => [
      i + 1,
      `D${r.districtId}`,
      r.region,
      r.paidClubs,
      r.totalPayments,
      r.distinguishedClubs,
      provisionalByDistrict.get(r.districtId) ?? '',
      r.aggregateScore,
    ])
    const csv = arrayToCSV([header, ...rows])
    const dateLabel = (effectiveRankingsDate ?? 'latest').replace(
      /[^0-9a-z-]/gi,
      ''
    )
    downloadCSV(csv, `district-rankings-${dateLabel}.csv`)
  }

  return (
    <div className="districts-page-root">
      <div className="districts-page">
        {/* Phone context bar (#1846): below 768 it replaces the header
            below; the orientation copy and actions live in its sheet. */}
        <LandingContextBar
          {...landingContextBarProps}
          onExportCsv={exportRankingsCsv}
        />
        {/* Redesigned page header (#356) */}
        <div className="districts-page-header">
          <div className="districts-page-header__intro">
            {/* #890 — `--py` scopes the mobile hide to the landing only; the
                shared .districts-page-header__eyebrow rule is left untouched so
                Region/Division/Area eyebrows (non-PY text) keep showing. */}
            <p className="districts-page-header__eyebrow districts-page-header__eyebrow--py">
              Program Year {selectedProgramYear.label.replace(/-/g, '–')}
            </p>
            <h1 className="districts-page-header__title">
              Find a district, club or region
              <ProgramYearTitleSuffix programYear={selectedProgramYear} />
            </h1>
            <p className="districts-page-header__lede districts-page-header__lede--keep">
              Rankings, trends and club health for every Toastmasters district,
              worldwide.
            </p>
            {/* What changed since last visit (#418) — only renders when the
                user has visited before AND the snapshot date has changed.
                Quiet, no dismiss control needed (it clears when a visit
                on the same as-of date has nothing earlier to compare). */}
            {lastVisitDiff.isNewSnapshot && (
              <p
                className="districts-page-header__diff-strip"
                data-testid="last-visit-diff-strip"
              >
                <span aria-hidden="true">📍</span>
                <span>
                  New snapshot since your last visit
                  {lastVisitDiff.previousDate && (
                    <>
                      {' '}
                      (<time>{lastVisitDiff.previousDate}</time>).
                    </>
                  )}
                  {lastVisitDiff.myRankDelta !== null &&
                    lastVisitDiff.myRankDelta !== 0 && (
                      <>
                        {' '}
                        Your district moved{' '}
                        <strong>
                          {lastVisitDiff.myRankDelta > 0
                            ? `up ${lastVisitDiff.myRankDelta}`
                            : `down ${Math.abs(lastVisitDiff.myRankDelta)}`}
                        </strong>{' '}
                        {Math.abs(lastVisitDiff.myRankDelta) === 1
                          ? 'place'
                          : 'places'}
                        .
                      </>
                    )}
                </span>
              </p>
            )}
          </div>
          <div className="districts-page-header__actions">
            <DataControlsBar
              latestSnapshotDate={effectiveRankingsDate}
              asOfDate={data?.asOfDate}
              isLatest={isLatestSnapshot}
              availableProgramYears={availableProgramYears}
              selectedProgramYear={selectedProgramYear}
              onProgramYearChange={setSelectedProgramYear}
              availableDates={cachedDates}
              selectedDate={selectedDate}
              onDateChange={setSelectedDate}
              namesResolvedDate
              resolvedDate={effectiveRankingsDate}
              resolvedYearEnded={resolvedYearEnded}
              sizerFollowsYearEnd
              // #922 — reserve the pill slot until the dates/index query
              // settles, so the cold-load rankings-first paint doesn't
              // rewrap the toolbar when the pill lands (mobile CLS).
              freshnessPending={isDatesPending}
            />
            <button
              type="button"
              className="districts-action-btn"
              onClick={exportRankingsCsv}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <path d="M3 10v3h10v-3M8 2v9M5 8l3 3 3-3" />
              </svg>
              Export CSV
            </button>
            <button
              type="button"
              className="districts-action-btn districts-action-btn--primary"
              onClick={() => {
                if (typeof navigator !== 'undefined' && navigator.clipboard) {
                  void navigator.clipboard.writeText(window.location.href)
                }
              }}
            >
              <svg
                width="13"
                height="13"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                aria-hidden="true"
              >
                <path d="M8 11.5V3.5M5 6l3-3 3 3M3 13h10" />
              </svg>
              Share
            </button>
          </div>
        </div>

        {/* #861 — Mobile hero zone: wraps KPI strip → hero search in a flex
            stack so the "Find your district" search can hoist above the fold
            (order:-1) below 768px. At ≥768px the natural source order is kept,
            so desktop is visually unchanged. */}
        <div className="districts-hero-stack">
          {heroSearch}
          {/* #2249 — the starred district, one tap away; rendered whenever a
              star is set (even off this year's rankings) so the shell's
              reserve never collapses (review S10). */}
          {myDistrictId && (
            <MyDistrictCard
              districtId={myDistrictId}
              districtName={myDistrictRow?.districtName ?? ''}
              rank={myDistrictRow?.displayRank ?? null}
              total={kpiTotals.tracked}
              rankDelta={lastVisitDiff.myRankDelta}
              previousDate={lastVisitDiff.previousDate}
              asOfDate={data?.asOfDate ?? null}
            />
          )}
          {/* Global KPI strip (#356, tooltips per #413) */}
          <div className="districts-kpi-strip">
            <div className="districts-kpi-card">
              <p className="districts-kpi-card__label">
                Paid Clubs · Global
                <InfoTooltip
                  label="paid clubs"
                  text="Sum of paid clubs across every tracked district worldwide. A 'paid club' has met its renewal obligations for the program year."
                />
              </p>
              <div
                className="districts-kpi-card__value"
                data-testid="kpi-paid-clubs"
              >
                {kpiTotals.paidClubs.toLocaleString()}
              </div>
              <p
                className="districts-kpi-card__sub"
                data-testid="kpi-paid-clubs-delta"
              >
                {kpiSub(false).paidClubs}
              </p>
            </div>
            <div className="districts-kpi-card districts-kpi-card--secondary">
              <p className="districts-kpi-card__label">
                Total Payments
                <InfoTooltip
                  label="total payments"
                  text="Year-to-date membership payment count summed across every tracked district. Members typically pay twice/year so this approximately doubles total membership over a full program year."
                />
              </p>
              <div
                className="districts-kpi-card__value"
                data-testid="kpi-total-payments"
              >
                {kpiTotals.totalPayments.toLocaleString()}
              </div>
              <p
                className="districts-kpi-card__sub"
                data-testid="kpi-total-payments-delta"
              >
                {kpiSub(false).payments}
              </p>
            </div>
            <div className="districts-kpi-card districts-kpi-card--secondary">
              <p className="districts-kpi-card__label">
                Distinguished Clubs
                <InfoTooltip
                  label="Distinguished clubs"
                  text="Clubs at Distinguished tier or higher (Distinguished / Select / President's / Smedley). See How it works for tier definitions."
                />
              </p>
              <div
                className="districts-kpi-card__value"
                data-testid="kpi-distinguished-clubs"
              >
                <DistinguishedCount
                  confirmed={headlineDistinguished}
                  provisional={worldCounts?.provisional}
                />
              </div>
              <p
                className="districts-kpi-card__sub"
                data-testid="kpi-distinguished-clubs-delta"
              >
                {kpiSub(false).distinguished}
                {worldCounts && (
                  <>
                    {' '}
                    <a href="#distinguished-basis-note" className="underline">
                      What do these mean?
                    </a>
                  </>
                )}
              </p>
            </div>
            <div className="districts-kpi-card districts-kpi-card--secondary">
              <p className="districts-kpi-card__label">
                Districts Tracked
                <InfoTooltip
                  label="districts tracked"
                  text="Number of districts with usable data in the most recent rankings file."
                />
              </p>
              <div
                className="districts-kpi-card__value"
                data-testid="kpi-districts-tracked"
              >
                {kpiTotals.tracked.toLocaleString()}
              </div>
              <p
                className="districts-kpi-card__sub"
                data-testid="kpi-districts-tracked-delta"
              >
                {data?.asOfDate ? `as of ${data.asOfDate}` : '—'}
              </p>
            </div>
          </div>
          {/* #2653 (D2) — phones: a one-line Red Vote pointer with the CTA near
              the top, above the World pulse; the full block is below the
              rankings. */}
          {isMobile && <RedVoteLine />}
          {/* #2249 — World pulse: attention figures, the membership line and
              the regions, for international leaders and observers. */}
          <WorldPulse
            rows={rankings}
            date={effectiveRankingsDate}
            programYear={selectedProgramYear.label}
          />
          {/* #2249 — Red Vote: prominent but secondary, in its own brand.
              Desktop is unchanged. */}
          {!isMobile && <RedVoteBlock />}

          {/* Region Filter Toolbar — compact (#83). The dedicated "Sort by:"
            button row was retired in #851: sort now lives on the table
            column headers (click to toggle, URL-synced). */}
          <div className="districts-toolbar">
            {/* Region Filter — OR multi-select pill bar (#1374, was
              solo-select #434). A plain click TOGGLES a region, so two
              regions need no modifier and the row behaves exactly like the
              Recognition chips directly beneath it. The "All" pill explicitly
              selects every region and is the active state when no filtering
              is happening. */}
            {(() => {
              // Compare sets, not lengths: a junk id in the link can make up
              // the count while a real chip stays off
              // (DistrictsPage.regionFilter.test.tsx).
              const isAllActive =
                regions.length > 0 &&
                (selectedRegions.length === 0 ||
                  regions.every(r => selectedRegions.includes(r)))
              const handleRegionClick = (region: string) => {
                // From the "All" state nothing is individually pressed (the
                // chips all render aria-pressed=false), so the first click
                // STARTS a selection rather than subtracting one region from
                // the full set — otherwise the control would contradict what
                // it is showing.
                if (isAllActive) {
                  setSelectedRegions([region])
                  return
                }
                const next = selectedRegions.includes(region)
                  ? selectedRegions.filter(r => r !== region)
                  : // Rebuild from `regions` so the selection — and therefore
                    // ?regions= — stays in canonical order no matter which
                    // chip was clicked first (same move as the Recognition
                    // bar's award list).
                    regions.filter(
                      r => selectedRegions.includes(r) || r === region
                    )
                // Deselecting the last region means "no filtering", not an
                // empty table: the empty selection, which is what the "All"
                // pill writes and drops `?regions=` from the URL (#2255).
                setSelectedRegions(next)
              }
              // D11: DNAR is a chip, not a region, so it never counts towards
              // N or M (DistrictsPage.regionFilter.test.tsx, #3306).
              const numbered = regions.filter(r => /^\d+$/.test(r))
              const pickedNumbered = numbered.filter(r =>
                selectedRegions.includes(r)
              )
              const pickedUnassigned =
                countUnassignedDistricts(filteredRankings)
              // "3 of 3 regions" alone sounds like everything is shown, so
              // say when the unassigned districts are filtered out
              // (DistrictsPage.regionFilter.test.tsx, #3365).
              const unassignedHidden =
                regions.length > numbered.length && pickedUnassigned === 0
                  ? '. Districts with no region are hidden.'
                  : ''
              const stateLabel = isAllActive
                ? 'Showing all regions'
                : pickedNumbered.length === 0 && pickedUnassigned > 0
                  ? 'Showing only districts not assigned a region'
                  : pickedNumbered.length === 1 && pickedUnassigned === 0
                    ? `Showing region ${pickedNumbered[0]} only`
                    : `Showing ${pickedNumbered.length} of ${formatRegionCount(numbered.length, pickedUnassigned)}${unassignedHidden}`
              return (
                <div className="districts-toolbar__row">
                  <span className="districts-toolbar__label">Regions:</span>
                  {/* #1359 gap (c) — one scrolling line below 768px instead of
                    wrapping to as many lines as there are regions. That wrap
                    is also why this row could never be reserved exactly: the
                    shell cannot know the region count before the data lands,
                    but it can know that one line is one chip tall. */}
                  <div
                    className="districts-toolbar__scroller"
                    {...regionScrollerEdges}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedRegions(EMPTY_LIST)}
                      className={`districts-toolbar__region-chip${isAllActive ? ' districts-toolbar__region-chip--active' : ''}`}
                      aria-pressed={isAllActive}
                    >
                      All
                    </button>
                    {regions.map(region => {
                      const isActive = selectedRegions.includes(region)
                      return (
                        <button
                          key={region}
                          type="button"
                          onClick={() => handleRegionClick(region)}
                          className={`districts-toolbar__region-chip${isActive && !isAllActive ? ' districts-toolbar__region-chip--active' : ''}`}
                          aria-pressed={isActive && !isAllActive}
                          aria-label={`Region ${region}`}
                          title={
                            isAllActive
                              ? `Filter to region ${region}`
                              : isActive
                                ? `Remove region ${region} from the filter`
                                : `Add region ${region} to the filter`
                          }
                        >
                          {region}
                        </button>
                      )
                    })}
                    <span
                      className="districts-toolbar__region-state"
                      aria-live="polite"
                      style={{
                        fontSize: 12,
                        color: 'var(--ink-3)',
                        marginLeft: 4,
                      }}
                    >
                      {stateLabel}
                    </span>
                  </div>
                </div>
              )
            })()}

            {/* Recognition filter (#1362) — directly under the Regions row,
              same pill-bar pattern. Makes the #1361 badges actionable: OR
              within a group, AND across groups, tier as a `>=` threshold. */}
            <RecognitionFilterBar
              filter={recognitionFilter}
              onChange={setRecognitionFilter}
            />
            {/* Row filter (#91, ?q= #978) — narrows the table; the hero
                search above is what navigates (#2249). */}
            {rowFilter(false)}
          </div>
          {/* /.districts-hero-stack (#861) */}
        </div>

        {/* Recognition legend (#1361) — the key for the badges in the
            District cell. Inline at ≥640px, collapsed behind a disclosure
            below that so it doesn't eat the mobile fold. Static content, so
            the loading shell reserves this slot with the SAME component
            rather than a placeholder that could drift (#1359). */}
        <RecognitionLegend />

        {/* Rankings Table */}
        <div className="districts-rankings-table-wrap districts-rankings-table-wrap--dt">
          {/* #2249 — the table keeps the name the page used to carry as H1. */}
          <h2 className="districts-rankings-title">District Rankings</h2>
          {/* Methodology affordance: one visible "i" beside a quiet "About
              these metrics" label (#546). On phones it stays out of the
              clip element below, because the tooltip opens upward without a
              portal; at 768px and up it lives in the table toolbar. */}
          {isMobile && (
            <div className="flex items-center justify-end mb-2 px-2">
              {aboutMetrics}
            </div>
          )}
          {/* A LEADERBOARD keeps the table (its value is comparing districts
              across rows; a card collapse would destroy that). Which columns
              show is a choice, not CSS (#2689): the width picks the default
              set, one Columns menu changes it, and the header sticks to the
              page. Below 768 the PriorityColumnsTable phone view takes over
              (#1834) and its full-table sheet shows every column. */}
          <div className="districts-rankings-clip">
            <PriorityColumnsTable<RankedDistrict, SortFieldT>
              label="District rankings"
              rows={phoneRows}
              rowKey={d => d.districtId}
              rowTestId={d => `district-row-${d.districtId}`}
              identityHeader="District"
              renderIdentity={d => (
                <PhoneDistrictIdentity
                  district={d}
                  isMine={isMyDistrict(d.districtId)}
                  onToggleMine={() =>
                    setMyDistrict(
                      isMyDistrict(d.districtId) ? null : d.districtId
                    )
                  }
                  pinnedRank={
                    pinnedIds.has(d.districtId) ? d.displayRank : undefined
                  }
                />
              )}
              footer={phoneReveal}
              metrics={phoneRankingMetrics}
              defaultMetricIds={['rank', 'score']}
              sort={sort}
              onSort={toggleSort}
              empty={rankingsEmptyState}
              fullTableTitle="District rankings — all columns"
              sheetTable={rankingsTable('sheet')}
              sheetRegionClassName="districts-rankings-table__sheet"
              fullTable={rankingsTable('page')}
            />
          </div>
          {worldCounts && <DistinguishedBasisNote className="text-sm mt-2" />}
        </div>

        {/* #2653 (D2) — phones: the full Red Vote block, after the rankings. */}
        {isMobile && <RedVoteBlock />}

        {/* Awards Race — competitive district awards (#331), below the
            table since #2249 (leaders-only, so out of the first screen).
            #862 — at <768px the heavy 3-card section is deferred behind a
            compact "See Awards →" link to its canonical home (/awards); the
            full section returns at ≥768px. Both stay mounted — the toggle is
            pure CSS `display` (see .awards-race / .awards-race-mobile-link),
            so the desktop render path and the #750 reserved-skeleton CLS
            contract are untouched, and the mobile section never expands to
            shift the page. */}
        <AwardsRaceSection
          standings={competitiveAwards ?? null}
          isLoading={isLoadingAwards}
        />
        <Link to="/awards" className="awards-race-mobile-link">
          See Awards
          <span aria-hidden="true"> →</span>
        </Link>

        {/* Historical Rank Progression — collapsed by default (#83) */}
        <details className="bg-white rounded-lg shadow-md mt-4">
          <summary className="cursor-pointer select-none text-lg font-bold text-gray-900 p-4 hover:text-tm-loyal-blue transition-colors">
            Historical Rank Progression
          </summary>
          <div className="px-4 pb-4">
            <p className="text-gray-600 text-sm mb-3">
              Select regions to compare rank progression over time
            </p>

            {/* Region Multi-Select for Historical Tracking */}
            <div className="mb-4">
              <div className="flex items-center justify-between mb-3">
                <button
                  onClick={() =>
                    setIsHistoryRegionExpanded(!isHistoryRegionExpanded)
                  }
                  className="text-sm font-medium text-gray-700 flex items-center gap-2 md:cursor-default"
                  aria-expanded={isHistoryRegionExpanded}
                >
                  Select Regions ({selectedRegionsForHistory.length} regions,{' '}
                  {selectedDistricts.length} districts)
                  <svg
                    className={`w-4 h-4 transition-transform md:hidden ${isHistoryRegionExpanded ? 'rotate-180' : ''}`}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M19 9l-7 7-7-7"
                    />
                  </svg>
                </button>
                {selectedRegionsForHistory.length > 0 && (
                  <button
                    onClick={() => setSelectedRegionsForHistory([])}
                    className="text-sm text-tm-loyal-blue hover:text-tm-loyal-blue-80 font-medium font-tm-body"
                  >
                    Clear Selection
                  </button>
                )}
              </div>
              <div
                className={`${isHistoryRegionExpanded ? 'block' : 'hidden'} md:block`}
              >
                <div className="flex flex-wrap gap-2">
                  {regions.map(region => {
                    const isSelected =
                      selectedRegionsForHistory.includes(region)
                    const districtCount = rankings.filter(
                      r => r.region === region
                    ).length
                    return (
                      <button
                        key={region}
                        onClick={() => handleRegionSelection(region)}
                        className={`px-4 py-2 rounded-lg text-sm font-medium transition-colors font-tm-body ${
                          isSelected
                            ? 'bg-tm-loyal-blue text-white hover:bg-tm-loyal-blue-80'
                            : 'bg-gray-200 text-gray-700 hover:bg-gray-300'
                        }`}
                      >
                        {region.trim()} ({districtCount})
                      </button>
                    )
                  })}
                </div>
              </div>
              {selectedRegionsForHistory.length > 0 && (
                <p className="text-sm text-gray-600 mt-2">
                  Showing {selectedDistricts.length} districts from{' '}
                  {selectedRegionsForHistory.length} selected region
                  {selectedRegionsForHistory.length !== 1 ? 's' : ''}
                </p>
              )}
            </div>

            {/* Historical Rank Chart */}
            <ChartSparklineExpand
              title="Historical Rank Progression"
              sparklineData={rankHistorySparkline}
              headline={
                (rankHistoryData?.length ?? 0) > 0
                  ? `${rankHistoryData!.length} district${
                      rankHistoryData!.length === 1 ? '' : 's'
                    }`
                  : 'Rank trend'
              }
            >
              <HistoricalRankChart
                data={rankHistoryData || []}
                isLoading={isLoadingRankHistory}
                isError={isErrorRankHistory}
                error={rankHistoryError}
                onRetry={() => void refetchRankHistory()}
                selectedProgramYear={selectedProgramYear}
              />
            </ChartSparklineExpand>
          </div>
        </details>

        {/* Forward-pointer to the dedicated methodology page (#356). The
            in-page Borda explainer that duplicated /methodology was
            removed in #2249. */}
        <div className="districts-methodology-callout">
          Scoring (Borda count), definitions, refresh cadence, and known caveats
          live on the{' '}
          <a
            href="/methodology"
            className="districts-methodology-callout__link"
          >
            Methodology
          </a>{' '}
          page.
        </div>
      </div>
    </div>
  )
}

export default DistrictsPage
