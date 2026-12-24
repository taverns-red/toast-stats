import { districtDisplayName } from '@taverns-red/shared-contracts'
import React, { useMemo, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { useDistricts } from '../hooks/useDistricts'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { useDistrictCachedDates } from '../hooks/useDistrictData'
import {
  RevisionUnavailableError,
  previousRecordedDate,
  useSnapshotDiff,
  type SnapshotDiffView,
} from '../hooks/useSnapshotDiff'
import { useUrlDatePair } from '../hooks/useUrlDatePair'
import { useRevisionPoints } from '../hooks/useRevisionPoints'
import { useUrlStringSet } from '../hooks/useUrlStringSet'
import { useUrlState } from '../hooks/useUrlState'
import { useTransferCounterparts } from '../hooks/useTransferCounterparts'
import { useDistrictRanking } from '../hooks/useDistrictRanking'
import { useDistinguishedCountsAt } from '../hooks/useDistinguishedCountsAt'
import { resolveDistinguishedCounts } from '../utils/distinguishedCounts'
import { DistrictSectionIntro } from '../components/DistrictSectionIntro'
import { DistrictSubnav } from '../components/DistrictSubnav'
import { HowToVideosLink, WatchHowLink } from '../components/WatchHowLink'
import { ContextBar } from '../components/ContextBar'
import { DatePairPicker } from '../components/DatePairPicker'
import { DatePairPresetChips } from '../components/DatePairPresetChips'
import { KpiDeltaCard } from '../components/KpiDeltaCard'
import {
  DistinguishedBasisNote,
  ProvisionalWord,
} from '../components/DistinguishedCount'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import ErrorBoundary from '../components/ErrorBoundary'
import { ErrorDisplay } from '../components/ErrorDisplay'
import { ChangeGroup } from '../components/ChangeGroup'
import { ExportButton } from '../components/ExportButton'
import { exportSnapshotDiff } from '../utils/csvExport'
import { pointToken, type SnapshotPoint } from '../utils/snapshotPoints'
import { pickerDatesFrom } from '../utils/publishedDates'
import type { SnapshotDate } from '../types/snapshotDate'
import type {
  DiffEvent,
  DiffEventCategory,
} from '@taverns-red/shared-contracts'
import {
  DISTRICT_SECTIONS,
  districtSectionHeading,
} from '../config/districtSections'
import { clubNameInDiff, narrowDiffToClub } from '../utils/changesClubFilter'

// One description per section, from the section config (#2161).
const CHANGES_ABOUT = DISTRICT_SECTIONS.find(
  s => s.segment === 'changes'
)?.about

/* District "What Changed" page (#793, epic #797 Sprint 1–2, ADR-005 §1).
   What changed between two recorded snapshot dates. The from/to pair is owned
   here via useUrlDatePair (URL-synced, #794) and passed to useSnapshotDiff as
   props (R3); empty params fall back to the Phase-1 default (previous → latest).
   from === to is an explicit "pick two different dates" case (R17). */

/** Human-friendly date, e.g. "May 25, 2026". Date-only, UTC-safe. */
function fmtDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

/** "12 clubs" / "1 club" — the count is the point, so it leads. */
/** Signed count with a U+2212 minus, matching KpiDeltaCard's headline. */
function signed(n: number): string {
  const m = Math.abs(n).toLocaleString()
  return n > 0 ? `+${m}` : n < 0 ? `−${m}` : '0'
}

/** "Low 5 (+1)" — end count, plus the change only when non-zero (#2425). */
function countLine(label: string, c: { to: number; delta: number }): string {
  const base = `${label} ${c.to.toLocaleString()}`
  return c.delta === 0 ? base : `${base} (${signed(c.delta)})`
}

/**
 * Props for the "Active clubs" tile (#2425, Ron's decisions): headline is the
 * signed change in TI status Active, then Low / Ineligible / Suspended and the
 * full total. Counts come from `clubStatusTotals`, computed from the same
 * status field as the Club status changes group (#1247, R3). A snapshot with
 * no status data renders a dash and says so — never a silent 0.
 */
function activeClubsTile(diff: SnapshotDiffView): {
  current: number | null
  secondaryLabel: string
  subLines: React.ReactNode[]
} {
  const t = diff.clubStatusTotals
  if (!t || t.statusMissingFrom || t.statusMissingTo) {
    const all = t?.all ?? diff.totals.clubCount
    const missingDates = !t
      ? []
      : [
          t.statusMissingFrom ? diff.from.date : null,
          t.statusMissingTo ? diff.to.date : null,
        ].filter((d): d is string => d !== null)
    return {
      current: null,
      secondaryLabel:
        missingDates.length > 0
          ? `Club status not recorded on ${missingDates.map(fmtDate).join(' or ')}`
          : 'Club status not recorded for these dates',
      subLines: [countLine('All clubs', all)],
    }
  }
  const lines: string[] = []
  for (const status of ['Low', 'Ineligible', 'Suspended'] as const) {
    const c = t.byStatus[status]
    if (c.from === 0 && c.to === 0) continue
    lines.push(countLine(status, c))
  }
  if (t.unrecorded.from > 0 || t.unrecorded.to > 0) {
    lines.push(countLine('Status not recorded', t.unrecorded))
  }
  lines.push(countLine('All clubs', t.all))
  const active = t.byStatus.Active
  return {
    current: active.delta,
    secondaryLabel: `${active.from.toLocaleString()} → ${active.to.toLocaleString()}`,
    subLines: lines,
  }
}

/** The rankings read for one end of the pair, as `useDistrictRanking` gives it. */
type RankingRead = ReturnType<typeof useDistrictRanking>
/** The analytics `distinguishedCounts` read for one end of the pair. */
type CountsRead = ReturnType<typeof useDistinguishedCountsAt>

/**
 * Props for the "Distinguished clubs" tile (#2601, Ron 2026-11-09; supersedes
 * the TI-count headline of #2438). Confirmed is the headline everywhere, with
 * "+N provisional" beside it, never summed
 * in (#2554, label per Ron's D5):
 *
 *   0                          signed change in CONFIRMED clubs (to - from)
 *   Confirmed 3 → 3
 *   +5 provisional (+2)   at the "to" date; change only if != 0
 *
 * Per date, confirmed is the analytics file's `distinguishedCounts`, falling
 * back to the dated rankings row's `distinguishedClubs` (the #2579 source
 * order). Provisional only exists in `distinguishedCounts`, so a file written
 * before it says "Provisional not recorded". A missing confirmed value on
 * either date renders a dash and says so - never a silent 0.
 */
function distinguishedClubsTile(
  fromRanking: RankingRead,
  toRanking: RankingRead,
  fromCounts: CountsRead,
  toCounts: CountsRead
): {
  current: number | null
  secondaryLabel: string
  subLines: React.ReactNode[]
} {
  const loading =
    fromRanking.isLoading ||
    toRanking.isLoading ||
    fromCounts.isLoading ||
    toCounts.isLoading
  // One resolver for the source order (#2580); this tile has no
  // qualifying-today figure, so a rankings-only date has no provisional.
  const fromResolved = resolveDistinguishedCounts({
    counts: fromCounts.counts,
    rankingConfirmed: fromRanking.ranking?.distinguishedClubs,
  })
  const toResolved = resolveDistinguishedCounts({
    counts: toCounts.counts,
    rankingConfirmed: toRanking.ranking?.distinguishedClubs,
  })
  const from = fromResolved.confirmed ?? undefined
  const to = toResolved.confirmed ?? undefined

  let provisional: React.ReactNode
  if (toResolved.source === 'analytics' && toResolved.provisional !== null) {
    let change = ''
    if (
      fromResolved.source === 'analytics' &&
      fromResolved.provisional !== null
    ) {
      const delta = toResolved.provisional - fromResolved.provisional
      if (delta !== 0) change = ` (${signed(delta)})`
    } else if (!fromCounts.isLoading) {
      // No provisional at "from": a bare "+5" would read as unchanged.
      change = ' (change not recorded)'
    }
    provisional = (
      <>
        +{toResolved.provisional.toLocaleString()}{' '}
        <ProvisionalWord note={false} />
        {change}
      </>
    )
  } else {
    provisional = (
      <>
        <ProvisionalWord word="Provisional" note={false} />
        {loading ? ' …' : ' not recorded'}
      </>
    )
  }

  if (from === undefined || to === undefined) {
    return {
      current: null,
      secondaryLabel: loading
        ? 'Confirmed clubs …'
        : 'Confirmed clubs not recorded',
      subLines: [provisional],
    }
  }
  return {
    current: to - from,
    secondaryLabel: `Confirmed ${from.toLocaleString()} → ${to.toLocaleString()}`,
    subLines: [provisional],
  }
}

function clubCountPhrase(count: number): string {
  return `${count} ${count === 1 ? 'club' : 'clubs'}`
}

/** "A", "A and B", "A, B and C". */
function joinList(items: string[]): string {
  if (items.length < 2) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * The rule-change log entry documenting the 2026 reformation and the two
 * thresholds that decide this notice (#1400 / #1470). The notice asserts the
 * district's boundaries moved; this is where a reader checks how we know.
 */
const REALIGNMENT_METHODOLOGY_HREF =
  '/methodology#py-2026-2027-district-boundaries-redrawn'

/* Display order + headings for the grouped change list. Roster moves first
   (most material), then club / division / area recognition, then the per-club
   metric churn. Club operational-status changes (#1247) sit adjacent to the
   club-added group (a reactivation reads next to "joined", not folded into it).
   Division & area status changes (#1014) sit with the club distinguished group
   as the "recognition" band. */
const CATEGORY_GROUPS: { category: DiffEventCategory; heading: string }[] = [
  { category: 'club-added', heading: 'Clubs that joined' },
  { category: 'club-status', heading: 'Club status changes' },
  { category: 'club-removed', heading: 'Clubs that left' },
  // Realignment transfers (#1443) sit AFTER the genuine roster groups: a real
  // new club stays at the top of the feed instead of being buried among the
  // dozens of clubs a boundary change moved. Both groups render empty-safe
  // (ChangeGroup returns null for an empty list), so an ordinary diff is
  // unaffected by their presence in this list.
  {
    category: 'club-transferred-in',
    heading: 'Clubs moved in (district realignment)',
  },
  {
    category: 'club-transferred-out',
    heading: 'Clubs moved out (district realignment)',
  },
  { category: 'distinguished', heading: 'Distinguished status changes' },
  // Club Success Plan submissions (#1460) join the recognition band: a CSP is
  // a distinguished PREREQUISITE, so it reads next to the club tier changes,
  // ahead of the division/area rollups. Same silent-drop rule as the payments
  // note below — a category not named here never renders.
  { category: 'csp', heading: 'Club Success Plan submissions' },
  { category: 'division-status', heading: 'Division status changes' },
  { category: 'area-status', heading: 'Area status changes' },
  // Area director club visits (#3391) read next to the area recognition they
  // count towards.
  { category: 'club-visit', heading: 'Area club visits' },
  { category: 'membership', heading: 'Membership changes' },
  // Payments (#1459) sits with membership as the other per-club money/people
  // metric — renewal season is read alongside net growth, not after DCP. A
  // category absent from THIS list is dropped silently by the display loop
  // below (no error, no fallback group), so a new engine category is only
  // half-shipped until it is named here.
  { category: 'payments', heading: 'Payment changes' },
  { category: 'dcp-goals', heading: 'DCP goal changes' },
]

const DistrictChangesPage: React.FC = () => {
  const { districtId } = useParams<{ districtId: string }>()

  const { data: districtsData } = useDistricts()
  const selectedDistrict = districtsData?.districts?.find(
    d => d.id === districtId
  )
  const rawName = selectedDistrict?.name || districtId || ''
  const districtName = districtDisplayName(rawName)
  useDocumentTitle(
    districtName ? districtSectionHeading(districtName, 'changes') : null
  )

  const { data: cachedDates, isLoading: datesLoading } = useDistrictCachedDates(
    districtId || ''
  )
  // The picker and an explicit `?to=` may name a held date; the default pair
  // stops at the published one (#3195).
  const dates = useMemo(() => pickerDatesFrom(cachedDates), [cachedDates])
  const publishedDates = useMemo(
    () => new Set<string>(cachedDates?.dates ?? []),
    [cachedDates?.dates]
  )
  // The date list the picker offers is POINTS (#2475): the dated snapshots plus,
  // while a month end is being reconciled, its earlier revisions. A point is a
  // URL token (`2026-10-31`, or `2026-10-31@2026-11-02` for a revision) and
  // this page resolves tokens to points once, so every consumer below reads the
  // same pair (R3). With no revisions the tokens ARE the dates.
  const pointSet = useRevisionPoints(districtId, dates)
  const tokens = useMemo(
    () => pointSet.points.map(pointToken),
    [pointSet.points]
  )
  const pointByToken = useMemo(
    () => new Map(pointSet.points.map(p => [pointToken(p), p])),
    [pointSet.points]
  )
  // Revisions the index lists but whose file 404s (#3496). The default pair
  // steps past them to the nearest earlier point; a hand-picked one keeps its
  // place in the URL and says it is not available. Kept per district.
  const [unavailable, setUnavailable] = useState<{
    districtId?: string
    tokens: string[]
  }>({ tokens: [] })
  const skipped = useMemo(
    () => (unavailable.districtId === districtId ? unavailable.tokens : []),
    [unavailable, districtId]
  )
  const defaultTokens = useMemo(
    () =>
      tokens.filter(
        t => publishedDates.has(t.slice(0, 10)) && !skipped.includes(t)
      ),
    [tokens, publishedDates, skipped]
  )
  const { from, to, fromPicked, toPicked, setFrom, setTo, setPair } =
    useUrlDatePair<string>(tokens, {
      aliases: pointSet.aliases,
      defaultFrom: defaultTokens,
    })
  /** What the diff hook fetches: the plain date, or the revision point. */
  const diffArg = (
    token: string | undefined
  ): SnapshotDate | SnapshotPoint | undefined => {
    const p = token ? pointByToken.get(token) : undefined
    return p?.asOf ? p : p?.date
  }
  /** The dated snapshot a per-date file (rankings, analytics) exists for. Not
   *  a revision: those files are not kept per revision in phase 1. */
  const datedSnapshot = (
    token: string | undefined
  ): SnapshotDate | undefined => {
    const p = token ? pointByToken.get(token) : undefined
    return p?.asOf ? undefined : p?.date
  }

  // Change-groups are open by default; ?expandChanges lists the categories the
  // user has COLLAPSED (so an all-default page keeps a clean URL). The page owns
  // this state and passes it down (R3) — every entry path (typed URL, share,
  // reload, click) converges here. (#980)
  const [collapsedGroups, setCollapsedGroups] = useUrlStringSet('expandChanges')
  const handleGroupToggle = (category: DiffEventCategory, open: boolean) =>
    setCollapsedGroups(prev =>
      open ? prev.filter(c => c !== category) : [...prev, category]
    )

  // The pair must be two distinct dates with from strictly before to. Each
  // invalid shape gets its own explicit prompt (R17) and skips the fetch —
  // from === to would diff to an all-zero "nothing changed" digest, and
  // from > to would render reversed (negative) deltas under a "what changed"
  // header. Order is the points' order (dates, with a month end's revisions
  // before it), not string order: `2026-10-31@…` > `2026-10-31` as text.
  const sameDate = !!from && !!to && from === to
  const reversed = !!from && !!to && tokens.indexOf(from) > tokens.indexOf(to)
  const invalidPair = sameDate || reversed

  // An @asOf link names a revision the index has not described yet, so until
  // it loads the pair is not known: hold the diff rather than fetch (and
  // briefly show) the default pair (#2814).
  const [urlParams] = useSearchParams()
  const holdForRevisions =
    pointSet.isLoading &&
    (urlParams.get('from')?.includes('@') ||
      urlParams.get('to')?.includes('@') ||
      false)

  const {
    data: diff,
    isLoading: diffLoading,
    isError,
    error,
    refetch,
  } = useSnapshotDiff(
    districtId,
    holdForRevisions ? undefined : diffArg(from),
    invalidPair || holdForRevisions ? undefined : diffArg(to)
  )

  const missingToken =
    error instanceof RevisionUnavailableError ? error.token : undefined
  // Record it while rendering (React's "adjust state on a prop change"
  // pattern), so the default pair steps past it before anything paints.
  if (missingToken && districtId && !skipped.includes(missingToken)) {
    setUnavailable({ districtId, tokens: [...skipped, missingToken] })
  }
  // Still in the pair after the default stepped past it: the user picked it.
  const pickedUnavailable =
    !!missingToken && (missingToken === from || missingToken === to)
  const diffFailed = isError && !missingToken
  // Skipped revisions the SHOWN pair stepped past, named under the headline.
  // Per side: only a side left on its default, and only the skipped points
  // between the shown date and the date that side would have defaulted to.
  // A hand-picked missing revision, or one the shown pair never reached, is
  // not named. Covered by DistrictChangesPage.missingRevision.test.tsx (#3500).
  const wouldDefault = previousRecordedDate(
    tokens.filter(t => publishedDates.has(t.slice(0, 10)))
  )
  const steppedPast = (
    shown: string | undefined,
    wanted: string | undefined,
    sideIsDefault: boolean
  ): string[] => {
    if (!sideIsDefault || !shown || !wanted) return []
    const lo = tokens.indexOf(shown)
    const hi = tokens.indexOf(wanted)
    return skipped.filter(t => {
      const i = tokens.indexOf(t)
      return i > lo && i <= hi
    })
  }
  const skippedNote = [
    ...new Set([
      ...steppedPast(from, wouldDefault?.from, !fromPicked),
      ...steppedPast(to, wouldDefault?.to, !toPicked),
    ]),
  ].sort((a, b) => tokens.indexOf(a) - tokens.indexOf(b))
  const tokenLabel = (token: string) => pointSet.labels[token] ?? fmtDate(token)

  // ?club= narrows the list to one club's events (#2452) — the club page's
  // Recent changes card links here. One more step in the pipeline (R11):
  // diff → shownDiff (club slice) → eventsByCategory. The KPI tiles keep
  // reading the whole diff, so they stay district-wide.
  const [clubFilter, setClubFilter] = useUrlState('club', '')
  const shownDiff = useMemo(
    () => (diff && clubFilter ? narrowDiffToClub(diff, clubFilter) : diff),
    [diff, clubFilter]
  )
  const clubFilterName =
    diff && clubFilter ? clubNameInDiff(diff, clubFilter) : null

  const eventsByCategory = useMemo(() => {
    const map = new Map<DiffEventCategory, DiffEvent[]>()
    for (const e of shownDiff?.events ?? []) {
      const list = map.get(e.category) ?? []
      list.push(e)
      map.set(e.category, list)
    }
    return map
  }, [shownDiff?.events])

  // Realignment transfers name the district on the other side when the
  // club-district history knows it (#1806). Lazy: no fetch unless the diff
  // carries a transfer.
  // Bounded per view (#2063): rows past the first batch of shards are
  // deferred, and their group offers the next batch.
  const {
    counterparts,
    deferred: deferredCounterparts,
    loadMore: loadMoreCounterparts,
  } = useTransferCounterparts(invalidPair ? undefined : diff, districtId ?? '')

  // The confirmed Distinguished count at each end of the pair (#2438), from
  // that date's own rankings file. Skipped for an invalid pair, like the diff.
  const fromRanking = useDistrictRanking(
    districtId,
    invalidPair ? undefined : datedSnapshot(from)
  )
  const toRanking = useDistrictRanking(
    districtId,
    invalidPair ? undefined : datedSnapshot(to)
  )
  // The same two dates' analytics `distinguishedCounts` (#2601): confirmed
  // first, and the only source of provisional.
  const fromCounts = useDistinguishedCountsAt(
    districtId,
    invalidPair ? undefined : datedSnapshot(from)
  )
  const toCounts = useDistinguishedCountsAt(
    districtId,
    invalidPair ? undefined : datedSnapshot(to)
  )

  if (!districtId) return null

  const enoughHistory = !datesLoading && dates.length >= 2
  const onlyOneSnapshot = !datesLoading && dates.length < 2

  return (
    <ErrorBoundary>
      <div className="district-detail-page-root">
        <div className="district-detail-page">
          {/* Phone context bar (#1831). This page has no PY/date state (its
              window is the from/to pair below), so the chip opens About and
              the trail only. */}
          <ContextBar
            title={districtName}
            back={{ label: districtName, to: `/district/${districtId}` }}
            chipLabel="About"
            about={
              <>
                {CHANGES_ABOUT} <WatchHowLink segment="changes" />
                {' · '}
                <HowToVideosLink />
              </>
            }
            trail={[
              { label: 'Districts', to: '/' },
              { label: districtName, to: `/district/${districtId}` },
              { label: 'What Changed' },
            ]}
          />
          <DistrictSectionIntro districtName={districtName} segment="changes" />

          <DistrictSubnav districtId={districtId} />

          <section aria-label="What changed" className="district-changes">
            {enoughHistory && (
              <div className="district-changes__controls">
                {/* Time-window presets (#1462) lead: they answer the common
                    questions in one tap, and the raw pickers below stay for the
                    arbitrary pair. Presets write BOTH ends through setPair —
                    one navigation, so no half-pair URL is ever rendered. */}
                <DatePairPresetChips<string>
                  dates={dates}
                  from={from}
                  to={to}
                  onSelect={setPair}
                />
                <DatePairPicker
                  dates={tokens}
                  from={from}
                  to={to}
                  onFromChange={setFrom}
                  onToChange={setTo}
                  labelFor={token => pointSet.labels[token] ?? fmtDate(token)}
                  groupFor={token => pointSet.groups[token]}
                />
              </div>
            )}

            {onlyOneSnapshot && (
              <p
                className="district-changes__empty"
                data-testid="changes-single"
              >
                Only one snapshot has been recorded for {districtName} so far. A
                change digest needs at least two recorded dates — check back
                after the next update.
              </p>
            )}

            {enoughHistory && sameDate && (
              <p
                className="district-changes__empty"
                data-testid="changes-same-date"
              >
                Pick two different dates to see what changed.
              </p>
            )}

            {enoughHistory && reversed && (
              <p
                className="district-changes__empty"
                data-testid="changes-reversed"
              >
                Pick a “from” date that comes before the “to” date.
              </p>
            )}

            {enoughHistory &&
              !invalidPair &&
              (datesLoading || diffLoading || holdForRevisions) && (
                <LoadingSkeleton variant="card" height="220px" />
              )}

            {enoughHistory && (!from || !to) && !holdForRevisions && (
              <p
                className="district-changes__empty"
                data-testid="changes-not-enough-data"
              >
                Not enough data to compare yet. Check back after the next
                update.
              </p>
            )}

            {enoughHistory && !invalidPair && pickedUnavailable && (
              <p
                className="district-changes__empty"
                data-testid="changes-unavailable"
              >
                Data for {tokenLabel(missingToken)} isn’t available. Pick
                another date to compare.
              </p>
            )}

            {enoughHistory && !invalidPair && diffFailed && (
              <div data-testid="changes-error">
                <ErrorDisplay
                  error={error ?? 'Failed to fetch'}
                  title="Could not load what changed"
                  subject={`the change digest for ${districtName}`}
                  onRetry={() => void refetch()}
                />
              </div>
            )}

            {!invalidPair && diff && shownDiff && (
              <>
                {/* Export parity (#1461). The headline names the date pair and
                    the button beside it exports exactly that pair — same diff
                    object, so the CSV can never disagree with what is on
                    screen. Reuses the app-wide ExportButton + the existing
                    exportSnapshotDiff (already wired into ClubsTable); no
                    second exporter, no bespoke button variant. Rendered only
                    inside this `!invalidPair && diff` branch, so the loading,
                    error, single-snapshot and invalid-pair states have no
                    export affordance — and it stands down when the diff is
                    genuinely empty, where the CSV would carry only headers. */}
                <div className="district-changes__headline-row">
                  <p
                    className="district-changes__headline"
                    data-testid="changes-headline"
                  >
                    Changes for {districtName} from{' '}
                    {(from && pointSet.labels[from]) ?? fmtDate(diff.from.date)}{' '}
                    to {(to && pointSet.labels[to]) ?? fmtDate(diff.to.date)}
                    {diff.dayCount > 0 &&
                      ` · ${diff.dayCount} day${diff.dayCount === 1 ? '' : 's'}`}
                  </p>
                  {(shownDiff.events.length > 0 ||
                    shownDiff.clubs.bothPresent.length > 0) && (
                    <ExportButton
                      onExport={() => exportSnapshotDiff(shownDiff)}
                    />
                  )}
                </div>

                {skippedNote.length > 0 && (
                  <p
                    className="district-changes__skipped-note"
                    data-testid="changes-skipped-revision"
                  >
                    Data for {joinList(skippedNote.map(tokenLabel))} isn’t
                    available, so this uses the nearest earlier date that is.
                  </p>
                )}

                {diff.recognitionUnavailable && !clubFilter && (
                  <p
                    className="district-changes__notice"
                    data-testid="changes-no-recognition"
                  >
                    Area and division recognition changes aren’t shown. One of
                    these dates has no April renewal figures to count confirmed
                    clubs from.
                  </p>
                )}

                {diff.rosterDiscontinuity && (
                  <p
                    className="district-changes__notice"
                    data-testid="changes-realignment"
                  >
                    The district’s boundaries changed between these dates.{' '}
                    {clubCountPhrase(diff.rosterDiscontinuity.clubsMovedIn)}{' '}
                    moved in and{' '}
                    {clubCountPhrase(diff.rosterDiscontinuity.clubsMovedOut)}{' '}
                    moved out in the {diff.rosterDiscontinuity.toProgramYear}{' '}
                    district realignment. Those clubs did not join or leave on
                    their own, and the totals above compare two differently
                    composed districts.{' '}
                    <a
                      className="district-changes__notice-link"
                      href={REALIGNMENT_METHODOLOGY_HREF}
                    >
                      How a realignment is detected
                    </a>
                  </p>
                )}

                {/* The tiles' titles are h3s; this h2 is their parent so the
                    page never jumps from h1 to h3 (#2650). */}
                <h2 className="sr-only">Totals</h2>
                <div className="district-changes__kpis">
                  <KpiDeltaCard
                    title="Membership"
                    current={diff.totals.membership.delta}
                    secondaryLabel={`${diff.totals.membership.from.toLocaleString()} → ${diff.totals.membership.to.toLocaleString()}`}
                  />
                  <KpiDeltaCard
                    title="Payments"
                    current={diff.totals.payments.delta}
                    secondaryLabel={`${diff.totals.payments.from.toLocaleString()} → ${diff.totals.payments.to.toLocaleString()}`}
                  />
                  <KpiDeltaCard
                    title="Active clubs"
                    {...activeClubsTile(diff)}
                  />
                  <KpiDeltaCard
                    title="Distinguished clubs"
                    {...distinguishedClubsTile(
                      fromRanking,
                      toRanking,
                      fromCounts,
                      toCounts
                    )}
                  />
                </div>
                {(toCounts.counts?.provisional ?? 0) > 0 && (
                  <DistinguishedBasisNote className="text-sm" />
                )}

                {/* The ?club= filter, named and clearable (#2452). It sits
                    under the KPI tiles, which stay district-wide, and over
                    the list it narrows. Same chip as the Clubs table's
                    filters. Clearing drops only `club`; the date pair stays.
                    An id the diff cannot name still gets a chip, so the
                    filter can always be cleared. */}
                {clubFilter && (
                  <div
                    className="clubs-active-filters district-changes__club-filter"
                    role="region"
                    aria-label="Club filter"
                  >
                    <span className="clubs-active-filters__label">
                      Changes for:
                    </span>
                    <span className="clubs-active-filters__chip">
                      <span className="clubs-active-filters__chip-value">
                        {clubFilterName ?? `Club ${clubFilter}`}
                      </span>
                      <button
                        type="button"
                        className="clubs-active-filters__remove"
                        aria-label="Remove club filter"
                        onClick={() => setClubFilter('')}
                      >
                        <svg
                          className="w-3 h-3"
                          fill="none"
                          stroke="currentColor"
                          viewBox="0 0 24 24"
                          aria-hidden="true"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2.5}
                            d="M6 18L18 6M6 6l12 12"
                          />
                        </svg>
                      </button>
                    </span>
                  </div>
                )}

                {/* The club card lists weekly steps; this page diffs only the
                    two end dates, so its numbers can differ (#2459). */}
                {clubFilter && (
                  <p
                    className="district-changes__club-note"
                    data-testid="changes-club-net-note"
                  >
                    Net change between these two dates; the club page lists each
                    weekly step.
                  </p>
                )}

                {shownDiff.events.length === 0 ? (
                  <p
                    className="district-changes__empty"
                    data-testid="changes-none"
                  >
                    {clubFilter
                      ? 'No recorded changes for this club between these two dates.'
                      : 'No recorded changes between these two dates.'}
                  </p>
                ) : (
                  <div
                    className="district-changes__list"
                    data-testid="changes-list"
                  >
                    {CATEGORY_GROUPS.map(({ category, heading }) => (
                      <ChangeGroup
                        key={category}
                        category={category}
                        heading={heading}
                        events={eventsByCategory.get(category) ?? []}
                        districtId={districtId}
                        collapsed={collapsedGroups.includes(category)}
                        since={fmtDate(diff.from.date)}
                        onToggle={handleGroupToggle}
                        counterparts={counterparts}
                        deferredCounterparts={deferredCounterparts}
                        onLoadMoreCounterparts={loadMoreCounterparts}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      </div>
    </ErrorBoundary>
  )
}

export default DistrictChangesPage
