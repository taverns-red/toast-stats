/**
 * "This year and last year" (#3619), at
 * `/district/:districtId/club/:clubId/last-year`: one next step, then the
 * club's figures against the end of the same month last year.
 */
import { useState, useSyncExternalStore } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { districtDisplayName } from '@taverns-red/shared-contracts'
import { onlineManager } from '@tanstack/react-query'
import { ContextBar } from '../components/ContextBar'
import { ContextSheetControls } from '../components/ContextSheetControls'
import { DataControlsBar } from '../components/DataControlsBar'
import { ErrorDisplay } from '../components/ErrorDisplay'
import { LoadingSkeleton } from '../components/LoadingSkeleton'
import { SubpageBreadcrumb } from '../components/SubpageBreadcrumb'
import { LastYearChart } from '../components/clubs/LastYearChart'
import { LastYearShare } from '../components/clubs/LastYearShare'
import { useClubDistrictHistoryEntry } from '../hooks/useClubDistrictHistoryEntry'
import { useClubLastYear } from '../hooks/useClubLastYear'
import { useClubMonthSeries } from '../hooks/useClubMonthSeries'
import { useDocumentTitle } from '../hooks/useDocumentTitle'
import { YEAR_END } from '../utils/clubEducationYears'
import {
  aprilIsFinal,
  summarizeAhead,
  type ClubComparison,
  type MeasureId,
} from '../utils/clubLastYear'
import { parseClubNumber } from '../utils/clubMonthSeries'
import { sameDistrictId } from '../utils/clubDistrictSpan'
import { formatLongDate } from '../utils/dateFormatting'

const TITLE = 'This year and last year'

const MEASURES: Record<MeasureId, { name: string; sub?: string }> = {
  members: { name: 'Members' },
  newMembers: { name: 'New members', sub: 'since July 1' },
  octoberRenewals: { name: 'October renewals' },
  goals: { name: 'DCP goals met', sub: 'of 10' },
  aprilRenewals: { name: 'April renewals' },
  education: { name: 'Education awards', sub: 'awards, not people' },
}

function noComparisonText(
  comparison: ClubComparison,
  year: number
): string | null {
  const month = comparison.monthName
  const then = `${month} ${year - 1}`
  const why = {
    suspended: `Your club was suspended last ${month}`,
    'chartered-since': `Your club chartered after ${then}`,
    'no-record': `We have no figures for your club for ${then}`,
    'no-snapshot': `We have no figures for your club for ${then}`,
  }
  return comparison.noComparison
    ? `${why[comparison.noComparison]}, so this page shows this year only. This year’s figures become the ones to beat next year.`
    : null
}

/** "Shared with you by …", named from our data and never from the address. */
function SharedBy({ clubId }: { clubId: string }) {
  const { history } = useClubDistrictHistoryEntry(clubId, true)
  return history?.name ? (
    <p className="club-last-year__from">Shared with you by {history.name}</p>
  ) : null
}

const subscribeOnline = (changed: () => void) =>
  onlineManager.subscribe(changed)

