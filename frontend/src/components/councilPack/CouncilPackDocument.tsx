import { districtDisplayName } from '@taverns-red/shared-contracts'
/* CouncilPackDocument (#2299) — the printable Area pack (one page) and
 * Division pack (a one-page summary, then the full club roster on page 2).
 *
 * Print-first: one column, tables only, nothing that branches on viewport
 * width (print lays out at the paper's width, not the screen's), and no
 * links inside the document, because print.css prints every href beside its
 * text. Every figure comes from `buildCouncilPack` (no rule here). Contact
 * details and meeting links are never rendered: the roster row type carries
 * none. Styles: styles/components/council-pack.css. */

import React from 'react'
import { Link } from 'react-router-dom'
import type {
  CappedList,
  CouncilPack,
  PackClubRow,
  PackCspMark,
  PackVisitMark,
} from '../../utils/councilPack'
import { formatCloseNeeds } from '../../utils/actionListData'
import { provisionalOf } from '../../utils/divisionAreaDistinguished'
import type { VisitStatus } from '../../utils/divisionStatus'
import {
  CSP_LOST_ELIGIBILITY,
  formatCspDueDate,
} from '../../utils/cspDeadlines'
import { formatDisplayDate } from '../../utils/dateFormatting'
import type { ProgramYear } from '../../utils/programYear'
import { PROVISIONAL_TOOLTIP } from '../DistinguishedCount'

export interface CouncilPackDocumentProps {
  kind: 'area' | 'division'
  districtId: string
  /** "Area 10" / "Division A". */
  title: string
  /** "Division A" on an area pack; absent on a division pack. */
  parentName?: string | undefined
  pack: CouncilPack
  programYear: ProgramYear
  snapshotDate: string
  asOfDate: string | undefined
  /** The page this pack summarises (printed URL). */
  sourcePath: string
  /** The screen back-link: `sourcePath` with the route's `?py=` / `?date=`. */
  backTo: string
  /** Print time, injected so the date is testable and render-stable. */
  printedAt: Date
}

const SITE = 'ts.taverns.red'

const VISIT_TEXT: Record<PackVisitMark, string> = {
  done: '✓ Done',
  missing: '○ Not yet',
  'not-held': '– n/a',
}
const CSP_TEXT: Record<PackCspMark, string> = {
  submitted: '✓ Filed',
  missing: '○ Not filed',
  'not-held': '– n/a',
}

