import { districtDisplayName } from '@taverns-red/shared-contracts'
import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import {
  useTable,
  type SortingState,
  type ColumnPinningState,
  type ColumnVisibilityState,
} from '@tanstack/react-table'
import type { SnapshotDiff } from '@taverns-red/shared-contracts'
import { ClubTrend } from '../hooks/useDistrictAnalytics'
import { calculateClubProjection } from '../utils/dcpProjections'
import { isCloseToDistinguished } from '../utils/closeToDistinguished'
import { ExportButton } from './ExportButton'
import { exportClubPerformance, exportSnapshotDiff } from '../utils/csvExport'
import { useColumnFilters } from '../hooks/useColumnFilters'
import { FiltersPanel } from './filters/FiltersPanel'
import { FilterSheet, type FilterSheetFacet } from './filters/FilterSheet'
import { PRESET_CLOSE_TO_DISTINGUISHED } from '../utils/clubFilterUrl'
import {
  compareSinceLastYear,
  lookupSinceLastYear,
  matchesSinceLastYear,
  summarizeSinceLastYear,
  SINCE_LAST_YEAR_MODE_LABELS,
  type PriorYearClubGoals,
  type SinceLastYearMode,
} from '../utils/sinceLastYear'
import { SinceLastYearLine, SinceLastYearSelect } from './clubsSinceLastYear'
import {
  buildSinceLastYearColumn,
  sinceLastYearMeta,
  sinceLastYearPhoneMeta,
} from './clubsSinceLastYearColumn'
import { ActiveFiltersBar } from './ActiveFiltersBar'
import { ColumnsMenu } from './ColumnsMenu'
import { formatDisplayDate } from '../utils/dateFormatting'
import { describeActiveFilters } from '../utils/clubFilterDescribe'
import { isProvisionallyDistinguished } from '../utils/provisionalDistinguished'
import {
  SortField,
  SortDirection,
  COLUMN_CONFIGS,
  STICKY_COLUMN_FIELD,
  type ProcessedClubTrend,
} from './filters/types'
import { useBreakpointTier } from '../hooks/useBreakpointTier'
import { useColumnVisibility } from '../hooks/useColumnVisibility'
import {
  clubsColumns,
  clubColumnStickyClass,
  clubColumnTdClass,
} from './clubsColumns'
import {
  CHANGES_COLUMN_IDS,
  COLUMN_SIZING,
  columnMeta,
} from './clubsColumnMeta'
import { DataTable } from './dataTable/DataTable'
import { DataTableSkeleton } from './dataTable/DataTableSkeleton'
import { RowListSkeleton } from './dataTable/RowListSkeleton'
import {
  clubsTableFeatures,
  type ClubsTableFeatures,
} from './clubsTableFeatures'
import { buildClubsDeltaColumns } from './clubsDeltaColumns'
import {
  MobileRowList,
  type MobileRow,
  type MobileRowGroup,
} from './MobileRowList'
import { HealthLegend } from './dataTable/cells/HealthLegend'
import { HealthStatusCell } from './dataTable/cells/HealthStatusCell'
import { StatusMarker } from './dataTable/cells/StatusMarker'
import { ClubTrendSparkline, formatSignedNet } from './ClubTrendSparkline'
import { getClubHealthStatusLabel } from '../utils/clubHealthStatus'
import { useIsMobile } from '../hooks/useIsMobile'
import { useMediaQuery } from '../hooks/useMediaQuery'
import { SHORT_LANDSCAPE_QUERY } from '../utils/contextBar'
import { ClubSearchBox } from './ClubSearchBox'
import { couldntLoad } from '../utils/loadFailureText'

// The column model — order, headers, per-cell render and the sort fns — lives in
// `clubsColumns.tsx` (the TanStack migration, #835); which columns show at which
// width lives in `clubsColumnMeta.ts` and `useColumnVisibility` (#2676).
// ClubsTable keeps only the row-level concerns below.

// What a phone row shows (toMobileRow). A sort or filter on anything else gets
// a "(hidden)" chip (ClubsTable.hiddenSortChip.test.tsx).
const PHONE_ROW_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'status',
  'membership',
  'netChange',
  'dcpGoals',
])

/**
 * Props for the ClubsTable component
 */
const CHANGES_FAILED_NOTE = `${couldntLoad('the changes')} Nothing was exported. Try again in a moment.`
const CHANGES_EMPTY_NOTE =
  'There are no changes to export between these two dates.'
type ChangesExportResult =
  | { status: 'loaded'; diff: SnapshotDiff }
  | { status: 'failed' }
  | { status: 'cancelled' }

interface ClubsTableProps {
  /** Array of club trends to display in the table */
  clubs: ClubTrend[]
  /** District ID for export functionality */
  districtId: string
  /** Whether the data is currently loading */
  isLoading?: boolean
  /** Router location state to attach to every club link (CC-7, #872). The
   *  clubs page passes `{ fromClubsSearch }` so the club page's breadcrumb can
   *  round-trip back to the exact filtered list (#577). */
  clubLinkState?: unknown
  /** Initial sort field from URL params (#230) */
  initialSortField?: SortField | undefined
  /** Initial sort direction from URL params (#230) */
  initialSortDirection?: SortDirection | undefined
  /** Callback when sort changes — for URL param sync (#230) */
  onSortChange?:
    ((field: SortField, direction: SortDirection) => void) | undefined
  /** Initial filter state from URL params (#272) */
  initialFilterState?: import('./filters/types').FilterState | undefined
  /** Callback when filters change — for URL param sync (#272) */
  onFilterChange?:
    ((state: import('./filters/types').FilterState) => void) | undefined
  /** Initial "Close to Distinguished" preset state from URL params (#979) */
  initialPresetActive?: boolean | undefined
  /** Callback when the preset toggles — for URL param sync (#979). */
  onPresetChange?: ((active: boolean) => void) | undefined
  /** Reference date for anniversary computation. Defaults to `new Date()`.
   *  Tests inject a fixed date to keep year counts deterministic (#448). */
  referenceDate?: Date
  /**
   * Snapshot-to-snapshot diff for the opt-in "Changes" column group (#795).
   * When provided, ClubsTable surfaces the five delta columns under the Changes
   * group (hidden by default, opt-in via the Columns menu) AND offers a sibling
   * CSV export of the diff. Absent ⇒ no Changes group, no diff export — the
   * table is byte-identical to its pre-#795 self.
   */
  snapshotDiff?: SnapshotDiff | undefined
  /**
   * The diff is fetched on demand (#2740), so the Changes group and the diff
   * export are offered from `available` (a previous recorded date exists), not
   * from the diff having loaded. `onRequest` asks the owner to start the read:
   * called when the Columns menu opens, a Changes column is shown (saved,
   * sorted or filtered by), or "Export Changes" is clicked. Omitted ⇒ the diff
   * is the owner's to supply eagerly, as before.
   */
  deferredChanges?: {
    available: boolean
    isLoading: boolean
    isError?: boolean
    onRequest: () => void
    /** Read again after a failure (the Columns menu opens, Export clicked). */
    onRetry?: () => void
  }
  /**
   * Program year being shown ("YYYY-YYYY"), from the page that owns the
   * selection. The club recognition ladder varies by program year; this
   * component only threads the value to `ClubEligibilityUtils`, which holds
   * the ladder itself (#1406). Never re-derive it here (R3).
   * Omitted → the ladder's default.
   */
  programYear?: string | undefined
  /**
   * Division groups open in the phone row list (#1833). Owned by the page so
   * the open set lives in the URL and survives the club page round-trip (R3).
   * Omitted → local state, every group collapsed.
   */
  openGroups?: readonly string[] | undefined
  /** Called with the next open-group set when a division header is tapped. */
  onOpenGroupsChange?: ((next: string[]) => void) | undefined
  /**
   * The context bar's toolbar slot (#1912). In short landscape the table
   * portals its search + Filter & sort into it, renders the phone rows, and
   * moves the total + exports below them, so the first row clears 200px.
   * Omitted (or outside short landscape) → the usual layout.
   */
  compactToolbarTarget?: HTMLElement | null | undefined
  /**
   * "Climbed / slipped since last year" preset (#2432). The page owns the
   * mode (`?since=`) and last year's DCP goals; the table adds one pipeline
   * step over them (R11). Omitted → no preset.
   */
  sinceLastYear?: SinceLastYearProps | undefined
  /**
   * The date the data is FROM ("YYYY-MM-DD"), for the table caption (#2676,
   * spec §7). The page passes its effective date, never the requested one.
   */
  dataDate?: string | undefined
}

