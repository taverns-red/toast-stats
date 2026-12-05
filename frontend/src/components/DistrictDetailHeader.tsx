import React from 'react'
import { useLocation } from 'react-router-dom'
import { DataControlsBar } from './DataControlsBar'
import { ContextBar, type ContextCrumb } from './ContextBar'
import { ContextSheetControls } from './ContextSheetControls'
import { DistrictSheetActions } from './DistrictSheetActions'
import {
  DISTRICT_SECTIONS,
  districtSectionHeading,
} from '../config/districtSections'
import { sectionVideoId } from '../config/sectionVideos'
import { HowToVideosLink, WatchHowLink } from './WatchHowLink'
import { formatFreshnessLine } from '../utils/contextBar'
import { HeaderActionsMenu } from './HeaderActionsMenu'
import { DistrictRevisedNote } from './DistrictRevisedNote'
import { ProgramYearTitleSuffix } from './ProgramYearTitleSuffix'
import { useLatestAsOfDate } from '../hooks/useLatestAsOfDate'
import { getProgramYearForDate } from '../utils/programYear'
import type { ProgramYear } from '../utils/programYear'
import type { SnapshotDate } from '../types/snapshotDate'
import type {
  ProgramYearSetter,
  SnapshotDateSetter,
} from '../hooks/useUrlProgramYear'

/* District detail page header (#358). Extracted from DistrictDetailPage so
   redesign tests can mount this small component (~50 DOM nodes) instead
   of the entire 1084-line page (~1000+ nodes) — keeps the test suite
   under the 5s testTimeout cap when coverage is enabled.

   Per Epic #352 scope: dynamic Region/clubs/divisions/rank text in the
   lede is deferred to a follow-up sub-issue when the rank/region data
   flow is settled. */

interface DistrictDetailHeaderProps {
  districtId: string
  districtName: string
  selectedProgramYear: ProgramYear
  setSelectedProgramYear: ProgramYearSetter
  availableProgramYears: ProgramYear[]
  selectedDate: SnapshotDate | undefined
  /**
   * The snapshot date whose data is on screen, from the page that fetched it
   * (R3). With no explicit `selectedDate` (the PY's latest) the date chip
   * names it (#3288) and the freshness pill knows when the page shows a
   * snapshot older than the newest one (#2635). Required so no page leaves
   * the chip saying "Latest in PY" (districtHeaderResolvedDate.guard.test.ts).
   */
  effectiveDate: SnapshotDate | undefined
  onDateChange: SnapshotDateSetter
  availableDates: SnapshotDate[]
  latestSnapshotDate: string | undefined
  /**
   * True while the snapshot date is still resolving (#1647). The header then
   * reserves the freshness pill's slot so the toolbar's wrap is settled from
   * the first paint — at phone widths the late pill rewrapped it from one
   * row to three and shifted the page.
   */
  freshnessPending?: boolean
  /** The context bar's page-toolbar slot (#1912), forwarded to ContextBar. */
  contextBarToolsRef?: ((el: HTMLDivElement | null) => void) | undefined
}

/** The section segment after /district/:id ('' on the hub). */
function sectionSegment(pathname: string, districtId: string): string {
  const prefix = `/district/${districtId}`
  if (!pathname.startsWith(prefix)) return ''
  return pathname.slice(prefix.length).replace(/^\/+|\/+$/g, '')
}