function isoLocal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * "5 done · 4 needed ✓". The needed count is the Distinguished Area Program
 * gate: visit reports for at least 75% of the area's club base in each round
 * (District Recognition Program manual, Item 1490, Distinguished Area Program;
 * docs/toastmasters-rules-reference.md §6.1). Written out, never as "5/4",
 * which read as visits out of clubs (review of #2385).
 */
function visitReports(v: VisitStatus): string {
  return `${v.completed} done · ${v.required} needed ${v.meetsThreshold ? '✓' : '✗'}`
}

/** " +2 provisional" after a confirmed count; plain text, for paper. */
function provisionalExtra(x: Parameters<typeof provisionalOf>[0]): string {
  const n = provisionalOf(x)
  return n > 0 ? ` +${n} provisional` : ''
}

const PROVISIONAL_AREA_KEY =
  'A provisional area is not confirmed, because a round of club visits is not finished yet.'

/** What "provisional" means, for the pack that prints it: paper has no
 *  tooltip. Empty when the word is not on the pack. */
function provisionalKey(pack: CouncilPack): string {
  const clubs =
    [pack.recognition, ...pack.areas].some(x => provisionalOf(x) > 0) ||
    pack.roster.some(r => r.distinguished.includes('(provisional)'))
  const areas = [
    pack.recognition.label,
    ...pack.areas.map(a => a.recognition),
  ].some(label => label.includes('(Provisional)'))
  return [clubs && PROVISIONAL_TOOLTIP, areas && PROVISIONAL_AREA_KEY]
    .filter(Boolean)
    .join(' ')
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

function More({ list, what }: { list: CappedList<unknown>; what: string }) {
  if (list.more <= 0) return null
  return (
    <li className="council-pack__more">
      +{list.more} more {what} — see the full list on {SITE}
    </li>
  )
}

function Dates({
  asOf,
  snapshot,
  printed,
  testId,
}: {
  asOf: string
  snapshot: string
  printed: string
  testId?: string
}) {
  return (
    <p className="council-pack__dates" data-testid={testId}>
      <span>Data as of {asOf}</span>
      <span aria-hidden="true"> · </span>
      <span>Snapshot {snapshot}</span>
      <span aria-hidden="true"> · </span>
      <span>Printed {printed}</span>
    </p>
  )
}

/** On screen a pack table that is wider than its page scrolls sideways; that
 *  scroller is a named, focusable region (REF-09 / UNIT-33). Print ignores it
 *  (council-pack.css lays the tables out to the paper). */
function ScrollRegion({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div
      className="council-pack__scroll"
      role="region"
      tabIndex={0}
      aria-label={`${label}, scrolls sideways`}
    >
      {children}
    </div>
  )
}

function Roster({
  rows,
  showArea,
  round,
  cspTracked,
  title,
}: {
  title: string
  rows: PackClubRow[]
  showArea: boolean
  round: 1 | 2
  cspTracked: boolean
}) {
  if (rows.length === 0) {
    return <p className="council-pack__empty">No clubs are listed here.</p>
  }
  return (
    <ScrollRegion label="Club roster">
      <table
        className="dt dt-static council-pack__table council-pack__roster-table"
        data-testid="council-pack-roster"
      >
        <caption className="sr-only">Clubs in {title}</caption>
        {/* Fixed column widths in print (council-pack.css): the roster can
          never be wider than the paper, whatever font the printer's
          machine falls back to. */}
        <colgroup>
          <col className="council-pack__col-club" />
          {showArea && <col className="council-pack__col-area" />}
          <col className="council-pack__col-health" />
          <col className="council-pack__col-members" />
          <col className="council-pack__col-goals" />
          <col className="council-pack__col-tier" />
          <col className="council-pack__col-mark" />
          {cspTracked && <col className="council-pack__col-mark" />}
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Club</th>
            {showArea && <th scope="col">Area</th>}
            <th scope="col">Health</th>
            <th scope="col" className="council-pack__num">
              Members
            </th>
            <th scope="col" className="council-pack__num">
              Goals
            </th>
            <th scope="col">Distinguished</th>
            <th scope="col">Round {round} visit</th>
            {cspTracked && <th scope="col">Success Plan</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.clubId}>
              <th scope="row">
                {/* One line with an ellipsis; the full name stays in the DOM. */}
                <span className="council-pack__name" title={r.clubName}>
                  {r.clubName}
                </span>
              </th>
              {showArea && <td className="council-pack__nowrap">{r.areaId}</td>}
              <td className="council-pack__nowrap">{r.health}</td>
              <td className="council-pack__num">{r.members ?? '—'}</td>
              <td className="council-pack__num">{r.goals ?? '—'}</td>
              <td>{r.distinguished}</td>
              <td className="council-pack__nowrap">
                {r.visit ? VISIT_TEXT[r.visit] : '—'}
              </td>
              {cspTracked && (
                <td className="council-pack__nowrap">
                  {r.csp ? CSP_TEXT[r.csp] : '—'}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  )
}

export const CouncilPackDocument: React.FC<CouncilPackDocumentProps> = ({
  kind,
  districtId,
  title,
  parentName,
  pack,
  programYear,
  snapshotDate,
  asOfDate,
  sourcePath,
  backTo,
  printedAt,
}) => {
  const asOf = formatDisplayDate(asOfDate ?? snapshotDate)
  const snapshot = formatDisplayDate(snapshotDate)
  const printed = formatDisplayDate(isoLocal(printedAt))
  const deadline = pack.visitDeadline
    ? formatDisplayDate(pack.visitDeadline)
    : undefined
  const rec = pack.recognition
  const key = provisionalKey(pack)
  const isDivision = kind === 'division'
  const eyebrow = [
    districtDisplayName(districtId),
    parentName,
    `PY ${programYear.label}`,
  ]
    .filter(Boolean)
    .join(' · ')

  const visitsMissing = pack.areas.reduce(
    (n, a) => n + a.missingVisit.length,
    0
  )

  const roster = (
    <section className="council-pack__section" aria-labelledby="cp-roster">
      <h2 id="cp-roster">Clubs ({pack.roster.length})</h2>
      <Roster
        rows={pack.roster}
        showArea={isDivision}
        round={pack.visitRound}
        cspTracked={pack.csp.tracked}
        title={title}
      />
    </section>
  )

  const footer = (
    <footer className="council-pack__footer" data-testid="council-pack-footer">
      <p>
        Source: Toastmasters International district dashboards, via {SITE}. Data
        as of {asOf} · Snapshot {snapshot} · Printed {printed}.
      </p>
      <p>
        {SITE}
        {sourcePath}
      </p>
    </footer>
  )

  return (
    <article
      className={`council-pack council-pack--${kind}`}
      data-testid="council-pack"
      aria-label={`${title} print pack`}
    >
      <div className="council-pack__toolbar council-pack__screen-only">
        <Link to={backTo} className="council-pack__back">
          ← Back to {title}
        </Link>
        <button
          type="button"
          className="council-pack__print"
          onClick={() => window.print()}
        >
          Print
        </button>
        <p className="council-pack__hint">
          {isDivision
            ? 'Prints on two pages of A4 or Letter: the summary, then every club.'
            : 'Prints on one page of A4 or Letter.'}
        </p>
      </div>

      <div className="council-pack__page">
        <header className="council-pack__header">
          <p className="council-pack__eyebrow">{eyebrow}</p>
          <h1 className="council-pack__title">{title}</h1>
          <Dates
            asOf={asOf}
            snapshot={snapshot}
            printed={printed}
            testId="council-pack-dates"
          />
        </header>

        <section className="council-pack__section" aria-labelledby="cp-rec">
          <h2 id="cp-rec">Recognition</h2>
          <dl className="council-pack__facts">
            <div>
              <dt>Status</dt>
              <dd>{rec.label}</dd>
            </div>
            <div>
              <dt>Paid clubs</dt>
              <dd>
                {rec.paidClubs} of {rec.clubBase} base
              </dd>
            </div>
            <div>
              <dt>Distinguished clubs</dt>
              <dd>
                {rec.distinguishedClubs}
                {provisionalExtra(rec)} (Distinguished needs{' '}
                {rec.requiredDistinguishedClubs})
              </dd>
            </div>
            <div>
              <dt>Gap to D / S / P</dt>
              <dd>
                {rec.gapToDistinguished} / {rec.gapToSelect} /{' '}
                {rec.gapToPresidents}
              </dd>
            </div>
          </dl>
          {isDivision && (
            <ScrollRegion label="Areas in this division">
              <table
                className="dt dt-static council-pack__table"
                data-testid="council-pack-areas"
              >
                <caption className="sr-only">Areas in {title}</caption>
                <thead>
                  <tr>
                    <th scope="col">Area</th>
                    <th scope="col">Status</th>
                    <th scope="col" className="council-pack__num">
                      Paid / base
                    </th>
                    <th scope="col" className="council-pack__num">
                      Distinguished
                    </th>
                    <th scope="col" className="council-pack__num">
                      Round {pack.visitRound} visit reports
                    </th>
                    {pack.csp.tracked && (
                      <th scope="col" className="council-pack__num">
                        Success Plans
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {pack.areas.map(a => (
                    <tr key={a.areaId} data-area-id={a.areaId}>
                      <th scope="row">{a.areaId}</th>
                      <td>{a.recognition}</td>
                      <td className="council-pack__num">
                        {a.paidClubs}/{a.clubBase}
                      </td>
                      <td className="council-pack__num">
                        {a.distinguishedClubs}/{a.requiredDistinguishedClubs}
                        {provisionalExtra(a)}
                      </td>
                      <td className="council-pack__num">
                        {visitReports(a.visits)}
                      </td>
                      {pack.csp.tracked && (
                        <td className="council-pack__num">
                          {a.cspSubmitted}/{a.cspHeld}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollRegion>
          )}
          {key && <p data-testid="council-pack-key">{key}</p>}
        </section>

        <section className="council-pack__section" aria-labelledby="cp-close">
          <h2 id="cp-close">
            Close to Distinguished ({pack.closeToDistinguished.total})
          </h2>
          {pack.closeToDistinguished.total === 0 ? (
            <p className="council-pack__empty">
              No club is within reach of Distinguished yet (3+ DCP goals, within
              3 members, Success Plan filed).
            </p>
          ) : (
            <ul className="council-pack__list">
              {pack.closeToDistinguished.shown.map(c => (
                <li key={c.clubId}>
                  <span className="council-pack__club">{c.clubName}</span>
                  {isDivision && ` (Area ${c.areaId})`} — needs{' '}
                  {formatCloseNeeds(c)}
                </li>
              ))}
              <More list={pack.closeToDistinguished} what="clubs" />
            </ul>
          )}
        </section>

        <section className="council-pack__section" aria-labelledby="cp-visits">
          <h2 id="cp-visits">
            Club visits — round {pack.visitRound}
            {deadline ? `, due ${deadline}` : ''}
          </h2>
          {isDivision ? (
            <p>
              {visitsMissing === 0
                ? 'Every active club has its visit for this round.'
                : `${plural(visitsMissing, 'active club')} ${visitsMissing === 1 ? 'has' : 'have'} no Round ${pack.visitRound} visit report yet: ${pack.areas
                    .filter(a => a.missingVisit.length > 0)
                    .map(a => `Area ${a.areaId} ${a.missingVisit.length}`)
                    .join(', ')}. Each club is on page 2.`}
            </p>
          ) : (
            pack.areas.map(a => (
              <p key={a.areaId}>
                Visit reports: {visitReports(a.visits)} (75% of the area&rsquo;s{' '}
                {a.clubBase}-club base).
                {a.missingVisit.length > 0 &&
                  ` No Round ${pack.visitRound} visit report yet: ${a.missingVisit.map(c => c.clubName).join(', ')}.`}
              </p>
            ))
          )}
        </section>

        <section className="council-pack__section" aria-labelledby="cp-csp">
          <h2 id="cp-csp">Club Success Plans</h2>
          {!pack.csp.tracked ? (
            <p className="council-pack__empty">
              Club Success Plans are not tracked for PY {programYear.label}.
            </p>
          ) : (
            <>
              <p>
                {pack.csp.submitted} of {pack.csp.held} clubs filed.
              </p>
              {pack.csp.missing.total > 0 && (
                <ul className="council-pack__list">
                  {pack.csp.missing.shown.map(c => (
                    <li key={c.clubNumber}>
                      <span className="council-pack__club">{c.clubName}</span>
                      {isDivision && ` (Area ${c.areaId})`} —{' '}
                      {c.cspOverdue
                        ? `not filed by ${formatCspDueDate(c.cspDueDate)}; ${CSP_LOST_ELIGIBILITY}`
                        : `due ${formatCspDueDate(c.cspDueDate)}`}
                    </li>
                  ))}
                  <More list={pack.csp.missing} what="clubs" />
                </ul>
              )}
            </>
          )}
        </section>

        {!isDivision && roster}
        {!isDivision && footer}
        {isDivision && (
          <p className="council-pack__continued">
            Page 2: every club in {title}.
          </p>
        )}
      </div>

      {isDivision && (
        <div className="council-pack__page council-pack__roster--own-page">
          <header className="council-pack__header council-pack__header--compact">
            <p className="council-pack__eyebrow">{eyebrow}</p>
            <p className="council-pack__title council-pack__title--small">
              {title} — clubs
            </p>
          </header>
          {roster}
          {footer}
        </div>
      )}
    </article>
  )
}