export interface SinceLastYearProps {
  mode: SinceLastYearMode | null
  onModeChange: (mode: SinceLastYearMode | null) => void
  /** Undefined while last year's snapshot is loading (or the preset is off). */
  prior: PriorYearClubGoals | undefined
  isError?: boolean | undefined
}

/** Signed net change with a true minus sign; `null` when the base is unknown. */
function formatNet(club: ProcessedClubTrend): string | null {
  return club.netChange == null ? null : formatSignedNet(club.netChange)
}

/**
 * ClubsTable Component
 *
 * Displays a comprehensive, sortable, and filterable table of all clubs in a district.
 * The table provides rich functionality for analyzing club performance at a glance.
 *
 * Features:
 * - Individual column filtering with different filter types (text, numeric, categorical)
 * - Multi-column sorting with visual indicators
 * - Color-coded rows based on club health status
 * - All clubs in one sticky-header scroll container (no pagination, #667)
 * - CSV export functionality
 * - Click-through to detailed club view
 * - Loading skeletons and empty states
 * - Clear all filters functionality
 *
 * Performance Optimizations:
 * - Debounced text filtering (300ms) to reduce re-renders
 * - Memoized filtering and sorting
 * - Render budget guarded by a perf test (#667); virtualization deferred
 *   (epic #665) until a real district exceeds the budget
 *
 * @component
 * @example
 * ```tsx
 * <ClubsTable
 *   clubs={allClubs}
 *   districtId="123"
 *   isLoading={false}
 * />
 * ```
 */
