import React, { useMemo, useState } from 'react'
import {
  useParams,
  useNavigate,
  useLocation,
  Link,
  Navigate,
} from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
// One shared definition of "the same club" (#1440) — this file used to hold
// two comparisons that disagreed with each other sixteen lines apart.
import {
  clubIdsMatch,
  findClubEntry,
  districtDisplayName,
  type ScrapedRecord,
} from '@taverns-red/shared-contracts'
import { fetchCdnClubIndex } from '../services/cdn'
import { manifestQueryOptions } from '../hooks/usePublishedThrough'
import { useDistrictAnalytics, ClubTrend } from '../hooks/useDistrictAnalytics'
import { LazyWorldwideStanding } from '../components/clubs/LazyWorldwideStanding'
import { LazyClubStanding } from '../components/clubs/LazyClubStanding'
import type { StandingClub } from '../utils/clubStanding'
import { useDistricts } from '../hooks/useDistricts'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useDistrictProgramYearControls } from '../hooks/useDistrictProgramYearControls'
import {
  PROGRAM_YEAR_START_BASIS,
  sinceSnapshotBasis,
} from '../utils/netChangeBasis'
import { formatShortDate } from '../utils/dateFormatting'
import {
  formatPY,
  clubMovedMessage,
  clubNotInDistrict,
  viewClubIn,
  signedDelta,
  signedPercent,
} from '../utils/displayFormat'
import { MembershipHeadline } from '../components/clubs/MembershipHeadline'
import { useGlobalFreshness } from '../hooks/useLatestAsOfDate'
import { DataControlsBar } from '../components/DataControlsBar'
import { SubpageBreadcrumb } from '../components/SubpageBreadcrumb'
import { ContextBar } from '../components/ContextBar'
import { resolveClubParent } from '../utils/clubParent'
import { ContextSheetControls } from '../components/ContextSheetControls'
import { formatFreshnessLine } from '../utils/contextBar'
import {
  isProvisionallyDistinguished,
  getConfirmedLevel,
  getProvisionalTooltip,
} from '../utils/provisionalDistinguished'
import {
  calculateClubProjection,
  type ClubDCPProjection,
} from '../utils/dcpProjections'
import { isCloseToDistinguished } from '../utils/closeToDistinguished'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { EmptyState, ErrorDisplay } from '../components/ErrorDisplay'
import NotFoundPanel from '../components/NotFoundPanel'
import ErrorBoundary from '../components/ErrorBoundary'
import { ChartSparklineExpand } from '../components/ChartSparklineExpand'
import { useDistrictStatistics } from '../hooks/useMembershipData'
import { ClubDCPGoalsPanel } from '../components/ClubDCPGoalsPanel'
import { useClubGoalTimeline } from '../hooks/useClubGoalTimeline'
import { ClubHero, type ClubHeroSource } from '../components/clubs/ClubHero'
import ClubMemberDataNote from '../components/clubs/ClubMemberDataNote'
import { ClubHeroStatusChips } from '../components/clubs/ClubHeroStatusChips'
import { DCPProjectionCard } from '../components/clubs/DCPProjectionCard'
import { useAfterPaint } from '../hooks/useAfterPaint'
import { summarizeClubEducation } from '../utils/clubEducation'
import { ClubEducationPanel } from '../components/clubs/ClubEducationPanel'
import {
  summarizeClubCompliance,
  summarizeClubCoach,
} from '../utils/clubCompliance'
import { ClubCompliancePanel } from '../components/clubs/ClubCompliancePanel'
import { ClubLifecyclePanel } from '../components/clubs/ClubLifecyclePanel'
import { useClubDistrictHistoryEntry } from '../hooks/useClubDistrictHistoryEntry'
import { useDistrictCachedDates } from '../hooks/useDistrictData'
import { useSuspendedClubs } from '../hooks/useSuspendedClubs'
import { useReinstatableClubs } from '../hooks/useReinstatableClubs'
import { ClubReinstateWindow } from '../components/ReinstateWindow'
import { buildClubLifecycle } from '../utils/clubLifecycle'
import { buildClubLineage, type ClubLineage } from '../utils/clubLineage'
import {
  clubDistrictNotice,
  districtForProgramYear,
  movedAfterDate,
  sameDistrictId,
} from '../utils/clubDistrictSpan'
import { ClubDistrictBanner } from '../components/clubs/ClubDistrictBanner'
import { useUrlProgramYear } from '../hooks/useUrlProgramYear'
import { ClubMiniMap } from '../components/clubs/ClubMiniMap'
import { ClubStatStrip } from '../components/clubs/ClubStatStrip'
import { ClubMembershipTrend } from '../components/clubs/ClubMembershipTrend'
import { MobileRowList } from '../components/MobileRowList'
import { ClubRecentChanges } from '../components/clubs/ClubRecentChanges'
import { ClubRiskFactors } from '../components/clubs/ClubRiskFactors'
import { buildClubMeetingInfo, meetingWhen } from '../utils/clubMeetingInfo'
import { closedClubSummary } from '../utils/clubDistrictHistory'
import { shortProgramYear } from '../utils/clubDistrictSpan'
import { getProgramYearForDate } from '../utils/programYear'
import { snapshotDateFromManifest, toSnapshotDate } from '../types/snapshotDate'
import { ClosedClubHistory } from '../components/clubs/ClosedClubHistory'

// ── Main Page ──────────────────────────────────────────────────────────────