export default function ClubLastYearPage() {
  const { districtId: urlDistrictId = '', clubId = '' } = useParams<{
    districtId: string
    clubId: string
  }>()
  const [searchParams] = useSearchParams()
  const sharedBy = parseClubNumber(searchParams.get('from'))
  const [chosen, setChosen] = useState<MeasureId>('members')

  const page = useClubLastYear(urlDistrictId, clubId)
  const { result, viewedDate, programYear, awards, awardsLoading } = page
  const name = result?.club.clubName ?? page.history?.name ?? `Club ${clubId}`
  useDocumentTitle(`${name} — ${TITLE}`)

  const online = useSyncExternalStore(subscribeOnline, () =>
    onlineManager.isOnline()
  )
  // Until every read is in, last year looks absent: say nothing about it.
  const ready = !page.isLoading && !page.error
  const offline = !online && (!ready || !result)

  const districtId = page.districtId || urlDistrictId
  const districtName = districtDisplayName(districtId)
  const query = searchParams.toString()
  const clubPath = `/district/${urlDistrictId}/club/${clubId}${query ? `?${query}` : ''}`
  const crumbs = [
    { label: districtName, to: `/district/${districtId}` },
    { label: 'Clubs', to: `/district/${districtId}/clubs` },
    { label: name, to: clubPath },
    { label: TITLE },
  ]
  const year = viewedDate ? Number(viewedDate.slice(0, 4)) : 0
  const aprilSoFar = !!viewedDate && !aprilIsFinal(viewedDate)
  const lastApril =
    result?.finish && aprilIsFinal(result.finish.yearEndDate)
      ? result.finish.aprilRenewalsReported
      : null
  const subOf = (id: MeasureId) =>
    id === 'aprilRenewals' && aprilSoFar ? 'paid so far' : MEASURES[id].sub
  const comparison = result?.comparison
  const compares = !!comparison && comparison.noComparison === null
  const ahead = comparison && summarizeAhead(comparison.measures)
  const measure =
    comparison?.measures.some(m => m.id === chosen) === true
      ? chosen
      : 'members'
  const moved =
    !!result?.previousDistrictId &&
    !sameDistrictId(result.previousDistrictId, districtId)

  const series = useClubMonthSeries(
    clubId,
    measure,
    {
      districtId: result ? districtId : null,
      startYear: programYear?.year ?? 0,
      dates: page.availableDates,
      upTo: viewedDate,
    },
    {
      districtId: compares ? page.previousDistrictId : null,
      startYear: (programYear?.year ?? 1) - 1,
      dates: page.previousDates,
      upTo: page.finalDate,
    }
  )
  const chartLoading = series.thisYear.isLoading || series.lastYear.isLoading
  const chartError = series.thisYear.error ?? series.lastYear.error
  const chartOffline = series.thisYear.isPaused || series.lastYear.isPaused

  const controls = {
    availableProgramYears: page.availableProgramYears,
    selectedProgramYear: page.effectiveProgramYear ?? page.selectedProgramYear,
    onProgramYearChange: page.setSelectedProgramYear,
    availableDates: page.availableDates,
    selectedDate: page.selectedDate,
    onDateChange: page.setSelectedDate,
  }

  return (
    <div className="club-last-year">
      <ContextBar
        title={name}
        back={{ label: name, to: clubPath }}
        programYear={page.effectiveProgramYear ?? page.selectedProgramYear}
        date={viewedDate ?? page.latestSnapshotDate}
        controls={<ContextSheetControls {...controls} />}
        about="Your club now against the end of the same month last year, with one next step."
        trail={[{ label: 'Districts', to: '/' }, ...crumbs]}
      />
      <SubpageBreadcrumb crumbs={crumbs} />

      <header className="club-last-year__header">
        {sharedBy && <SharedBy clubId={sharedBy} />}
        <p>
          {districtName}
          {moved &&
            ` (${districtDisplayName(result.previousDistrictId!)} last year)`}
        </p>
        <h1>{name}</h1>
        <p>
          {TITLE}
          {viewedDate && `, figures to ${formatLongDate(viewedDate)}`}
        </p>
        {!offline && page.isLoading && (
          <div className="club-last-year__step" aria-hidden="true">
            <LoadingSkeleton variant="text" />
          </div>
        )}
        {ready &&
          result &&
          result.next !== undefined &&
          (result.next ? (
            <div className="club-last-year__step">
              <span>Next step</span>
              <strong>{result.next.step}</strong>
              <p>{result.next.reason}</p>
            </div>
          ) : (
            <p>This program year has finished.</p>
          ))}
      </header>

      <div className="club-last-year__controls">
        <DataControlsBar
          latestSnapshotDate={viewedDate ?? page.latestSnapshotDate}
          {...controls}
        />
      </div>

      {offline ? (
        <p role="status">
          You’re offline. This comparison loads when you’re back online.
        </p>
      ) : page.isLoading ? (
        <div role="status" aria-label="Loading the comparison">
          <LoadingSkeleton variant="chart" height="400px" />
        </div>
      ) : page.error ? (
        <ErrorDisplay
          error={page.error}
          title="Could not load this comparison"
          subject="this club's figures"
          onRetry={page.refetch}
        />
      ) : !result || !comparison || !programYear ? (
        <p>
          We have no figures for this club on this date. Choose another date, or
          go to <Link to={clubPath}>the club page</Link>.
        </p>
      ) : (
        <>
          <section aria-labelledby="last-year-measures">
            <h2 id="last-year-measures">
              {compares
                ? `${comparison.monthName} ${year} vs ${comparison.monthName} ${year - 1}`
                : `${comparison.monthName} ${year}`}
            </h2>
            {compares && awardsLoading ? (
              // Waits for the awards and holds the row, so nothing below moves:
              // ClubLastYearPage.test.tsx "counts the measures once".
              <p aria-hidden="true">{'\u00a0'}</p>
            ) : (
              ahead && <p>{ahead}</p>
            )}
            <p className="club-last-year__sub">
              {noComparisonText(comparison, year) ??
                'Choose a measure to see it month by month.'}
              {compares &&
                comparison.monthOpen &&
                ` ${comparison.monthName} isn’t over, so this is this year to date against all of last ${comparison.monthName}.`}
            </p>
            {compares && (
              <div className="club-last-year__columns" aria-hidden="true">
                <span />
                <span>Last year</span>
                <span>This year</span>
                <span />
              </div>
            )}
            {comparison.measures.map(m => {
              const isAwards = m.id === 'education'
              const loading = isAwards && awardsLoading
              const failed = isAwards && !!awards.error
              const cell = (
                value: number | null,
                pending: boolean,
                lost: boolean
              ) =>
                isAwards && pending ? (
                  <Loading />
                ) : isAwards && lost ? (
                  <NotLoaded />
                ) : (
                  (value ?? <Missing />)
                )
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`club-last-year__row${compares ? '' : ' club-last-year__row--solo'}`}
                  aria-pressed={m.id === measure}
                  onClick={() => setChosen(m.id)}
                >
                  <span>
                    {MEASURES[m.id].name}
                    {subOf(m.id) && <small>{subOf(m.id)}</small>}
                  </span>
                  {compares && (
                    <span className="club-last-year__then">
                      <span className="sr-only">Last year </span>
                      {cell(m.then, awards.thenLoading, awards.thenFailed)}
                    </span>
                  )}
                  <span className="club-last-year__now">
                    <span className="sr-only">This year </span>
                    {cell(m.now, awards.nowLoading, awards.nowFailed)}
                  </span>
                  <span className="club-last-year__verdict">
                    {loading ? 'Loading awards…' : failed ? null : m.verdict}
                  </span>
                </button>
              )
            })}
            {awards.error && (
              <ErrorDisplay
                variant="inline"
                error={awards.error}
                subject="this club’s education awards"
                onRetry={awards.retry}
              />
            )}
          </section>

          <section aria-labelledby="last-year-months">
            <h2 id="last-year-months">{MEASURES[measure].name} by month</h2>
            <p className="club-last-year__sub">
              {compares
                ? 'The solid line is this year. The dashed line is last year, through June.'
                : 'This year so far.'}
            </p>
            {chartOffline ? (
              <p role="status">
                You’re offline. This chart loads when you’re back online.
              </p>
            ) : chartLoading ? (
              <div role="status" aria-label="Loading month by month">
                <LoadingSkeleton variant="chart" height="240px" />
              </div>
            ) : (
              <LastYearChart
                label={MEASURES[measure].name}
                thisYear={series.thisYear.values}
                lastYear={compares ? series.lastYear.values : null}
              />
            )}
            {chartError && (
              <ErrorDisplay
                variant="inline"
                error={chartError}
                onRetry={() => {
                  series.thisYear.refetch()
                  series.lastYear.refetch()
                }}
              />
            )}
          </section>

          {result.finish ? (
            <section aria-labelledby="last-year-finish">
              <h2 id="last-year-finish">How last year finished</h2>
              <p className="club-last-year__sub">
                {result.finish.tierCode
                  ? result.finish.tierLabel
                  : 'Not Distinguished'}
                , as of {formatLongDate(result.finish.yearEndDate)}.
              </p>
              <dl className="club-last-year__finish">
                {(
                  [
                    ['Members', result.finish.membershipEnd],
                    ['New members', result.finish.newMembers],
                    ['DCP goals met', result.finish.dcpGoals],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{value ?? <Missing />}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}

          <LastYearShare clubId={clubId} />

          <footer className="club-last-year__notes">
            <p>October renewals can still go up if members pay late.</p>
            <p>
              Education awards count awards, not people.
              {result.education.date &&
                (result.education.date === YEAR_END
                  ? ' This year’s count is from Toastmasters’ year-end report.'
                  : ` This year’s count is from Toastmasters’ report of ${formatLongDate(result.education.date)}.`)}
              {result.education.members !== null &&
                ` Members with a Pathways level or DTM this year: ${result.education.members}.`}
              {compares && ' There is no member count for last year.'}
            </p>
            {aprilSoFar && (
              <p>
                April renewals so far mostly show who paid early.
                {lastApril !== null &&
                  ` Last year’s final count was ${lastApril}.`}
              </p>
            )}
          </footer>
        </>
      )}

      <p>
        <Link to={clubPath} className="club-last-year__back">
          ← Back to {name}
        </Link>
      </p>
    </div>
  )
}

function Loading() {
  return (
    <>
      <span aria-hidden="true">…</span>
      <span className="sr-only">loading</span>
    </>
  )
}

function NotLoaded() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">not loaded</span>
    </>
  )
}

/** A figure we don't have: never a 0. */
function Missing() {
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">no figure</span>
    </>
  )
}