export const ClubsTable: React.FC<ClubsTableProps> = ({
  clubs,
  districtId,
  isLoading = false,
  clubLinkState,
  initialSortField,
  initialSortDirection,
  onSortChange,
  initialFilterState,
  onFilterChange,
  initialPresetActive,
  onPresetChange,
  referenceDate,
  snapshotDiff,
  deferredChanges,
  programYear,
  openGroups,
  onOpenGroupsChange,
  compactToolbarTarget,
  sinceLastYear,
  dataDate,
}) => {
  const [sortField, setSortField] = useState<SortField>(
    initialSortField ?? 'name'
  )
  const [sortDirection, setSortDirection] = useState<SortDirection>(
    initialSortDirection ?? 'asc'
  )
  // The dedicated Filters drawer (#816). Replaces the hidden per-column header
  // filter dropdowns with one discoverable, instant-apply panel.
  const [isFiltersOpen, setIsFiltersOpen] = useState(false)
  // Return focus to the trigger when the drawer closes (WCAG 2.4.3) — a modal
  // dialog must restore focus to the control that opened it.
  const filtersTriggerRef = useRef<HTMLButtonElement>(null)
  const closeFilters = useCallback(() => {
    setIsFiltersOpen(false)
    filtersTriggerRef.current?.focus()
  }, [])
  // Collapse the table to cards at the 768px tablet boundary (ADR-006 §2, epic
  // #813 Sprint 4, #812). The card view is for TRUE mobile only (< 768px);
  // 768–1279px shows the table with low-priority columns hidden (the
  // priority-column model below), and ≥1280px shows the full set. Clubs are
  // browsed one-at-a-time, so card-collapse at true mobile is the right pattern
  // (lesson 105) — but the old 640px value made the table→card swap a cliff
  // with no tablet tier. The tablet tier is what #812 adds.
  const isPhoneWidth = useIsMobile(768)
  // A phone on its side (#1912): with the context bar's toolbar slot the
  // table takes the phone layout too — rows + Filter & sort sheet, search
  // and trigger in the sticky bar, total + exports below the rows — so the
  // first row starts by 200px at 812×375 (it was 483px).
  const isShortLandscape = useMediaQuery(SHORT_LANDSCAPE_QUERY)
  const compactToolbar =
    isShortLandscape && compactToolbarTarget ? compactToolbarTarget : null
  const isMobile = isPhoneWidth || compactToolbar !== null

  // Use column filters hook with optional URL-initialized state (#272)
  const {
    filteredClubs,
    filterState,
    setFilter: setFilterInternal,
    clearAllFilters: clearAllFiltersInternal,
    getFilter,
    hasActiveFilters,
    activeFilterCount,
  } = useColumnFilters(clubs, initialFilterState, referenceDate, programYear)

  // Wrap setFilter to notify parent of changes for URL sync
  const setFilter = useCallback(
    (
      field: SortField,
      filter: import('./filters/types').ColumnFilter | null
    ) => {
      setFilterInternal(field, filter)
      // Notify after state update via microtask
      if (onFilterChange) {
        const next = { ...filterState, [field]: filter }
        if (!filter) delete next[field]
        onFilterChange(next)
      }
    },
    [setFilterInternal, onFilterChange, filterState]
  )

  const clearAllFilters = useCallback(() => {
    clearAllFiltersInternal()
    onFilterChange?.({})
  }, [clearAllFiltersInternal, onFilterChange])

  // Visible-search → `name` text filter (#814). Empty/whitespace clears the
  // filter rather than writing `?search=` junk to the URL.
  const handleSearchChange = useCallback(
    (raw: string) => {
      setFilter(
        'name',
        raw.trim()
          ? { field: 'name', type: 'text', value: raw, operator: 'contains' }
          : null
      )
    },
    [setFilter]
  )

  // TanStack Table owns sort / sizing / pinning / visibility (#835, epic #821
  // Sprint 1). The filter pipeline (useColumnFilters → filteredClubs) and its
  // metadata (COLUMN_CONFIGS) are unchanged (R11) — the table presents over it.
  //
  // Feed the table a name-ascending base order so its STABLE sort reproduces the
  // pre-migration "secondary sort by club name (always ascending)" tiebreak in
  // both directions (see clubsColumns.tsx). Memoized on filteredClubs.
  // "Close to Distinguished" preset (#903) — a new pipeline step (R11) layered
  // on the column filters, powered by the ONE shared canonical predicate so it
  // can never diverge from the club-detail-card banner.
  // Seeded from the URL (#979) via initialPresetActive; toggling notifies the
  // owning page through onPresetChange, which writes `?preset=`. Local state is
  // the live source of truth for the render (mirrors the sort/dir seam) — the
  // page never pushes the value back in, so there is no inward-sync race.
  const [presetActive, setPresetActive] = useState(initialPresetActive ?? false)
  const handlePresetToggle = useCallback(() => {
    setPresetActive(prev => {
      const next = !prev
      onPresetChange?.(next)
      return next
    })
  }, [onPresetChange])
  const presetFilteredClubs = useMemo(() => {
    if (!presetActive) return filteredClubs
    return filteredClubs.filter(club =>
      isCloseToDistinguished({
        projection: calculateClubProjection(club, programYear),
        cspSubmitted: club.cspSubmitted,
      })
    )
  }, [filteredClubs, presetActive, programYear])

  // "Climbed / slipped since last year" (#2432) — the next pipeline step
  // (R11), after the Close to Distinguished preset. Until last year's
  // snapshot has loaded (or if it fails) nothing is filtered and no club is
  // marked: a club is only a climber against a real prior-year value.
  const sinceMode = sinceLastYear?.mode ?? null
  const sinceOnModeChange = sinceLastYear?.onModeChange
  const sincePrior = sinceLastYear?.prior
  const sinceIsError = sinceLastYear?.isError ?? false
  const sinceByClub = useMemo(
    () =>
      sinceMode && sincePrior && !sinceIsError
        ? compareSinceLastYear(
            clubs,
            sincePrior.clubs,
            sincePrior.comparisonDate
          )
        : null,
    [clubs, sinceMode, sincePrior, sinceIsError]
  )
  const sinceFilteredClubs = useMemo(() => {
    if (!sinceMode || !sinceByClub) return presetFilteredClubs
    return presetFilteredClubs.filter(club =>
      matchesSinceLastYear(
        lookupSinceLastYear(sinceByClub, club.clubId),
        sinceMode
      )
    )
  }, [presetFilteredClubs, sinceMode, sinceByClub])
  const sinceSummary = useMemo(
    () =>
      sinceByClub
        ? summarizeSinceLastYear(
            sinceByClub,
            presetFilteredClubs.map(c => c.clubId)
          )
        : null,
    [sinceByClub, presetFilteredClubs]
  )
  const sinceLine = sinceMode ? (
    <SinceLastYearLine
      mode={sinceMode}
      prior={sincePrior}
      isError={sinceIsError}
      summary={sinceSummary}
      shown={sinceFilteredClubs.length}
      total={presetFilteredClubs.length}
    />
  ) : null

  // ── Phone Filter & sort sheet (#1836) ─────────────────────────────────
  // Below 768 the column-filter drawer becomes the shared FilterSheet with
  // facet chips. The search is its own sticky field, so the sheet's count and
  // "Clear all" leave the `name` filter alone. Same filter state, another entry
  // point (R11); every change still leaves through onFilterChange (URL).
  const nameFilter = filterState['name'] ?? null
  // The preset is a sheet chip too, so it counts and clears with the rest.
  const sheetActiveCount =
    activeFilterCount -
    (nameFilter ? 1 : 0) +
    (presetActive ? 1 : 0) +
    (sinceMode ? 1 : 0)
  const clearSheetFilters = useCallback(() => {
    clearAllFiltersInternal()
    if (nameFilter) setFilterInternal('name', nameFilter)
    onFilterChange?.(nameFilter ? { name: nameFilter } : {})
    if (presetActive) handlePresetToggle()
    if (sinceMode) sinceOnModeChange?.(null)
  }, [
    clearAllFiltersInternal,
    setFilterInternal,
    nameFilter,
    onFilterChange,
    presetActive,
    handlePresetToggle,
    sinceMode,
    sinceOnModeChange,
  ])

  const sheetFacets = useMemo((): FilterSheetFacet[] => {
    const selectedOf = (field: SortField): string[] => {
      const f = filterState[field]
      return f?.type === 'categorical' && Array.isArray(f.value)
        ? (f.value as string[])
        : []
    }
    const setFacet = (field: SortField) => (next: string[]) =>
      setFilter(
        field,
        next.length
          ? { field, type: 'categorical', value: next, operator: 'in' }
          : null
      )
    const byNatural = (a: string, b: string) =>
      a.localeCompare(b, undefined, { numeric: true })
    const options = (values: string[], prefix: RegExp) =>
      [...new Set(values)]
        .filter(Boolean)
        .sort(byNatural)
        .map(v => ({ value: v, label: v.replace(prefix, '') }))

    const divisions = selectedOf('division')
    const areaSource = divisions.length
      ? clubs.filter(c => divisions.includes(c.divisionName))
      : clubs
    return [
      {
        // The "Close to Distinguished" preset (#903) is its own pipeline step
        // with its own URL key (?preset=), not a column filter (R11).
        id: 'preset',
        label: 'Quick filter',
        options: [
          {
            value: PRESET_CLOSE_TO_DISTINGUISHED,
            label: 'Close to Distinguished',
          },
        ],
        selected: presetActive ? [PRESET_CLOSE_TO_DISTINGUISHED] : [],
        onChange: next => {
          if (next.length > 0 !== presetActive) handlePresetToggle()
        },
      },
      ...(sinceOnModeChange
        ? [
            {
              // #2432 — one mode at a time: the newly tapped chip wins.
              id: 'since',
              label: 'DCP since last year',
              options: [
                { value: 'climbed', label: '▲ Climbed' },
                { value: 'slipped', label: '▼ Slipped' },
                { value: 'no-prior', label: 'No prior-year data' },
              ],
              selected: sinceMode ? [sinceMode] : [],
              onChange: (next: string[]) =>
                sinceOnModeChange(
                  (next.find(v => v !== sinceMode) ??
                    null) as SinceLastYearMode | null
                ),
            },
          ]
        : []),
      {
        id: 'status',
        label: 'Status',
        options: [
          { value: 'thriving', label: 'Thriving' },
          { value: 'vulnerable', label: 'Vulnerable' },
          { value: 'intervention-required', label: 'Intervention required' },
        ],
        selected: selectedOf('status'),
        onChange: setFacet('status'),
      },
      {
        id: 'division',
        label: 'Division',
        options: options(
          clubs.map(c => c.divisionName),
          /^Division\s+/i
        ),
        selected: divisions,
        onChange: setFacet('division'),
      },
      {
        id: 'area',
        label: 'Area',
        options: options(
          areaSource.map(c => c.areaName),
          /^Area\s+/i
        ),
        selected: selectedOf('area'),
        onChange: setFacet('area'),
      },
    ]
  }, [
    clubs,
    filterState,
    setFilter,
    presetActive,
    handlePresetToggle,
    sinceMode,
    sinceOnModeChange,
  ])

  const nameSortedClubs = useMemo(
    () =>
      [...sinceFilteredClubs].sort((a, b) =>
        a.clubName.toLowerCase().localeCompare(b.clubName.toLowerCase())
      ),
    [sinceFilteredClubs]
  )

  // Sort state is CONTROLLED by sortField/sortDirection — the URL-synced source
  // of truth that ColumnHeader drives via handleSort. The table derives the row
  // order from it; nothing calls the table's own sort API, so no onSortingChange.
  const sorting: SortingState = useMemo(
    () => [{ id: sortField, desc: sortDirection === 'desc' }],
    [sortField, sortDirection]
  )

  // The sticky key column ('name') is the start-pinned column (ADR-006 §3,
  // Lesson 105); the existing CSS (.clubs-table__sticky-col) renders the
  // stickiness, the pinning state is the model of record.
  //
  // v9 renamed the physical `left`/`right` regions to the logical `start`/`end`
  // (#1530) with no deprecated aliases — a `{ left: [...] }` object typechecks
  // as neither, and silently unpins the column if it slipped through. The CSS
  // is unaffected: this app is LTR-only and .clubs-table__sticky-col does the
  // sticky positioning itself.
  const columnPinning: ColumnPinningState = useMemo(
    () => ({ start: [STICKY_COLUMN_FIELD], end: [] }),
    []
  )

  // Which columns show (#2676, spec §4). The width tier picks the defaults and
  // the user's sparse overrides ride on top; the result drives TanStack's
  // native `columnVisibility`, so a column the width hides is absent from the
  // DOM (header and body stay in lockstep via row.getVisibleCells). It is a
  // per-browser view preference, kept out of the URL (lessons 070/130). The
  // tier is read synchronously, so the first frame is already the right set.
  const tier = useBreakpointTier()
  // A column the URL sorts or filters by is shown while that is active, even
  // if this width hides it, so the order or the narrowing is never invisible.
  // Transient: it is never written to the saved overrides (PR2 review).
  const revealIds = useMemo(
    () => [
      sortField,
      ...Object.entries(filterState)
        .filter(([, filter]) => filter)
        .map(([field]) => field),
    ],
    [sortField, filterState]
  )
  const changesOffered = !!snapshotDiff || !!deferredChanges?.available
  const columns = useColumnVisibility({
    tier,
    changesAvailable: changesOffered,
    sinceActive: !!sinceByClub,
    reveal: revealIds,
  })
  // A Changes column that is on (saved, or the sort/filter needs it) needs the
  // diff now (#2740).
  const requestChanges = deferredChanges?.onRequest
  const diffFailedForMenu = !!deferredChanges?.isError
  const retryChanges = deferredChanges?.onRetry
  // Opening the Columns menu asks for the diff, and tries again after a failure.
  const onColumnsOpen = useCallback(() => {
    requestChanges?.()
    if (diffFailedForMenu) retryChanges?.()
  }, [requestChanges, diffFailedForMenu, retryChanges])
  const wantsChanges = CHANGES_COLUMN_IDS.some(id => columns.isVisible(id))
  useEffect(() => {
    if (wantsChanges) requestChanges?.()
  }, [wantsChanges, requestChanges])
  // The Changes group is named for the pair it compares (spec §4.3).
  const changesLabel = snapshotDiff
    ? `Changes since ${formatDisplayDate(snapshotDiff.from.date)}`
    : undefined

  // ClubDiff lookup keyed by clubId, recomputed only when the diff changes.
  // The delta column defs close over this Map so each cell can render its
  // row's own diff without re-walking `snapshotDiff.clubs.bothPresent`.
  const clubDiffsById = useMemo(() => {
    const m = new Map<
      string,
      import('@taverns-red/shared-contracts').ClubDiff
    >()
    if (snapshotDiff) {
      for (const c of snapshotDiff.clubs.bothPresent) m.set(c.clubId, c)
    }
    return m
  }, [snapshotDiff])

  // Delta column defs (#795). Only appended when a diff is provided — absent ⇒
  // the table is byte-identical to its pre-#795 self. They are opt-in: off by
  // default at every width and switched on from the Columns menu.
  const tableColumns = useMemo(() => {
    const base = snapshotDiff
      ? [...clubsColumns, ...buildClubsDeltaColumns(clubDiffsById)]
      : clubsColumns
    if (!sinceByClub) return base
    // #2432 — "vs last year" sits right after the DCP column it compares.
    const at = base.findIndex(c => c.id === 'dcpGoals') + 1
    return [
      ...base.slice(0, at),
      buildSinceLastYearColumn(sinceByClub),
      ...base.slice(at),
    ]
  }, [snapshotDiff, clubDiffsById, sinceByClub])

  const columnVisibility: ColumnVisibilityState = columns.visibility

  // CC-7 (#872): build the club-detail href once; the sticky name cell renders
  // it as a real <Link> (via table.meta), and the phone rows (#1833) reuse it.
  const clubLinkTo = useCallback(
    (club: ProcessedClubTrend) => `/district/${districtId}/club/${club.clubId}`,
    [districtId]
  )

  // v9 (#1530): `useReactTable` → `useTable`, and the row models moved from
  // table options into the `features` object (clubsTableFeatures.ts). The core
  // row model is automatic now, so `getCoreRowModel()` is gone entirely; the
  // sorted row model, the pinning slice and the visibility slice only exist
  // because their features are registered there.
  const table = useTable<ClubsTableFeatures, ProcessedClubTrend>({
    features: clubsTableFeatures,
    data: nameSortedClubs,
    columns: tableColumns,
    // Stable row identity across re-sorts: the DOM row follows the club.
    getRowId: club => club.clubId,
    state: {
      sorting,
      columnPinning,
      columnVisibility,
      columnSizing: COLUMN_SIZING,
    },
    meta: { clubLinkTo, clubLinkState },
    // Every slice above is fully controlled by this component's own state —
    // TanStack never writes them back, so the on*Change callbacks are
    // intentionally omitted (R11 — drive the existing state, don't add a
    // parallel one). v9 syncs an external `state` value into the internal base
    // atom on each render, so a controlled slice with no callback is frozen
    // from the table's side and driven entirely from ours, exactly as in v8.
    enableSortingRemoval: false,
  })

  const rowModel = table.getRowModel()
  // The ordered ProcessedClubTrend[] backing CSV export, the count line, the
  // card view, and the scroll-cue effect — mirrors the displayed row order.
  const sortedClubs = useMemo(
    () => rowModel.rows.map(r => r.original),
    [rowModel]
  )

  // ── Phone rows (#1833) ────────────────────────────────────────────────
  // Below 768 the ClubCard stack became MobileRowList compact rows. The DEFAULT
  // view (no search / filter / preset, default name sort) groups by division,
  // collapsed, with counts — the browse view. Anything the user narrows or
  // re-orders becomes one flat result list in `sortedClubs` order, so search
  // and sort keep meaning what they say. Both views read the existing pipeline
  // output (R11); nothing here filters or sorts on its own.
  const isDefaultMobileView =
    !hasActiveFilters &&
    !presetActive &&
    !sinceMode &&
    sortField === 'name' &&
    sortDirection === 'asc'

  const toMobileRow = useCallback(
    (club: ProcessedClubTrend): MobileRow => {
      const members = club.latestMembership
      const net = formatNet(club)
      // #2432 — while the since-last-year preset is on, DCP carries last
      // year's value ("was 3") or why there is none.
      const sinceEntry = sinceByClub
        ? lookupSinceLastYear(sinceByClub, club.clubId)
        : undefined
      const since = sinceLastYearMeta(sinceEntry)
      const memberText = `${members} member${members === 1 ? '' : 's'}`
      const coached = club.coach?.status === 'active'
      return {
        id: club.clubId,
        to: clubLinkTo(club),
        state: clubLinkState,
        title: club.clubName,
        // HealthLegend sits above this list, so health uses the table's own
        // cell and its shapes (#3343, ClubsTable.legendMarks.test.tsx).
        chip: <HealthStatusCell status={club.currentStatus} />,
        // Line 2 keeps the chip and DCP; the member count rides under the
        // trend sparkline with its net (#1792) — measured at 375, the count
        // beside a 60 px trend ellipsized every row by up to 60 px.
        meta: sinceLastYearPhoneMeta(sinceEntry, club.latestDcpGoals),
        // Coach flag (#1968): line 2 has no room at 375 ("· Coach" clipped to
        // "· C…", #1954), so an active coach rides line 1 after the name,
        // which ellipsizes first. Completed engagements stay desktop-only.
        badge: coached ? 'Coach' : undefined,
        // The row's trend (#1792): the same 60×16 sparkline as the desktop
        // Trend column, then "members (net)". The link's accessible name
        // already says all of it, so the visual pair is hidden from AT.
        trailing: (
          <span className="clubs-row-trend" aria-hidden="true">
            <ClubTrendSparkline club={club} />
            <span className="clubs-row-trend__net tabular-nums">
              {net ? `${members} (${net})` : members}
            </span>
          </span>
        ),
        ariaLabel: `${club.clubName} — ${getClubHealthStatusLabel(
          club.currentStatus
        )}${coached ? ', active coach' : ''}, ${memberText}${net ? `, net ${net}` : ''}, ${
          club.latestDcpGoals
        } of 10 DCP goals${since ? `; last year: ${since}` : ''}`,
      }
    },
    [clubLinkTo, clubLinkState, sinceByClub]
  )

  const mobileRows = useMemo(
    () =>
      isMobile && !isDefaultMobileView ? sortedClubs.map(toMobileRow) : [],
    [isMobile, isDefaultMobileView, sortedClubs, toMobileRow]
  )

  const mobileGroups = useMemo<MobileRowGroup[] | undefined>(() => {
    if (!isMobile || !isDefaultMobileView) return undefined
    const byDivision = new Map<
      string,
      { label: string; rows: MobileRow[]; x: number; v: number }
    >()
    for (const club of sortedClubs) {
      const id = club.divisionId || 'none'
      let g = byDivision.get(id)
      if (!g) {
        g = { label: club.divisionName || 'No division', rows: [], x: 0, v: 0 }
        byDivision.set(id, g)
      }
      g.rows.push(toMobileRow(club))
      if (club.currentStatus === 'intervention-required') g.x++
      else if (club.currentStatus === 'vulnerable') g.v++
    }
    return [...byDivision.entries()]
      .sort(([, a], [, b]) =>
        a.label.localeCompare(b.label, undefined, { numeric: true })
      )
      .map(([id, g]) => {
        const summary =
          g.x || g.v ? (
            <>
              {g.x > 0 && (
                <span className="mobile-row-group__tally">
                  <StatusMarker status="intervention-required" />
                  {g.x}
                </span>
              )}
              {g.x > 0 && g.v > 0 && <span aria-hidden="true">{'\u00b7'}</span>}
              {g.v > 0 && (
                <span className="mobile-row-group__tally">
                  <StatusMarker status="vulnerable" />
                  {g.v}
                </span>
              )}
            </>
          ) : null
        const n = g.rows.length
        const accessibleName = [
          `${g.label}, ${n} ${n === 1 ? 'club' : 'clubs'}`,
          g.x ? `${g.x} need intervention` : '',
          g.v ? `${g.v} vulnerable` : '',
        ]
          .filter(Boolean)
          .join(', ')
        return {
          id,
          label: g.label,
          rows: g.rows,
          accessibleName,
          ...(summary ? { summary } : {}),
        }
      })
  }, [isMobile, isDefaultMobileView, sortedClubs, toMobileRow])

  const [localOpenGroups, setLocalOpenGroups] = useState<string[]>([])
  const openGroupIds = openGroups ?? localOpenGroups
  const handleToggleGroup = useCallback(
    (id: string) => {
      const next = openGroupIds.includes(id)
        ? openGroupIds.filter(g => g !== id)
        : [...openGroupIds, id]
      if (onOpenGroupsChange) onOpenGroupsChange(next)
      else setLocalOpenGroups(next)
    },
    [openGroupIds, onOpenGroupsChange]
  )

  const searchValue =
    typeof getFilter('name')?.value === 'string'
      ? (getFilter('name')!.value as string)
      : ''

  // No pagination (#667): the full sorted+filtered set renders in a single
  // sticky-header scroll container. Sort / filter / search span every row;
  // the "Showing N of M clubs" count line is the only progress indicator.

  // Handle sort
  const handleSort = (field: SortField) => {
    let newField = sortField
    let newDirection: SortDirection
    if (sortField === field) {
      newDirection = sortDirection === 'asc' ? 'desc' : 'asc'
      setSortDirection(newDirection)
    } else {
      newField = field
      newDirection = 'asc'
      setSortField(newField)
      setSortDirection(newDirection)
    }
    onSortChange?.(newField, newDirection)
  }

  // The sheet sets field and direction together — one URL write (#1836).
  const setSort = (field: string, direction: SortDirection) => {
    setSortField(field as SortField)
    setSortDirection(direction)
    onSortChange?.(field as SortField, direction)
  }

  // Discoverable entry to the Filters drawer (#816) / phone Filter & sort
  // sheet (#1836). One button, placed by viewport: in the toolbar from 768
  // up, in the sticky search row below it, so the phone toolbar is one row.
  const filtersTrigger = (
    <button
      ref={filtersTriggerRef}
      type="button"
      className="clubs-filters-trigger"
      onClick={() => setIsFiltersOpen(true)}
      aria-haspopup="dialog"
      aria-expanded={isFiltersOpen}
      {...(isMobile
        ? {
            'aria-label':
              sheetActiveCount > 0
                ? `Filter & sort, ${sheetActiveCount} active`
                : 'Filter & sort',
          }
        : {})}
    >
      <svg
        className="w-4 h-4"
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2}
          d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2a1 1 0 01-.293.707L14 13.414V19a1 1 0 01-.553.894l-4 2A1 1 0 018 21v-7.586L3.293 6.707A1 1 0 013 6V4z"
        />
      </svg>
      {/* "Filter" fits beside the search at 375; the accessible name
          (aria-label) is the full "Filter & sort" and contains it. */}
      <span>{isMobile ? 'Filter' : 'Filters'}</span>
      {(isMobile ? sheetActiveCount : activeFilterCount) > 0 && (
        <span className="clubs-filters-trigger__badge">
          {isMobile ? sheetActiveCount : activeFilterCount}
        </span>
      )}
    </button>
  )

  // Export (#2676, spec §9): the rows the user is looking at (filters, presets
  // and sort applied) but EVERY column, whatever the Columns menu shows. Column
  // choice is a per-browser view preference that is not in the URL, so tying
  // the file to it would hand two people with one link different files.
  // "Export Changes" before the diff has loaded: ask for it, wait, then
  // export (#2740). The button shows its own busy state meanwhile. A failed or
  // empty read ends the wait with a visible, announced message, never a hang.
  const [exportNote, setExportNote] = useState<{
    message: string
    attempt: number
  } | null>(null)
  const [exportDistrictId, setExportDistrictId] = useState(districtId)
  if (exportDistrictId !== districtId) {
    setExportDistrictId(districtId)
    setExportNote(null)
  }
  const exportAttempt = useRef(0)
  const pendingChangesExport = useRef<{
    districtId: string
    settle: (result: ChangesExportResult) => void
  } | null>(null)
  const diffFailed = !!deferredChanges?.isError
  const runChangesExport = (diff: SnapshotDiff, attempt: number): void => {
    const empty =
      diff.clubs.bothPresent.length === 0 &&
      diff.clubs.onlyInFrom.length === 0 &&
      diff.clubs.onlyInTo.length === 0
    if (empty) setExportNote({ message: CHANGES_EMPTY_NOTE, attempt })
    else exportSnapshotDiff(diff)
  }
  const exportChanges = async (): Promise<void> => {
    const attempt = ++exportAttempt.current
    setExportNote(null)
    if (snapshotDiff) return runChangesExport(snapshotDiff, attempt)
    if (diffFailed) {
      setExportNote({ message: CHANGES_FAILED_NOTE, attempt })
      deferredChanges?.onRetry?.()
      return
    }
    requestChanges?.()
    const result = await new Promise<ChangesExportResult>(settle => {
      pendingChangesExport.current = { districtId, settle }
    })
    if (result.status === 'cancelled') return
    if (result.status === 'loaded') runChangesExport(result.diff, attempt)
    else setExportNote({ message: CHANGES_FAILED_NOTE, attempt })
  }
  // An export waits for the diff of the district it started on. A diff that
  // arrives after a district switch belongs to another district and must not
  // download (DistrictClubsPage.lazyDiffStates: "cancels a pending export").
  useEffect(() => {
    const pending = pendingChangesExport.current
    if (!pending) return
    if (pending.districtId !== districtId) {
      pendingChangesExport.current = null
      pending.settle({ status: 'cancelled' })
      return
    }
    if (!(snapshotDiff || diffFailed)) return
    pendingChangesExport.current = null
    pending.settle(
      snapshotDiff
        ? { status: 'loaded', diff: snapshotDiff }
        : { status: 'failed' }
    )
  }, [districtId, snapshotDiff, diffFailed])

  const exportGroup = (
    <div className="clubs-export-group">
      <ExportButton
        onExport={() =>
          exportClubPerformance(
            sortedClubs.map(club => ({
              clubId: club.clubId,
              clubName: club.clubName,
              divisionName: club.divisionName,
              areaName: club.areaName,
              membershipTrend: club.membershipTrend,
              dcpGoalsTrend: club.dcpGoalsTrend,
              currentStatus: club.currentStatus,
              distinguishedLevel: club.distinguishedLevel,
              riskFactors: club.riskFactors,
              octoberRenewals: club.octoberRenewals,
              aprilRenewals: club.aprilRenewals,
              newMembers: club.newMembers,
              clubStatus: club.clubStatus,
              coach: club.coach,
              membershipBase: club.membershipBase,
              membersNeeded: club.membersNeeded,
              netChange: club.netChange,
              yearsChartered: club.yearsChartered,
              isProvisionallyDistinguished: isProvisionallyDistinguished(club),
            })),
            districtId
          )
        }
        label="Export CSV (all columns)"
        disabled={sortedClubs.length === 0}
      />
      {/* Diff CSV export (#795). A SIBLING of the clubs export — the diff
          rows are from/to/Δ across two snapshots, not current-snapshot
          fields, so a single combined CSV would conflate two datasets
          (lesson 117). Shown only when a snapshot diff is loaded. */}
      {changesOffered && (
        <ExportButton
          onExport={exportChanges}
          label="Export Changes"
          disabled={
            !!snapshotDiff &&
            snapshotDiff.clubs.bothPresent.length === 0 &&
            snapshotDiff.clubs.onlyInFrom.length === 0 &&
            snapshotDiff.clubs.onlyInTo.length === 0
          }
        />
      )}
      {exportNote && (
        <p key={exportNote.attempt} role="alert" className="basis-full text-sm">
          {exportNote.message}
        </p>
      )}
    </div>
  )

  const overflowHint = `Scroll sideways for more columns · ${columns.shownCount} of ${columns.totalCount} shown`

  // While loading there is no count yet: hold the line's height with a space
  // rather than claim "Total: 0 clubs".
  const resultCount = (
    <div aria-live="polite">
      {isLoading ? (
        <>&nbsp;</>
      ) : sortedClubs.length === clubs.length ? (
        <>Total: {clubs.length} clubs</>
      ) : (
        <>
          Showing {sortedClubs.length} of {clubs.length} clubs
        </>
      )}
    </div>
  )

  // The date the data is FROM (the page passes the date it resolved, #2635),
  // never the date that was asked for.
  const asOfLine = dataDate ? (
    <p className="clubs-as-of">{`Clubs as of ${formatDisplayDate(dataDate)}`}</p>
  ) : null

  // Clear everything that narrows the list: the filters and the preset (the
  // since-last-year preset too). The way out of a table that shows no clubs.
  const clearNarrowing = useCallback(() => {
    clearAllFilters()
    if (presetActive) handlePresetToggle()
    if (sinceMode) sinceOnModeChange?.(null)
  }, [
    clearAllFilters,
    presetActive,
    handlePresetToggle,
    sinceMode,
    sinceOnModeChange,
  ])
  const isNarrowed = hasActiveFilters || presetActive || sinceMode !== null
  // From 768 up the sorted or filtered column is revealed instead, so only the
  // phone rows can hide one (ClubsTable.layout.test.tsx).
  const phoneHiddenFields: ReadonlySet<string> = isMobile
    ? new Set(
        [
          sortField,
          ...Object.keys(filterState).filter(f => filterState[f]),
        ].filter(f => !PHONE_ROW_FIELDS.has(f))
      )
    : new Set()

  return (
    <div className="redesign-panel">
      {/* Header with Export and Results Count. In short landscape (#1912)
          the title stays as a visually hidden heading; the total and the
          exports move below the rows (the compact footer). */}
      {compactToolbar ? (
        <h2 className="sr-only">All clubs</h2>
      ) : (
        <div className="p-6 md:p-0 md:pb-3 clubs-panel-header">
          {/* On phones the row wraps: the title keeps its own line and the
            exports sit below it (#2343), instead of squeezing the title to
            "All / Clubs" beside two stacked buttons. */}
          <div className="flex items-center justify-between mb-4 clubs-panel-header__row">
            <h2 className="text-xl font-bold clubs-panel-title">All clubs</h2>
            {exportGroup}
          </div>

          {/* Visible name search (#814, epic #818 Sprint 1). Recognition over
            recall: a prominent box at the top of the table replaces the search
            that was buried in the hidden "Club" column-header dropdown. A
            second UI entry point onto the EXISTING `name` text filter (R11), so
            it stays in sync with that dropdown and URL-syncs through the parent
            (DistrictClubsPage maps `name` ⇄ `?search=`). */}
          {/* Below 768 the search and the trigger live in the sticky row above
            the rows (#1833, #1836) and the preset lives in the sheet, so the
            toolbar row would be empty there. */}
          {!isMobile && (
            <div className="clubs-filter-toolbar">
              <ClubSearchBox
                value={searchValue}
                onSearchChange={handleSearchChange}
              />
              {filtersTrigger}
              {/* Columns (#2676, spec §4.2): one control at every width from
              768 up, so a column the width hides is one click away. The phone
              rows have no columns (#1833), so it is not offered there. */}
              <ColumnsMenu
                columns={columns}
                changesAvailable={changesOffered}
                changesLoading={!snapshotDiff && !!deferredChanges?.isLoading}
                changesFailed={!snapshotDiff && diffFailed}
                onRetryChanges={retryChanges}
                onOpen={onColumnsOpen}
                changesLabel={changesLabel}
                sinceActive={!!sinceByClub}
              />
              {/* Close-to-Distinguished preset (#903) — moved into the toolbar
              cluster, directly after Columns (#967). One action-oriented toggle
              in place of the retired quick-filter row, sharing the canonical
              predicate with the club-detail banner. It carries the shared
              .clubs-filters-trigger treatment so it reads as one toolbar
              language; .clubs-preset-chip adds only the pressed-state amber. */}
              <button
                type="button"
                className="clubs-filters-trigger clubs-preset-chip"
                aria-pressed={presetActive}
                onClick={handlePresetToggle}
              >
                Close to Distinguished
              </button>
              {/* Since-last-year preset (#2432) — a second pipeline step with
              its own URL key (?since=), beside the first preset. */}
              {sinceOnModeChange && (
                <SinceLastYearSelect
                  mode={sinceMode}
                  onModeChange={sinceOnModeChange}
                />
              )}
            </div>
          )}

          {/* Preset feedback line — distinct from the table's "Showing N of M"
            summary, and a polite live region for the toggle. Sits below the
            single toolbar row rather than in its own control row (#967). */}
          {presetActive && (
            <p className="clubs-preset-count" aria-live="polite">
              {presetFilteredClubs.length} of {filteredClubs.length} clubs need
              a nudge to Distinguished
            </p>
          )}
          {sinceLine}

          {/* Results Count and Quick Filters */}
          <div className="flex flex-wrap items-center gap-4 text-sm clubs-text-muted">
            {resultCount}
            {asOfLine}
          </div>
        </div>
      )}

      {/* Active-filters summary bar (#817). Visible, removable summary of the
          full filter set — including drawer-only filters the preset chips
          don't surface. Same filter state, another entry point (R11). */}
      <div className="px-6 md:px-0 clubs-active-filters-wrap">
        <ActiveFiltersBar
          filterState={filterState}
          setFilter={setFilter}
          clearAllFilters={clearAllFilters}
          hiddenFields={phoneHiddenFields}
          hiddenSort={
            phoneHiddenFields.has(sortField)
              ? {
                  label: columnMeta[sortField]?.label ?? sortField,
                  onClear: () => setSort('name', 'asc'),
                }
              : undefined
          }
        />
      </div>

      {/* Phone search (#1833): sticky directly above the list. Its parent is
          the whole panel, so it pins while the rows scroll and stays put
          (with the no-results state below it) when a search matches nothing. */}
      {/* Short landscape (#1912): the same row lives in the context bar's
          toolbar slot instead, which is already sticky, so it costs the first
          screen no height. A portal keeps it in this component's state. */}
      {isMobile &&
        !isLoading &&
        clubs.length > 0 &&
        (compactToolbar ? (
          createPortal(
            <div className="clubs-compact-toolbar">
              <ClubSearchBox
                value={searchValue}
                onSearchChange={handleSearchChange}
                placeholder="Search clubs"
              />
              {filtersTrigger}
            </div>,
            compactToolbar
          )
        ) : (
          <div className="clubs-mobile-sticky-search">
            <ClubSearchBox
              value={searchValue}
              onSearchChange={handleSearchChange}
              placeholder="Search clubs"
            />
            {filtersTrigger}
          </div>
        ))}

      {/* Loading State */}
      {/* Sized to the columns shown at this width (spec §7), so the table
          lands on it without a shift. Phone widths get the phone rows' shape. */}
      {isLoading &&
        (isMobile ? (
          <div className="pb-4 clubs-mobile-rows">
            <RowListSkeleton
              testId="clubs-rows-skeleton"
              groups={isDefaultMobileView}
              flush
              wrapTitle
            />
          </div>
        ) : (
          <DataTableSkeleton
            testId="clubs-table-skeleton"
            columns={table.getVisibleLeafColumns()}
            rowHeaderColumnId={STICKY_COLUMN_FIELD}
            headerClassName={clubColumnStickyClass}
            overflowHint={overflowHint}
            label="All clubs table"
          />
        ))}

      {/* No Results — the date has no clubs at all. Token-driven inline markup
          mirroring the filter-empty state below (#672). Honest about what it
          is: nothing recorded for this date (spec §7), not "nothing cached",
          and not "your filters excluded everything". */}
      {!isLoading && sortedClubs.length === 0 && clubs.length === 0 && (
        <div className="p-12 text-center" role="status">
          <svg
            className="w-16 h-16 clubs-text-muted mx-auto mb-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
            />
          </svg>
          <p className="clubs-text-muted font-medium">
            {`No clubs recorded for ${districtDisplayName(districtId)}${
              dataDate ? ` on ${formatDisplayDate(dataDate)}` : ''
            }.`}
          </p>
          <p className="clubs-text-muted text-sm mt-1 max-w-lg mx-auto">
            Try another date from the date picker above.
          </p>
        </div>
      )}

      {/* No Search Results */}
      {!isLoading && sortedClubs.length === 0 && clubs.length > 0 && (
        <div className="p-12 text-center">
          <svg
            className="w-16 h-16 clubs-text-muted mx-auto mb-4"
            fill="none"
            stroke="currentColor"
            viewBox="0 0 24 24"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
            />
          </svg>
          <p className="clubs-text-muted font-medium">
            No clubs match your filters
          </p>
          {/* Name the filters doing the excluding (#817) — a dead "adjust your
              filters" leaves the user guessing which one to loosen. */}
          {isNarrowed && (
            <p className="clubs-text-muted text-sm mt-1">
              Active:{' '}
              {[
                ...describeActiveFilters(filterState).map(
                  d => `${d.label} ${d.value}`
                ),
                ...(presetActive ? ['Close to Distinguished'] : []),
                ...(sinceMode ? [SINCE_LAST_YEAR_MODE_LABELS[sinceMode]] : []),
              ].join(' · ')}
            </p>
          )}
          {isNarrowed && (
            <button
              type="button"
              onClick={clearNarrowing}
              className="clubs-clear-filters-btn mt-4 mx-auto"
            >
              Clear all filters
            </button>
          )}
        </div>
      )}

      {/* One always-visible legend for the Health markers and "provisional"
          (#2676, HUB-20/HUB-30), above both the table and the phone list. */}
      {/* Short landscape keeps the first row within 200px (#1912), so there
          the legend rides in the compact footer instead: the rows there spell
          the status out beside each marker, and a two-line legend above would
          push the first row past the 200px budget. */}
      {!isLoading && sortedClubs.length > 0 && !compactToolbar && (
        <HealthLegend />
      )}

      {/* Phone rows (#1833) — replaces the #217 ClubCard stack. */}
      {!isLoading && sortedClubs.length > 0 && isMobile && (
        // Bleed the rows to the panel edge (its 18 px padding) at < 768.
        <div className="pb-4 clubs-mobile-rows">
          {/* Sort lives in the Filter & sort sheet (#1836). Long names wrap to
              two lines rather than ellipsize (#2335, #2329's wrapTitle). */}
          {mobileGroups ? (
            <MobileRowList
              label="Clubs by division"
              noun="clubs"
              groups={mobileGroups}
              chipPlacement="meta"
              flush
              wrapTitle
              openGroupIds={openGroupIds}
              onToggleGroup={handleToggleGroup}
            />
          ) : (
            <MobileRowList
              label="Clubs"
              noun="clubs"
              rows={mobileRows}
              chipPlacement="meta"
              flush
              wrapTitle
            />
          )}
        </div>
      )}

      {/* Compact footer (#1912): the header's total, preset feedback and
          CSV exports, below the rows so the first row leads the screen. */}
      {compactToolbar && !isLoading && clubs.length > 0 && (
        <div className="clubs-panel-footer">
          <HealthLegend />
          <div className="clubs-panel-footer__count text-sm clubs-text-muted">
            {resultCount}
            {presetActive && (
              <p className="clubs-preset-count" aria-live="polite">
                {presetFilteredClubs.length} of {filteredClubs.length} clubs
                need a nudge to Distinguished
              </p>
            )}
            {sinceLine}
          </div>
          {exportGroup}
        </div>
      )}

      {/* Desktop table (#2676, spec §5): the DataTable shell. The page scrolls,
          not a box around the table (no inner vertical scroller), and the
          header sticks to the page. The club link is the only row action
          (Q4): there is no whole-row click. */}
      {!isLoading && sortedClubs.length > 0 && !isMobile && (
        <DataTable
          table={table}
          id="clubs-table"
          label="All clubs table"
          caption={`All clubs in ${districtDisplayName(districtId)}${
            dataDate ? ` as of ${formatDisplayDate(dataDate)}` : ''
          }, ${clubs.length} ${clubs.length === 1 ? 'club' : 'clubs'}. Column headers with buttons are sortable.`}
          sort={{ field: sortField, direction: sortDirection }}
          onSort={field => handleSort(field as SortField)}
          rowHeaderColumnId={STICKY_COLUMN_FIELD}
          headerClassName={clubColumnStickyClass}
          cellClassName={clubColumnTdClass}
          rowClassName="clubs-table-row"
          overflowHint={overflowHint}
        />
      )}

      {/* Dedicated Filters drawer (#816). Instant-apply over the SAME filter
          state the search box and ActiveFiltersBar write to (R11) — one
          mechanism, multiple entry points. (The quick-filter chip row that
          was a third entry point was removed in #902.) */}
      {isMobile ? (
        <FilterSheet
          isOpen={isFiltersOpen}
          onClose={closeFilters}
          resultCount={sortedClubs.length}
          resultNoun={{ one: 'club', other: 'clubs' }}
          activeCount={sheetActiveCount}
          onClearAll={clearSheetFilters}
          sort={{
            options: COLUMN_CONFIGS.filter(c => c.sortable).map(c => ({
              value: c.field,
              label: c.sortLabel ?? c.label,
            })),
            field: sortField,
            direction: sortDirection,
            onChange: setSort,
          }}
          facets={sheetFacets}
        />
      ) : (
        <FiltersPanel
          isOpen={isFiltersOpen}
          onClose={closeFilters}
          getFilter={getFilter}
          setFilter={setFilter}
          clearAllFilters={clearAllFilters}
          activeFilterCount={activeFilterCount}
        />
      )}
    </div>
  )
}