const ClubDetailPage: React.FC = () => {
  const { districtId: urlDistrictId, clubId } = useParams<{
    districtId: string
    clubId: string
  }>()
  const navigate = useNavigate()
  const location = useLocation()

  // ── The district for the selected PY (#1804) ───────────────────────────
  // A club that moved district keeps one number, so a link can name a
  // district the club was not in for the year it asks about
  // (`/district/201/club/977?py=2024`: 977 was in District 01 then). The
  // page does not redirect — that loops with the PY selector. It shows the
  // right district's data under a banner; the breadcrumb follows the URL.
  // `districtId` below is the district whose data the page shows.
  //
  // The switch is latched per (URL district, club, selected PY) and made
  // whenever the history places the PY in another district (#2079: the
  // history wins). Only an explicit `?py=` or a URL district that cannot
  // answer (see `needsDistrictResolution`) waits for the history before the
  // hero; a normal visit reads it after first paint. A new
  // PY from the selector (or the back button) is a new key: the URL district
  // is tried again, and the banner goes when it is right.
  const { selectedProgramYear: urlProgramYear } = useUrlProgramYear()
  const resolutionKey = `${urlDistrictId}|${clubId}|${urlProgramYear.year}`
  const [resolvedDistrict, setResolvedDistrict] = useState<{
    key: string
    districtId: string
  } | null>(null)
  const districtId =
    resolvedDistrict?.key === resolutionKey
      ? resolvedDistrict.districtId
      : urlDistrictId
  const isShowingOtherDistrict = districtId !== urlDistrictId

  // #577 — Filter round-trip: when the user arrived from a filtered clubs
  // list, ClubsTable passed the prior search via navigation state. The
  // "Clubs" breadcrumb prefers it so going back restores their filters;
  // deep links without state fall back to the unfiltered clubs route.
  // #2646 — one parent for the back arrow, the breadcrumb and the bottom
  // link: the area/division page the user came from, else the clubs list.
  const parent = resolveClubParent(urlDistrictId ?? '', location.state)

  // PY selector state (#1302) — the page owns program year/date (R3). Previously
  // this read `?py=` and computed the effective PY/date inline with no selector
  // UI (users had to edit the URL / use back); the shared district-scoped hook
  // now packages that wiring AND feeds the DataControlsBar chip in the hero.
  const {
    selectedProgramYear,
    setSelectedProgramYear,
    selectedDate,
    setSelectedDate,
    availableProgramYears,
    availableDates,
    effectiveProgramYear,
    effectiveEndDate,
    hasValidDates,
    isDatesPending,
    latestSnapshotDate,
    isLatestSnapshot,
  } = useDistrictProgramYearControls(districtId, { selfHeal: false })

  // Fetch raw district statistics for per-goal DCP data (#242). Since #1901
  // it also feeds the hero's first paint (see `snapshotHeroClub`).
  // #1804 — an explicit `?py=` is decided before the hero: the club's
  // history shard (~12 KB) says which district holds that year, and the
  // snapshot read waits for it rather than reading the wrong district.
  // #2079 — the history wins even when the URL district has data for the
  // year: D201's 2026-06-30 file (the 2025-26 close, collected in July under
  // the new structure) lists club 977, but 2025-26 was District 01's.
  const hasExplicitPy = new URLSearchParams(location.search).has('py')
  const isPyDecidedByHistory = !isShowingOtherDistrict && hasExplicitPy
  const isPyMissingHere =
    isPyDecidedByHistory &&
    !isDatesPending &&
    !availableProgramYears.some(py => py.year === selectedProgramYear.year)
  const { history: pyHistory, isLoading: isLoadingPyHistory } =
    useClubDistrictHistoryEntry(clubId, isPyDecidedByHistory)
  const pyHistoryDistrict = districtForProgramYear(
    pyHistory,
    selectedProgramYear.label
  )
  const isHoldingForPy =
    isPyDecidedByHistory &&
    (isLoadingPyHistory ||
      (!!pyHistoryDistrict &&
        !sameDistrictId(pyHistoryDistrict, urlDistrictId ?? '')))
  const { data: districtStats, isLoading: isLoadingStats } =
    useDistrictStatistics(
      hasValidDates && !isHoldingForPy ? districtId || null : null,
      effectiveEndDate ?? undefined
    )

  // #1901 — hero first, analytics after. The analytics file is the whole
  // district's trends (~150 KB on the wire, 3.65 MB decoded); under applied
  // mobile throttling the h1 waited on it until ~6.7 s. The snapshot read
  // above is smaller, already needed, and carries the hero's fields, so the
  // analytics read starts only once that read has settled and its hero (or
  // the skeleton, when the club is not in the snapshot) has painted.
  const analyticsReady = useAfterPaint(
    hasValidDates && !isLoadingStats && !isHoldingForPy
  )

  // #1852 option C — reads that only feed the breadcrumb's district name and
  // the freshness pill wait for the same after-paint gate. Lighthouse's
  // Lantern charges every request that finishes before the LCP paint, and
  // `v1/rankings.json` + `v1/latest.json` used to land just before the h1.
  // Until they arrive the name falls back to `District <id>` and the pill to
  // the snapshot date, both states a slow network already reaches. A district
  // with no snapshot dates never paints a hero, so it does not wait.
  const isHeroPainted = analyticsReady || (!isDatesPending && !hasValidDates)

  // Freshness parity (#1321): the per-district snapshot carries no as-of date —
  // the old `districtStats.asOfDate` was a phantom, so this pill was permanently
  // blank. The shared hook owns the "is this really the latest?" rule.
  const { asOfDate: globalAsOfDate, isLatest: isLatestGlobal } =
    useGlobalFreshness({
      districtLatestSnapshotDate: latestSnapshotDate,
      isLatestSnapshot,
      enabled: isHeroPainted,
    })

  // Fetch district info
  const { data: districtsData } = useDistricts(undefined, {
    enabled: isHeroPainted,
  })
  // The URL's district: the breadcrumb and back links follow the URL (#1804).
  const selectedDistrict = districtsData?.districts?.find(
    d => d.id === urlDistrictId
  )
  const rawName = selectedDistrict?.name || urlDistrictId || ''
  const districtName = districtDisplayName(rawName)

  // Fetch district analytics to get this club's data
  const {
    data: analytics,
    isLoading: isLoadingAnalytics,
    isError,
    error,
    refetch,
  } = useDistrictAnalytics(
    hasValidDates && !isHoldingForPy ? districtId || null : null,
    effectiveProgramYear?.startDate,
    effectiveEndDate ?? undefined,
    { enabled: analyticsReady }
  )
  // Held counts as loading: the gate is part of the analytics read. A
  // settled read (data or error) is never "held".
  const isLoading =
    isLoadingAnalytics ||
    (hasValidDates && !analyticsReady && !analytics && !isError)

  // Find the club
  const club: ClubTrend | null = useMemo(() => {
    if (!analytics || !clubId) return null
    return analytics.allClubs.find(c => clubIdsMatch(c.clubId, clubId)) ?? null
  }, [analytics, clubId])

  // #1901 — the same club in the district snapshot's transformed `clubs[]`.
  // It carries the values analytics copies into ClubTrend (name, area,
  // division, charter date, meeting fields), so the hero can paint before
  // analytics arrives. The analytics-derived pills wait for analytics.
  const snapshotHeroClub: ClubHeroSource | null = useMemo(() => {
    if (!districtStats || !clubId) return null
    const raw = districtStats as unknown as Record<string, unknown>
    const statsData = (raw['data'] ?? raw) as Record<string, unknown>
    const clubs = statsData['clubs'] as ClubHeroSource[] | undefined
    if (!Array.isArray(clubs)) return null
    const found = clubs.find(c => clubIdsMatch(c.clubId, clubId))
    return found && typeof found.clubName === 'string' ? found : null
  }, [districtStats, clubId])

  // ── Moved-club lookup (#1441) ─────────────────────────────────────────────
  // The 2026-07-01 reformation moved clubs between districts, so every link
  // made before July points at a club's OLD district. `config/club-index.json`
  // maps every club to its CURRENT district and is rebuilt wholesale each
  // pipeline run; `ClubRedirectPage` already consumes it through this same
  // `fetchCdnClubIndex` helper and query key, so a warm cache is reused rather
  // than refetched. `enabled` keeps the happy path (club present in this
  // district) free of any extra CDN request.
  //
  // #1830 — the index is ~975 KB on the wire, so "the club is absent" must be
  // a SETTLED answer, not the absence of one: while the district's dates load,
  // the analytics query is disabled (no data, `isLoading` false), which used to
  // satisfy `!club && !isLoading` and pull the whole index on every cold visit.
  // Absent means: analytics loaded without the club, or the district has no
  // snapshot dates at all (analytics will never load).
  const isClubAbsentSettled =
    !club && (!!analytics || (!isDatesPending && !hasValidDates))

  // #1804 — when the URL district cannot answer for the selected PY (its
  // dates lack an explicit `?py=`, or its data lacks the club), the club's
  // history shard says which district held the club that year, and the page
  // latches onto it (see `resolvedDistrict`). #1843/#1805 — the same read
  // feeds the Lifecycle timeline and the hero's lineage chip; on a normal
  // visit it starts with the analytics read, after first paint (#1901), so it
  // never competes with the hero's reads, and the full render waits for it
  // (see `isHoldingForHistory`).
  const isClubAbsentHere =
    !isShowingOtherDistrict && isClubAbsentSettled && !isLoading && !isError
  const needsDistrictResolution = isPyMissingHere || isClubAbsentHere
  const { history: clubDistrictHistory, isLoading: isLoadingHistory } =
    useClubDistrictHistoryEntry(
      clubId,
      analyticsReady || needsDistrictResolution
    )
  // #2079 — whenever the history has arrived, its district for the PY wins
  // over the URL's, even when the URL district's data lists the club.
  const resolutionTarget = isShowingOtherDistrict
    ? null
    : districtForProgramYear(
        clubDistrictHistory ?? pyHistory,
        selectedProgramYear.label
      )
  const isTargetElsewhere =
    !!resolutionTarget && !sameDistrictId(resolutionTarget, urlDistrictId ?? '')
  // Latched while rendering (React's "adjust state on a change" pattern),
  // not in an effect: the next render already reads the right district.
  if (
    isTargetElsewhere &&
    resolutionTarget &&
    resolvedDistrict?.key !== resolutionKey
  ) {
    setResolvedDistrict({ key: resolutionKey, districtId: resolutionTarget })
  }
  const isResolvingDistrict =
    isHoldingForPy ||
    isTargetElsewhere ||
    (needsDistrictResolution && isLoadingHistory)

  // #3104 — a club the history says has closed (its last span ended) is in
  // no current file, so the page shows its last program year instead. The
  // date and program year come from the history's last sighting (R3: passed
  // to the view as props, not re-derived there).
  const closed =
    !club && clubDistrictHistory ? closedClubSummary(clubDistrictHistory) : null
  const closedLastSeen = closed ? toSnapshotDate(closed.lastSeen) : undefined
  const isClosedClub = !!closed && !!closedLastSeen

  // The current-district index, only when the history could not place the
  // club elsewhere for this year (#1804): it then says where the club is now.
  // #3104 — never for a closed club: the index is built from the newest
  // snapshot, so it cannot list one.
  const isClubIndexEnabled =
    !!clubId &&
    isClubAbsentHere &&
    !isLoadingHistory &&
    !isTargetElsewhere &&
    !isClosedClub
  const { data: clubIndex, isError: isClubIndexError } = useQuery({
    queryKey: ['club-index'],
    queryFn: fetchCdnClubIndex,
    staleTime: 15 * 60 * 1000,
    enabled: isClubIndexEnabled,
  })

  // Where the index says this club lives now — null unless the index both
  // knows the club AND places it in a DIFFERENT district than the URL claims.
  // Anything less (absent from the index, same district, fetch failed) stays
  // null so the cautious "may have been removed" copy survives: we only assert
  // a move the index actually substantiates.
  const movedTo = useMemo(() => {
    if (club || !clubId || !clubIndex) return null
    // Same lookup form ClubRedirectPage uses — now the shared, padding-
    // tolerant one (#1440, taking the one-line swap #1441 staged here). The
    // index is keyed by whichever club-id form the snapshot that generated it
    // stored, so an exact-key lookup would report "may have been removed" for
    // a club that did move and IS in the index, just under the other form.
    const entry = findClubEntry(clubIndex.clubs, clubId)
    if (!entry?.districtId || entry.districtId === urlDistrictId) return null
    return entry
  }, [club, clubId, clubIndex, urlDistrictId])
  // #1804 — the move's date, when the history can vouch for one.
  const movedToAfter = movedTo
    ? movedAfterDate(
        clubDistrictHistory,
        urlDistrictId ?? '',
        movedTo.districtId
      )
    : null

  const movedToName = useMemo(() => {
    if (!movedTo) return ''
    const match = districtsData?.districts?.find(
      d => d.id === movedTo.districtId
    )
    const raw = match?.name || movedTo.districtId
    return districtDisplayName(raw)
  }, [movedTo, districtsData])

  // Find matching raw CSV record for per-goal progress (#242)
  const clubRawRecord = useMemo(() => {
    if (!districtStats || !clubId) return null
    // CDN snapshot wraps actual statistics under 'data' key
    const raw = districtStats as unknown as Record<string, unknown>
    const statsData = raw['data'] as Record<string, unknown> | undefined
    const records = (statsData?.['clubPerformance'] ??
      raw['clubPerformance']) as
      Array<Record<string, string | number | null>> | undefined
    if (!records) return null
    return records.find(r => clubIdsMatch(r['Club Number'], clubId)) ?? null
  }, [districtStats, clubId])

  // #3448 — the whole district from the same snapshot, for the standing
  // card's Area, Division and District ranks.
  const standingSource = useMemo(() => {
    if (!districtStats) return null
    const raw = districtStats as unknown as Record<string, unknown>
    const statsData = (raw['data'] ?? raw) as Record<string, unknown>
    const clubs = statsData['clubs']
    if (!Array.isArray(clubs)) return null
    const rows = statsData['clubPerformance']
    return {
      clubs: clubs as StandingClub[],
      clubPerformance: (Array.isArray(rows) ? rows : []) as ScrapedRecord[],
    }
  }, [districtStats])

  // #1790 — the club's dashboard divisionPerformance row (round 1/2 visit
  // awards), from the same raw snapshot as clubRawRecord.
  const clubDivisionRecord = useMemo(() => {
    if (!districtStats || !clubId) return null
    const raw = districtStats as unknown as Record<string, unknown>
    const statsData = raw['data'] as Record<string, unknown> | undefined
    const records = (statsData?.['divisionPerformance'] ??
      raw['divisionPerformance']) as
      Array<Record<string, string | number | null>> | undefined
    return records?.find(r => clubIdsMatch(r['Club'], clubId)) ?? null
  }, [districtStats, clubId])

  // #3634 — the club's districtPerformance row (renewals paid this period).
  const clubDistrictRecord = useMemo(() => {
    if (!districtStats || !clubId) return null
    const raw = districtStats as unknown as Record<string, unknown>
    const statsData = raw['data'] as Record<string, unknown> | undefined
    const records = (statsData?.['districtPerformance'] ??
      raw['districtPerformance']) as
      Array<Record<string, string | number | null>> | undefined
    return records?.find(r => clubIdsMatch(r['Club'], clubId)) ?? null
  }, [districtStats, clubId])

  // The program year the page is showing — the authority for which
  // recognition rungs existed (#1406). Resolved before the projection memo
  // because that memo now depends on it.
  const programYear = effectiveProgramYear ?? selectedProgramYear

  // #1790 — this club's slice of the education ledger for the page's date.
  const educationSummary = useMemo(
    () => summarizeClubEducation(analytics?.districtReports, clubId ?? ''),
    [analytics, clubId]
  )

  // #1790 — compliance rows and coach, against the page's PY and pinned
  // date (R3) so a historical date shows what was true then.
  const complianceRows = useMemo(
    () =>
      summarizeClubCompliance({
        reports: analytics?.districtReports,
        clubId: clubId ?? '',
        divisionRecord: clubDivisionRecord,
        clubRecord: clubRawRecord,
        districtRecord: clubDistrictRecord,
        charterDate: club?.charterDate,
        programYear: programYear.label,
        snapshotDate: effectiveEndDate ?? programYear.endDate,
      }),
    [
      analytics,
      clubId,
      clubDivisionRecord,
      clubRawRecord,
      clubDistrictRecord,
      club,
      programYear,
      effectiveEndDate,
    ]
  )
  const coachSummary = useMemo(
    () => summarizeClubCoach(analytics?.districtReports, clubId ?? ''),
    [analytics, clubId]
  )

  // #1843 — Lifecycle timeline: charter (snapshot), district spans (the
  // club-district-history shard read above) and, only for a club the
  // dashboard lists as Suspended, its `Susp` date from the page date's
  // suspended-clubs.json (#1953, R3), read once the club's analytics lands.
  // #1805 — "District 201 (District 1 until June 2026)".
  const lineage = useMemo(
    () => buildClubLineage(clubDistrictHistory, districtId),
    [clubDistrictHistory, districtId]
  )
  const isSuspended = club?.clubStatus === 'Suspended'
  const { clubs: suspendedClubs, isLoading: isLoadingSuspended } =
    useSuspendedClubs(
      districtId,
      isSuspended || isClosedClub ? (effectiveEndDate ?? undefined) : undefined
    )
  // #3117 — a club suspended on the first day of the program year is in no
  // current file and its history ended on June 30, so it looks closed. On
  // the district's suspended list it has not closed: it can reinstate.
  const closedSuspendDate = isClosedClub
    ? (suspendedClubs?.find(s => clubIdsMatch(s.clubNumber, clubId ?? ''))
        ?.suspendDate ?? null)
    : null
  // #3111 (draft) — the five-period reinstate window, from the page date's
  // reinstatable-clubs.json (R3). Read only for a suspended club, like the
  // suspended list, or a closed one (#3104), in the district it was last in.
  // A closed club's page has no date picker, so the list is read at the
  // newest global date: a retired district's own dates stop at its last
  // close, which has no list (ClubDetailPage.closedClub.test, "reads the
  // list at the newest global date").
  const { data: manifest } = useQuery({
    ...manifestQueryOptions(),
    enabled: isClosedClub,
  })
  const wantsReinstate = isSuspended || isClosedClub
  const reinstateDate = isClosedClub
    ? snapshotDateFromManifest(manifest)
    : (effectiveEndDate ?? undefined)
  const { clubs: reinstatableClubs, isLoading: isLoadingReinstatable } =
    useReinstatableClubs(
      isClosedClub && closed ? closed.lastDistrictId : districtId,
      wantsReinstate ? reinstateDate : undefined
    )
  const reinstateClubId = club?.clubId ?? (isClosedClub ? clubId : undefined)
  const reinstatable = reinstateClubId
    ? reinstatableClubs?.find(r => clubIdsMatch(r.clubNumber, reinstateClubId))
    : undefined
  // #2169 — where our records start for the club's district: the earliest
  // date of the per-district snapshot index (the same shared index entry the
  // page's PY controls read, so no extra fetch). The district is the first
  // one the history saw the club in, else the page's.
  const recordsDistrictId =
    clubDistrictHistory?.spans[0]?.districtId ?? districtId
  const { data: recordsDates, isPending: isLoadingRecordsDates } =
    useDistrictCachedDates(recordsDistrictId || null, !!club)
  const recordsStartDate = recordsDates?.dateRange?.startDate ?? null
  const lifecycle = useMemo(() => {
    if (!club || isLoadingHistory) return null
    if (isSuspended && isLoadingSuspended) return null
    if (recordsDistrictId && isLoadingRecordsDates) return null
    const suspendDate =
      suspendedClubs?.find(s => clubIdsMatch(s.clubNumber, club.clubId))
        ?.suspendDate ?? null
    return buildClubLifecycle({
      charterDate: club.charterDate,
      history: clubDistrictHistory,
      suspendDate,
      recordsStartDate,
    })
  }, [
    club,
    isLoadingHistory,
    clubDistrictHistory,
    isSuspended,
    isLoadingSuspended,
    suspendedClubs,
    recordsDistrictId,
    isLoadingRecordsDates,
    recordsStartDate,
  ])

  // Compute DCP projection
  const projection: ClubDCPProjection | null = useMemo(() => {
    if (!club) return null
    return calculateClubProjection(club, programYear.label)
  }, [club, programYear])

  // Close-to-Distinguished banner gate (#620, #903). Uses the ONE shared
  // canonical predicate (closeToDistinguished.ts) — NotDistinguished, members
  // gap <= 3, goals >= 3, CSP submitted-or-unknown — so this banner and the
  // clubs-table preset can never diverge. The encouragement copy below is
  // derived locally from the projection's already-floored gap.
  const isCloseBanner = useMemo(
    () =>
      !!club &&
      !!projection &&
      isCloseToDistinguished({
        projection,
        cspSubmitted: club.cspSubmitted,
      }),
    [club, projection]
  )
  const closeBannerCopy = useMemo(() => {
    if (!projection) return ''
    const { members, goals } = projection.gapToDistinguished
    const parts: string[] = []
    if (members > 0)
      parts.push(`${members} more member${members > 1 ? 's' : ''}`)
    if (goals > 0) parts.push(`${goals} more DCP goal${goals > 1 ? 's' : ''}`)
    return parts.length > 0
      ? `Just ${parts.join(' and ')} to reach Distinguished.`
      : 'On track for Distinguished — finish strong!'
  }, [projection])

  // Filter trends by program year (resolved above, with the projection).
  const filteredMembershipTrend = useMemo(() => {
    if (!club) return []
    return club.membershipTrend.filter(
      p => p.date >= programYear.startDate && p.date <= programYear.endDate
    )
  }, [club, programYear])

  const filteredDcpGoalsTrend = useMemo(() => {
    if (!club) return []
    return club.dcpGoalsTrend.filter(
      p => p.date >= programYear.startDate && p.date <= programYear.endDate
    )
  }, [club, programYear])

  // Goal Achievement Timeline rows (#621). Built from the PY-filtered trend so
  // nearest-prior fallback stays within the selected program year. As-of date =
  // the effective end date (most recent snapshot in the PY), falling back to
  // the PY end if dates haven't resolved yet.
  const goalTimelineRows = useClubGoalTimeline(
    filteredDcpGoalsTrend,
    programYear,
    effectiveEndDate ?? programYear.endDate
  )

  // Compute stats
  const baseMembership =
    club?.membershipBase ??
    (filteredMembershipTrend.length > 0
      ? (filteredMembershipTrend[0]?.count ?? 0)
      : 0)
  const latestMembership =
    filteredMembershipTrend.length > 0
      ? (filteredMembershipTrend[filteredMembershipTrend.length - 1]?.count ??
        0)
      : 0
  const membershipChange = latestMembership - baseMembership
  // What the change is measured against (#2712): TI's base when the club has
  // one; otherwise the first snapshot we hold, named by its own date.
  const firstSnapshotDate = filteredMembershipTrend[0]?.date
  const membershipBasis =
    club?.membershipBase == null && firstSnapshotDate
      ? sinceSnapshotBasis(formatShortDate(firstSnapshotDate))
      : PROGRAM_YEAR_START_BASIS
  const latestDcpGoals =
    filteredDcpGoalsTrend.length > 0
      ? (filteredDcpGoalsTrend[filteredDcpGoalsTrend.length - 1]
          ?.goalsAchieved ?? 0)
      : 0

  const membershipChangePct =
    baseMembership > 0 ? (membershipChange / baseMembership) * 100 : null

  // #875 (epic #876, CC-3): collapsed-mobile sparkline series for the
  // membership trend — the same counts the hand-rolled .mem-chart plots.
  const membershipSparkline = useMemo(
    () => filteredMembershipTrend.map(p => p.count),
    [filteredMembershipTrend]
  )

  // The shared PY spelling ("PY 2025–26") for the panel meta (#2648).
  const programYearLabelDisplay = formatPY(programYear.label)

  // Per-route title (#780): club + district, falling back to the branded
  // default while the club is still loading or absent.
  useDocumentTitle(
    club
      ? `${club.clubName} — ${districtName}`
      : isClosedClub && clubDistrictHistory
        ? `${clubDistrictHistory.name} — ${districtName}`
        : null
  )

  // #1804 — the banner when the page shows another district's data than
  // its URL names (the breadcrumb keeps following the URL).
  const districtNotice = useMemo(
    () =>
      isShowingOtherDistrict
        ? clubDistrictNotice(clubDistrictHistory, {
            urlDistrictId: urlDistrictId ?? '',
            shownDistrictId: districtId ?? '',
            programYearLabel: programYear.label,
          })
        : null,
    [
      isShowingOtherDistrict,
      clubDistrictHistory,
      urlDistrictId,
      districtId,
      programYear.label,
    ]
  )

  // The page top: context bar, breadcrumb and hero. Shared by the full
  // render and the hero-first render (#1901), so the h1 and everything
  // above it keep one geometry while analytics loads in behind them.
  const renderTop = (
    heroClub: ClubHeroSource,
    statusPills?: React.ReactNode,
    heroLineage?: ClubLineage | null
  ) => (
    <>
      {/* Phone context bar (#1831, review §6.3): below 768 it replaces the
          breadcrumb and the hero's PY/date chips (no top padding there, so
          it sits under the top bar); the hero stays as the page content.
          PY/date are this page's own state (R3). */}
      <ContextBar
        title={heroClub.clubName}
        back={parent}
        programYear={effectiveProgramYear ?? selectedProgramYear}
        date={effectiveEndDate ?? latestSnapshotDate}
        controls={
          <ContextSheetControls
            availableProgramYears={availableProgramYears}
            selectedProgramYear={effectiveProgramYear ?? selectedProgramYear}
            onProgramYearChange={setSelectedProgramYear}
            availableDates={availableDates}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
            freshness={formatFreshnessLine({
              asOfDate: globalAsOfDate,
              snapshotDate: effectiveEndDate ?? latestSnapshotDate,
              isLatest: isLatestGlobal,
            })}
          />
        }
        about="This club's membership, DCP goals, recognition and education for the selected program year."
        trail={[
          { label: 'Districts', to: '/' },
          { label: districtName, to: `/district/${urlDistrictId}` },
          parent,
          { label: heroClub.clubName },
        ]}
      />
      {/* Breadcrumbs (#577) — leading 'Home' crumb removed per #442
          (the AppShell's 'Districts' active nav is the top-level
          signal). Trail: District › <parent> › <club>, the parent being
          the Clubs list (restoring the user's filters) or the area they
          came from (#2646). */}
      <SubpageBreadcrumb
        crumbs={[
          { label: districtName, to: `/district/${urlDistrictId}` },
          parent,
          { label: heroClub.clubName },
        ]}
      />

      {districtNotice && (
        <ClubDistrictBanner
          notice={districtNotice}
          openTo={`/district/${districtId}/club/${clubId}${location.search}`}
        />
      )}

      <ClubHero
        clubId={clubId ?? ''}
        districtId={districtId}
        club={heroClub}
        statusPills={statusPills}
        lineage={heroLineage}
        controls={
          <DataControlsBar
            latestSnapshotDate={effectiveEndDate ?? latestSnapshotDate}
            asOfDate={globalAsOfDate}
            isLatest={isLatestGlobal}
            availableProgramYears={availableProgramYears}
            // Show the DERIVED (healed) year so the chip is honest even
            // when `?py=` names a year without data. selfHeal is off here
            // to protect the #577 navigation state.
            selectedProgramYear={effectiveProgramYear ?? selectedProgramYear}
            onProgramYearChange={setSelectedProgramYear}
            availableDates={availableDates}
            selectedDate={selectedDate}
            onDateChange={setSelectedDate}
          />
        }
      />
    </>
  )

  // ── Loading state ────────────────────────────────────────────────────────

  // #1901 — hero first: the snapshot's hero while analytics loads behind it.
  // The same element tree as the full render down to the hero (ErrorBoundary
  // included), so React keeps the hero's DOM when analytics lands and nothing
  // above the fold moves. The tree differs from the plain skeleton below, so
  // that skeleton's nodes are replaced rather than pushed down (no CLS).
  // #1804 — while the history decides which district holds the selected PY,
  // the plain skeleton: neither district's figures are claimed yet.
  if (isResolvingDistrict) {
    return (
      <div className="min-h-screen" aria-busy="true">
        <div className="container mx-auto px-4 py-8">
          <LoadingSkeleton variant="card" />
          <div className="mt-6">
            <LoadingSkeleton variant="chart" height="400px" />
          </div>
        </div>
      </div>
    )
  }

  // #1805 — the full render also waits for the club's history shard, so the
  // hero's lineage chip lands in the same commit as the analytics panels
  // instead of pushing painted content down on its own. The shard is ~12 KB
  // and starts with the ~150 KB analytics read, so this rarely waits.
  const isHoldingForHistory = !!club && isLoadingHistory
  // #3108 — likewise for a suspended club's list: it dates the hero's
  // "Suspended since …" chip. Shown without it, the chip grew by the date
  // a moment later and, at 375px, wrapped the pills onto a second row,
  // pushing the stat strip down (CLS 0.134).
  const isHoldingForSuspended = isSuspended && isLoadingSuspended
  // The reinstate window panel sits above the stat strip and is built from
  // the reinstatable list, which is read after the club is known to be
  // suspended. Landing later, it pushed the strip and trend grid down (CLS
  // 0.42 at 375px). Enforced by ClubDetailPage.reinstateHold.test.tsx.
  const isHoldingForReinstatable = isSuspended && isLoadingReinstatable
  if (
    (isLoading ||
      isHoldingForHistory ||
      isHoldingForSuspended ||
      isHoldingForReinstatable) &&
    snapshotHeroClub
  ) {
    return (
      <ErrorBoundary>
        <div className="min-h-screen" aria-busy="true">
          <div className="mx-auto max-w-[1280px] px-4 pb-4 sm:px-6 sm:pb-6 md:pt-6 [--context-bar-bleed:16px] sm:[--context-bar-bleed:24px]">
            {renderTop(snapshotHeroClub)}
            <div className="mt-6">
              <LoadingSkeleton variant="chart" height="400px" />
            </div>
          </div>
        </div>
      </ErrorBoundary>
    )
  }

  if (isLoading) {
    return (
      <div className="min-h-screen">
        <div className="container mx-auto px-4 py-8">
          <LoadingSkeleton variant="card" />
          <div className="mt-6">
            <LoadingSkeleton variant="chart" height="400px" />
          </div>
        </div>
      </div>
    )
  }

  // ── Fetch error ──────────────────────────────────────────────────────────
  // #1104 — a transient CDN/analytics fetch reject must surface a distinct,
  // retryable error state. Checked BEFORE the not-found branch below, because
  // on error `analytics` is undefined and `club` is null too — without this
  // gate the page would falsely claim "Club Not Found" (that the club was
  // removed) for what is really a network failure. Same outer wrapper geometry
  // as the loading / not-found states so the error path adds no layout shift
  // (L125).

  if (isError) {
    return (
      <div className="min-h-screen">
        <div className="container mx-auto px-4 py-8">
          <ErrorDisplay
            error={error ?? 'Failed to load club data'}
            title="Failed to Load Club"
            onRetry={() => {
              refetch()
            }}
            showDetails={true}
          />
        </div>
      </div>
    )
  }

  // ── Club absent from this district ───────────────────────────────────────
  // #1441 — three distinct outcomes, and the copy must not overreach past what
  // the club index actually substantiates:
  //   1. index still in flight  → say nothing yet (a "removed" flash would be
  //      a claim we are about to contradict)
  //   2. index places the club elsewhere → it MOVED; name the district and
  //      offer the link
  //   3. anything else (absent from the index, index unreachable, index agrees
  //      with this district) → the pre-existing cautious copy

  // #3104 — a closed club: its last program year, under the URL's chrome.
  if (
    !club &&
    isClubAbsentHere &&
    closed &&
    closedLastSeen &&
    clubDistrictHistory
  ) {
    // A link can name a district the club was never last in: one REPLACE
    // to its last district, so the breadcrumb, title and hero agree and
    // the back button skips the wrong URL.
    if (!sameDistrictId(closed.lastDistrictId, urlDistrictId ?? '')) {
      return (
        <Navigate
          replace
          to={`/district/${closed.lastDistrictId}/club/${clubId}`}
        />
      )
    }
    // #3117 — hold until the suspended list says whether it has closed.
    if (isLoadingSuspended) {
      return (
        <div className="min-h-screen" aria-busy="true">
          <div className="container mx-auto px-4 py-8">
            <LoadingSkeleton variant="card" />
          </div>
        </div>
      )
    }
    const name = clubDistrictHistory.name
    return (
      <ErrorBoundary>
        <div className="min-h-screen">
          <div className="mx-auto max-w-[1280px] px-4 pb-4 sm:px-6 sm:pb-6 md:pt-6 [--context-bar-bleed:16px] sm:[--context-bar-bleed:24px]">
            <ContextBar
              title={name}
              back={parent}
              about={
                // #3126 — the "start of the program year" sentence only for
                // a July 1 suspension; the list holds any date in the year.
                closedSuspendDate === programYear.startDate
                  ? `This club was suspended at the start of the program year, so the page shows its ${shortProgramYear(getProgramYearForDate(closedLastSeen).label)} numbers.`
                  : closedSuspendDate
                    ? "The page shows its last program year on Toastmasters' list."
                    : "This club has closed. The page shows its last program year on Toastmasters' list."
              }
              trail={[
                { label: 'Districts', to: '/' },
                { label: districtName, to: `/district/${urlDistrictId}` },
                parent,
                { label: name },
              ]}
            />
            <SubpageBreadcrumb
              crumbs={[
                { label: districtName, to: `/district/${urlDistrictId}` },
                parent,
                { label: name },
              ]}
            />
            <ClosedClubHistory
              clubId={clubId ?? ''}
              history={clubDistrictHistory}
              districtId={closed.lastDistrictId}
              lastSeenDate={closedLastSeen}
              programYear={getProgramYearForDate(closedLastSeen)}
              suspendDate={closedSuspendDate}
              reinstatable={reinstatable}
            />
            <ClubMemberDataNote />
            <Link
              to={parent.to}
              className="club-back-link"
              data-testid="club-back-link"
            >
              <svg
                className="club-back-link__icon"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M10 13L5 8l5-5"
                />
              </svg>
              Back to {parent.label}
            </Link>
          </div>
        </div>
      </ErrorBoundary>
    )
  }

  // Unresolved = enabled, but neither settled to data nor to an error yet.
  // Deliberately NOT `isFetching`: on the render where `enabled` flips true the
  // query is still 'idle', which would leak one frame of "may have been
  // removed" before the lookup even starts.
  // #1804 — on another district's data the index is not read (the history
  // already placed the club); a district whose dates are still loading has
  // not answered yet either.
  const isClubIndexUnresolved =
    !!clubId &&
    (isDatesPending ||
      (!isShowingOtherDistrict && !clubIndex && !isClubIndexError))

  if (!club && isClubIndexUnresolved) {
    return (
      <div className="min-h-screen">
        <div className="container mx-auto px-4 py-8">
          <LoadingSkeleton variant="card" />
        </div>
      </div>
    )
  }

  if (!club && movedTo) {
    // The index is a CURRENT mapping, so the destination link deliberately
    // drops the `?py=` this URL may carry: the club was genuinely in this
    // district for older program years, and forwarding that year would land
    // the visitor on a second dead end.
    return (
      <div className="min-h-screen">
        <div className="container mx-auto px-4 py-8">
          <EmptyState
            title="Club Moved Districts"
            message={clubMovedMessage({
              club: movedTo.clubName || `Club ${clubId}`,
              fromId: urlDistrictId ?? '',
              fromName: districtName,
              toId: movedTo.districtId,
              toName: movedToName,
              after: movedToAfter,
            })}
            icon="search"
            action={{
              label: viewClubIn(movedTo.districtId, movedToName),
              onClick: () =>
                navigate(`/district/${movedTo.districtId}/club/${clubId}`),
            }}
          />
        </div>
      </div>
    )
  }

  if (!club) {
    return (
      <NotFoundPanel
        heading={clubNotInDistrict(
          `Club ${clubId}`,
          urlDistrictId ?? '',
          districtName
        )}
        message="The club may have been removed or moved, or the number in the link may be wrong. Search for the club by name or number."
        suggestionsLead={`Go to ${districtName}:`}
        suggestions={[
          {
            label: `${districtName} clubs`,
            to: `/district/${urlDistrictId}/clubs`,
          },
          {
            label: `${districtName} overview`,
            to: `/district/${urlDistrictId}`,
          },
        ]}
      />
    )
  }

  // ── Render ───────────────────────────────────────────────────────────────

  // #1843 — the where-it-meets fields the rows and the mini-map reuse (the
  // one builder that drops email, phone and meeting links).
  const heroMeetingInfo = buildClubMeetingInfo(club)

  return (
    <ErrorBoundary>
      <div className="min-h-screen">
        {/* #618 — page container locked to the reference 1280px max-width
            with 24px padding (16px ≤640px), replacing Tailwind's `container`
            (which widens to 1536px at 2xl). */}
        <div className="mx-auto max-w-[1280px] px-4 pb-4 sm:px-6 sm:pb-6 md:pt-6 [--context-bar-bleed:16px] sm:[--context-bar-bleed:24px]">
          {renderTop(
            club,
            <ClubHeroStatusChips
              status={club.currentStatus}
              distinguishedLevel={club.distinguishedLevel}
              clubStatus={club.clubStatus}
              statusSince={
                lifecycle?.events.find(e => e.kind === 'suspended')?.when
              }
              provisionalFacts={
                isProvisionallyDistinguished(club)
                  ? getProvisionalTooltip(club, programYear.label)
                  : undefined
              }
            />,
            lineage
          )}

          {/* #3111 (draft) — what's next for a suspended club: how long it
              has to reinstate. Nothing without a period. */}
          <ClubReinstateWindow club={reinstatable} />

          {/* Stat strip (#618; #1843 review §6.3) — 2×2 at 375, 4×2 from
              768; the cells past the first four fold behind `?stats=1` on
              phones. Awards and Coach (#1790) are read from the Education
              and Compliance panels directly below, not repeated here. */}
          <ClubStatStrip
            stats={[
              { label: 'Base', value: baseMembership },
              { label: 'Current', value: latestMembership },
              {
                label: `Change ${membershipBasis}`,
                value: signedDelta(membershipChange),
                valClass:
                  membershipChange > 0
                    ? 'pos'
                    : membershipChange < 0
                      ? 'neg'
                      : '',
              },
              { label: 'DCP Goals', value: `${latestDcpGoals}/10` },
              {
                label: 'Oct Renewals',
                value: club.octoberRenewals ?? '—',
                valClass: club.octoberRenewals === undefined ? 'muted' : '',
              },
              {
                label: 'Apr Renewals',
                value: club.aprilRenewals ?? '—',
                valClass: club.aprilRenewals === undefined ? 'muted' : '',
              },
              {
                label: 'New Members',
                value: club.newMembers ?? '—',
                valClass: club.newMembers === undefined ? 'muted' : '',
              },
              {
                label: 'CSP',
                value:
                  club.cspSubmitted === undefined
                    ? '—'
                    : club.cspSubmitted
                      ? '✓'
                      : '✗',
                valClass:
                  club.cspSubmitted === undefined
                    ? 'muted'
                    : club.cspSubmitted
                      ? 'tick'
                      : 'cross',
                title:
                  club.cspSubmitted === undefined
                    ? 'CSP data not available for this program year'
                    : club.cspSubmitted
                      ? 'Club Success Plan submitted'
                      : 'Club Success Plan not submitted — required for Distinguished',
              },
            ]}
          />

          {/* 2/3 + 1/3 row — Membership Trend + DCP Status (#619), pixel-mapped
              to club-reference.html. The chart is hand-rolled SVG (not Recharts):
              it already nails the program-year-day x-axis, and CSS-classed
              stroke/area/dot make the dark-mode swap a pure CSS override (R10). */}
          <div className="club-trend-grid">
            {/* Membership Trend (2/3) */}
            <section className="club-panel">
              <div className="club-panel__head">
                <h2>
                  <svg
                    className="club-panel__ico"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.6}
                    aria-hidden="true"
                  >
                    <path d="M2 13l3-4 3 2 6-7" />
                    <path d="M10 4h3v3" />
                  </svg>
                  Membership Trend
                </h2>
                <span className="club-panel__meta">
                  {programYearLabelDisplay} · {filteredMembershipTrend.length}{' '}
                  data point
                  {filteredMembershipTrend.length === 1 ? '' : 's'}
                </span>
              </div>
              <div className="club-panel__body">
                {filteredMembershipTrend.length > 0 ? (
                  <ChartSparklineExpand
                    urlId="membership"
                    title="Membership Trend"
                    sparklineData={membershipSparkline}
                    headline={
                      <MembershipHeadline
                        latest={latestMembership}
                        change={membershipChange}
                        basis={membershipBasis}
                      />
                    }
                  >
                    <>
                      <div className="chart-stats">
                        <div className="chart-stats__row">
                          <span className="chart-stats__label">Base</span>
                          <span className="chart-stats__val">
                            {baseMembership}
                          </span>
                        </div>
                        <div className="chart-stats__row">
                          <span className="chart-stats__label">Current</span>
                          <span className="chart-stats__val">
                            {latestMembership}
                          </span>
                        </div>
                        <div className="chart-stats__row">
                          <span className="chart-stats__label">
                            Change {membershipBasis}
                          </span>
                          <span
                            className={
                              'chart-stats__val' +
                              (membershipChange > 0
                                ? ' chart-stats__val--pos'
                                : membershipChange < 0
                                  ? ' chart-stats__val--neg'
                                  : '')
                            }
                          >
                            {signedDelta(membershipChange)}
                            {membershipChangePct !== null &&
                              ` (${signedPercent(membershipChangePct)})`}
                          </span>
                        </div>
                      </div>

                      {/* Prior program years load only where this mounts. */}
                      <ClubMembershipTrend
                        districtId={districtId ?? ''}
                        clubId={clubId ?? club.clubId}
                        current={filteredMembershipTrend}
                        programYearLabel={programYear.label}
                      />
                    </>
                  </ChartSparklineExpand>
                ) : (
                  <EmptyState
                    title="No Membership Data"
                    message="No membership trend data available for this program year."
                    icon="data"
                  />
                )}
              </div>
            </section>

            {/* DCP Status (1/3) */}
            {projection && (
              <DCPProjectionCard
                projection={projection}
                healthStatus={club.currentStatus}
                isProvisional={isProvisionallyDistinguished(club)}
                confirmedLevel={getConfirmedLevel(club, programYear.label)}
                programYear={programYear.label}
                suspended={isSuspended}
              />
            )}
          </div>

          {/* #1783 — §3.2 panel slot: the club's own panels render here,
              between the trend row and the callouts. #1790 — Education from
              the reports ledger the analytics hook already fetched for the
              page's date (R3); always rendered, so the loaded page never
              shifts when the sidecar is absent ("not available" copy).
              Compliance (#1790) sits beside it from 768px. */}
          <div className="club-panels-grid">
            <ClubEducationPanel
              summary={educationSummary}
              programYearLabel={programYear.label}
            />
            <ClubCompliancePanel rows={complianceRows} coach={coachSummary} />
            <ClubLifecyclePanel lifecycle={lifecycle} isLoading={!lifecycle} />
          </div>

          {/* #2430 — what happened to this club, and when: one dated line per
              What Changed event over the last 90 days, then the history. */}
          <ClubRecentChanges
            districtId={districtId}
            clubId={clubId}
            asOfDate={effectiveEndDate}
            heroPainted={isHeroPainted}
          />

          {/* Risk Factors */}
          <ClubRiskFactors factors={club.riskFactors} />

          {/* Close-to-Distinguished call-out (#366, #433; repositioned #620).
              club-reference.html places it directly below the 2/3 + 1/3 trend
              row and above the DCP Goals panel — moved here from above the
              stats grid. Show/hide is now gated by the shared canonical
              isCloseToDistinguished predicate (#903) so this banner and the
              clubs-table preset agree by construction; the copy is derived
              locally from the projection's gap. */}
          {isCloseBanner && (
            <section
              role="region"
              aria-labelledby="close-to-distinguished-heading"
              className="club-close-to-distinguished"
            >
              <span
                aria-hidden="true"
                className="club-close-to-distinguished__icon"
              >
                ★
              </span>
              <div className="club-close-to-distinguished__body">
                <h2
                  id="close-to-distinguished-heading"
                  className="club-close-to-distinguished__title"
                >
                  Close to Distinguished
                </h2>
                <p className="club-close-to-distinguished__copy">
                  {closeBannerCopy}
                </p>
              </div>
            </section>
          )}

          {/* DCP Goals Progress panel (#620 + #621) — pixel-mapped to
              club-reference.html: a current-progress bar, the Goal Achievement
              Timeline (#621), then a flat per-goal status grid. The bar + meta
              use the authoritative trend count (always present); the per-goal
              grid uses the raw clubPerformance record; the timeline rows are
              computed from the PY-filtered trend (R3 — passed in, not
              re-derived in the child). */}
          <ClubDCPGoalsPanel
            goalsAchieved={latestDcpGoals}
            clubRecord={clubRawRecord}
            isLoading={isLoadingStats}
            timelineRows={goalTimelineRows}
          />

          {/* Worldwide standing (#1556) — cohort percentile for any club; a
              rank only when the club has reached a tier. #1783 moved it below
              the DCP goals grid per the §3.2 layout: the club's own numbers
              first, the worldwide comparison last. The mini-map (#1843)
              follows it. */}
          {/* Worldwide standing (#1556): the race artifact for the SAME pinned
              date this page reads (Lesson 59); absent artifact → the card says
              no comparison is available (#3448), never an error. #1843 — its read waits for the after-paint gate;
              #2759 — and for the slot to come near the viewport. */}
          {/* #3448 — Area, Division, District and worldwide standing on
              membership kept, net growth and Level awards, from the same
              snapshot and pinned date; just above the worldwide card. */}
          {standingSource && (
            <LazyClubStanding
              date={effectiveEndDate ?? undefined}
              enabled={analyticsReady}
              clubId={club.clubId}
              districtLabel={districtDisplayName(districtId ?? '')}
              clubs={standingSource.clubs}
              clubPerformance={standingSource.clubPerformance}
            />
          )}
          <LazyWorldwideStanding
            date={effectiveEndDate ?? undefined}
            enabled={analyticsReady}
            clubId={club.clubId}
            goalsMet={
              club.dcpGoalsTrend[club.dcpGoalsTrend.length - 1]
                ?.goalsAchieved ?? 0
            }
            members={latestMembership}
            reserveReachedLine={club.distinguishedLevel !== 'NotDistinguished'}
          />

          {/* #1843 — "View multi-year history" leaves the phone hero and
              becomes a row here (review §6.3); ≥768 keeps the hero link and
              hides this list (CSS). */}
          <div className="club-more">
            <MobileRowList
              label="More about this club"
              rows={[
                {
                  id: 'history',
                  to: `/district/${districtId}/club/${clubId}/history`,
                  title: 'Multi-year history',
                  meta: 'Every program year for this club',
                },
                {
                  id: 'last-year',
                  to: `/district/${districtId}/club/${clubId}/last-year${location.search}`,
                  title: 'This year and last year',
                  meta: 'Your next step, against the same month last year',
                },
                // The phone hero keeps "Contact on toastmasters.org" only;
                // the club's own site is a row here. Same filtered URL as
                // the hero (never a meeting link, #1879).
                ...(heroMeetingInfo?.websiteUrl
                  ? [
                      {
                        id: 'website',
                        to: heroMeetingInfo.websiteUrl,
                        title: 'Club website',
                        meta: new URL(heroMeetingInfo.websiteUrl).hostname,
                        external: true,
                      },
                    ]
                  : []),
              ]}
            />
          </div>

          {/* #1843 / #2162 — Location mini-map: an inline SVG from the
              coordinates analytics already carries, replaced by real tiles
              once the card nears the viewport after the hero painted,
              linking to the district club map with this club selected. */}
          <ClubMiniMap
            heroPainted={isHeroPainted}
            districtId={districtId ?? ''}
            clubId={clubId ?? club.clubId}
            clubName={club.clubName}
            clubs={analytics?.allClubs ?? []}
            place={heroMeetingInfo?.place}
            placeNote={heroMeetingInfo?.placeNote}
            meetsOnline={club.meetsOnline === true}
            when={meetingWhen(club)}
          />

          {/* #2302 — why member-level data isn't on this page. */}
          <ClubMemberDataNote />

          {/* Bottom back-link (#618) — the redesign reintroduces a footer
              back affordance as an anchor (reference `.back-link` <a>), so a
              user who has scrolled the full page can return without scrolling
              back up to the breadcrumb. #577 removed the old *button*; this is
              a single styled link, not a duplicate button. */}
          <Link
            to={parent.to}
            className="club-back-link"
            data-testid="club-back-link"
          >
            <svg
              className="club-back-link__icon"
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M10 13L5 8l5-5"
              />
            </svg>
            Back to {parent.label}
          </Link>
        </div>
      </div>
    </ErrorBoundary>
  )
}

export default ClubDetailPage