export const DistrictDetailHeader: React.FC<DistrictDetailHeaderProps> = ({
  districtId,
  districtName,
  selectedProgramYear,
  setSelectedProgramYear,
  availableProgramYears,
  selectedDate,
  effectiveDate,
  onDateChange,
  availableDates,
  latestSnapshotDate,
  contextBarToolsRef,
  freshnessPending = false,
}) => {
  // Freshness parity (#1310): every district detail + subnav page shares this
  // header, and most fetch no per-district snapshot, so the as-of date comes
  // from the shared global source. The pill reflects the VIEWED date and only
  // flags month-end reconciliation when the viewed snapshot is BOTH the
  // district's latest AND the global pinned month-end — a district whose latest
  // snapshot lags the global scrape never mislabels reconciliation.
  const { asOfDate: globalAsOfDate, latestSnapshotDate: globalLatestSnapshot } =
    useLatestAsOfDate()
  const viewedDate = effectiveDate ?? selectedDate ?? latestSnapshotDate
  const atNewest = viewedDate === latestSnapshotDate
  // A year has ended once a later year has data: its last date is then its
  // year end, not the latest (#3288; DistrictDetailHeader.test.tsx, "an
  // ended PY names its year end").
  const resolvedYearEnded =
    !!effectiveDate &&
    !!latestSnapshotDate &&
    getProgramYearForDate(effectiveDate).year <
      getProgramYearForDate(latestSnapshotDate).year
  const isLatest =
    atNewest &&
    !!latestSnapshotDate &&
    latestSnapshotDate === globalLatestSnapshot

  // Phone context bar (#1831): one level back — the hub backs up to the
  // districts list, every section backs up to the hub. The section label is
  // read from the route (navigation state, not data), never from a response.
  const { pathname } = useLocation()
  const segment = sectionSegment(pathname, districtId)
  const section = segment
    ? DISTRICT_SECTIONS.find(s => s.segment === segment)
    : undefined
  // The lede describes the page it sits on (#2161): the current section's
  // own `about`, the hub's on the Overview. A route that is not a section
  // (e.g. growth/survival) gets none rather than another page's text.
  const lede = segment
    ? section?.about
    : DISTRICT_SECTIONS.find(s => s.segment === '')?.about
  const hasVideo = sectionVideoId(segment) !== undefined
  // The eyebrow that carries the links is hidden on phones, so the context
  // sheet's "About" text carries them there.
  const aboutWithVideo = (
    <>
      {lede}
      {lede && ' '}
      <span>
        {hasVideo && (
          <>
            <WatchHowLink segment={segment} />
            {' · '}
          </>
        )}
        <HowToVideosLink />
      </span>
    </>
  )
  const hubUrl = `/district/${districtId}`
  const back = segment
    ? { label: districtName, to: hubUrl }
    : { label: 'Districts', to: '/' }
  const trail: ContextCrumb[] = section
    ? [
        { label: 'Districts', to: '/' },
        { label: districtName, to: hubUrl },
        { label: section.label },
      ]
    : [{ label: 'Districts', to: '/' }, { label: districtName }]
  const freshnessLine = formatFreshnessLine({
    asOfDate: isLatest ? globalAsOfDate : undefined,
    snapshotDate: viewedDate,
    isLatest,
    isNewestSnapshot: !!latestSnapshotDate && atNewest,
  })

  return (
    <>
      <ContextBar
        title={districtName}
        back={back}
        programYear={selectedProgramYear}
        date={viewedDate}
        controls={
          <>
            <ContextSheetControls
              availableProgramYears={availableProgramYears}
              selectedProgramYear={selectedProgramYear}
              onProgramYearChange={setSelectedProgramYear}
              availableDates={availableDates}
              selectedDate={selectedDate}
              onDateChange={onDateChange}
              resolvedDate={effectiveDate}
              resolvedYearEnded={resolvedYearEnded}
              freshness={freshnessLine}
            />
            {/* Phones hide the action row, so the sheet carries the link. */}
            <DistrictRevisedNote
              districtId={districtId}
              viewedDate={viewedDate}
              latestSnapshotDate={latestSnapshotDate}
              placement="sheet"
            />
          </>
        }
        actions={<DistrictSheetActions districtId={districtId} />}
        about={aboutWithVideo}
        trail={trail}
        toolsRef={contextBarToolsRef}
      />
      {/* Breadcrumb removed per #442 — duplicated the AppShell's active
          'Districts' nav tab and the H1 below. The active nav + H1 give
          the user their location without redundant chrome. The
          breadcrumb on Club Detail still provides 'back to district'
          navigation since AppShell has no Club tab. */}
      <div className="district-detail-page-header">
        <div className="district-detail-page-header__intro">
          <p className="district-detail-page-header__eyebrow">
            Program Year {selectedProgramYear.label.replace(/-/g, '–')}
            {hasVideo && (
              <>
                {' · '}
                <WatchHowLink segment={segment} />
              </>
            )}
            {' · '}
            <HowToVideosLink />
          </p>
          <h1 className="district-detail-page-header__title">
            {districtSectionHeading(districtName, segment)}
            <ProgramYearTitleSuffix programYear={selectedProgramYear} />
          </h1>
          {lede && (
            <p
              className="district-detail-page-header__lede"
              data-testid="district-detail-lede"
            >
              {lede}
            </p>
          )}
        </div>

        <div className="district-detail-page-header__actions">
          <DataControlsBar
            latestSnapshotDate={viewedDate}
            asOfDate={isLatest ? globalAsOfDate : undefined}
            isLatest={isLatest}
            isNewestSnapshot={!!latestSnapshotDate && atNewest}
            availableProgramYears={availableProgramYears}
            selectedProgramYear={selectedProgramYear}
            onProgramYearChange={setSelectedProgramYear}
            availableDates={availableDates}
            selectedDate={selectedDate}
            onDateChange={onDateChange}
            namesResolvedDate
            resolvedDate={effectiveDate}
            resolvedYearEnded={resolvedYearEnded}
            freshnessPending={freshnessPending}
          />
          <HeaderActionsMenu districtId={districtId} />
          {/* #3466: beside the freshness pill, not on a line of its own. */}
          <DistrictRevisedNote
            districtId={districtId}
            viewedDate={viewedDate}
            latestSnapshotDate={latestSnapshotDate}
          />
        </div>
      </div>
    </>
  )
}
