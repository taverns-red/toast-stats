import { isClubStrengthAwardShown } from '../utils/clubStrengthAward'
import React, { useState } from 'react'
import {
  districtTiersForProgramYear,
  requiredPrerequisitesForProgramYear,
  type DistrictRecognitionTier,
} from '@taverns-red/analytics-core'
import {
  deriveRemainingByTier,
  type RemainingInputs,
  type TierGapRow,
} from '../utils/distinguishedCountdown'
import { TIER_TITLES } from './recognition/recognitionRegistry'
import { calculateProgramYearDay } from '../utils/programYear'
import type { MembershipRetentionBadge } from '../utils/membershipRetentionBadge'
import { TIE_BREAK_UNPUBLISHED } from '../utils/awardTies'
import { ProvisionalWord } from './DistinguishedCount'

export type DistinguishedDistrictTier =
  | 'Unknown'
  | 'NotDistinguished'
  | 'Distinguished'
  | 'Select'
  | 'Presidents'
  | 'Smedley'

export interface DistinguishedDistrictPrerequisites {
  dspSubmitted: boolean
  trainingMet: boolean
  marketAnalysisSubmitted: boolean
  communicationPlanSubmitted: boolean
  regionAdvisorVisitMet: boolean
}

export interface DistinguishedDistrictGap {
  tier: DistinguishedDistrictTier
  paymentGrowthGap: number
  clubGrowthGap: number
  distinguishedPercentGap: number
  netClubGrowthGap: number
  /** Program-year baselines, used as fallback inputs when canonical
      `*Remaining` fields are absent (#840 / lesson 104). */
  paidClubBase?: number
  paymentBase?: number
}

export interface DistinguishedDistrictStatus {
  districtId: string
  currentTier: DistinguishedDistrictTier
  allPrerequisitesMet: boolean
  prerequisites: DistinguishedDistrictPrerequisites
  nextTierGap: DistinguishedDistrictGap | null
  /** Canonical absolute counts remaining to the minimum (Distinguished)
      tier (#686). When `nextTierGap.tier === 'Distinguished'` these are
      the same integers the region row consumes — preferred over any
      ranking-row derivation. */
  paidClubsRemaining?: number
  paymentsRemaining?: number
  distinguishedClubsRemaining?: number
}

interface DistinguishedDistrictTrophyCaseProps {
  status: DistinguishedDistrictStatus | null
  /**
   * True while the competitive-awards query is still in flight (#1105).
   * That query resolves *separately from and later than* the page-analytics
   * query that paints DistrictDetailPage, so without a reserved slot the
   * panel pops in from 0px when the query lands and shoves everything below
   * it down — the AwardsRaceSection (#750) / Lesson 107 failure class. While
   * loading we render a height-matched skeleton so the real panel fills the
   * slot in place.
   */
  isLoading?: boolean
  /** The awards read is waiting for this card to near the viewport (#2513): show the still placeholder. */
  held?: boolean
  /**
   * Program year ("YYYY-YYYY") the status belongs to. Drives which
   * prerequisite rows the checklist renders — TI's required gates change
   * by year (e.g. Region Advisor Visit retired for 2026-27, #1344) while
   * `status.prerequisites` deliberately keeps emitting the legacy
   * 5-boolean shape for every era (#1354).
   *
   * REQUIRED. It was optional, falling back to every legacy gate, and that
   * fallback was unreachable in production — the one caller always passes a
   * year. What it actually bought was the ability to render a per-year
   * checklist with no year and silently get the 2025-26 shape, which is the
   * failure class this component exists to prevent. A caller without a
   * resolved year passes the year it is DISPLAYING rather than omitting.
   */
  programYear: string
  /**
   * The date the card is for (YYYY-MM-DD), the page's selected or pinned
   * snapshot date. Sizes the placeholder (#2616): early in the program year
   * prerequisites are unmet and the loaded card expands its checklist.
   */
  asOfDate?: string | undefined
  /** Optional rankings row used to derive the absolute remaining counts
      when the canonical fields are absent or the next tier is above
      Distinguished. Matches the region page's data source. */
  ranking?: RemainingInputs | null
  clubStrengthQualifies?: boolean | undefined
  clubStrengthGrowth?: number | null | undefined
  leadershipExcellenceQualifies?: boolean | undefined
  leadershipExcellenceYears?: number | undefined
  /** Mid-year: 2+ prior consecutive Distinguished years and currently
      tracking Distinguished — awarded only at the year-end close (#1609). */
  leadershipExcellenceOnTrack?: boolean | undefined
  educationTrainingQualifies?: boolean | undefined
  clubGrowthQualifies?: boolean | undefined
  /** This district's place in our President's Membership Retention Award
      estimate (#1614). Null outside April to June and on older files. */
  membershipRetention?: MembershipRetentionBadge | null | undefined
}

/* The four achieved-tier titles come from the shared recognition registry
   (#1361) — they were duplicated here verbatim. The two non-achieved states
   stay local: the registry models achieved recognition only (absence is its
   signal), and this panel is the one place that has to name "not yet". */
const TIER_LABELS: Record<DistinguishedDistrictTier, string> = {
  Unknown: 'Recognition Unknown',
  NotDistinguished: 'Not Yet Distinguished',
  ...TIER_TITLES,
}

const TIER_ICONS: Record<DistinguishedDistrictTier, string> = {
  Unknown: '◌',
  NotDistinguished: '○',
  Distinguished: '🥉',
  Select: '🥈',
  Presidents: '🥇',
  Smedley: '🏆',
}

const PREREQUISITE_LABELS: Record<
  keyof DistinguishedDistrictPrerequisites,
  string
> = {
  dspSubmitted: 'District Success Plan submitted',
  trainingMet: '85% Director training complete',
  marketAnalysisSubmitted: 'Market Analysis Plan submitted',
  communicationPlanSubmitted: 'Communication Plan submitted',
  regionAdvisorVisitMet: '2+ Region Advisor meetings',
}

/* PREREQUISITE_KEYS — the "every legacy gate" fallback list — was deleted
   with the optional `programYear` prop (#1354). The visible rows come from
   `requiredPrerequisitesForProgramYear`, which is the only thing that knows
   which gates a given year actually requires. PREREQUISITE_LABELS above
   stays: it is the label lookup for whichever keys that returns. */

interface GapTileSpec {
  label: string
  /** Canonical integer count remaining to the next tier. `null` skips
      the headline integer (no canonical field, no rankings row). */
  count: number | null
  /** Sub-item: the same gap expressed as a percentage. */
  gapPercent: number
  unitSingular: string
  unitPlural: string
  /** A link after the percentage, on the same row (#2390). */
  link?: { href: string; label: string }
}

/* The Methodology entry that explains the two Distinguished-club counts
   (#2390). A plain anchor: the trophy case renders outside a router in its
   unit tests, the same reason MembershipTrendChart links this way. */
const DISTINGUISHED_COUNTS_METHODOLOGY_HREF =
  '/methodology#distinguished-club-counts'

/* How we estimate the President's Membership Retention Award (#1614). */
const MEMBERSHIP_RETENTION_METHODOLOGY_HREF =
  '/methodology#membership-retention-award'

/* Item 1490, the District Recognition Program: the source of every tier
   threshold (docs/investigations/1116-historical-drp-rules.md;
   docs/toastmasters-rules-reference.md §13). */
const ITEM_1490_HREF =
  'https://content.toastmasters.org/image/upload/1490-district-recognition-program.pdf'

/* Row labels for the every-tier table (#2426): the column header already
   says "Tier", so the rows drop "Distinguished District". Same words as the
   Region scoreboard's cards (#2307). */
const TIER_ROW_LABELS: Record<DistrictRecognitionTier, string> = {
  Distinguished: 'Distinguished',
  Select: 'Select',
  Presidents: "President's",
  Smedley: 'Smedley',
}

const TIER_GAPS_ID = 'distinguished-tier-gaps'

const GapCell: React.FC<{ remaining: number | null }> = ({ remaining }) => (
  <td
    className={`py-1.5 pl-2 text-right tabular-nums ${
      remaining === 0
        ? 'text-tm-loyal-blue font-semibold'
        : 'text-gray-900 theme-dark:text-gray-100'
    }`}
  >
    {remaining === null
      ? '—'
      : remaining === 0
        ? '✓ met'
        : remaining.toLocaleString('en-US')}
  </td>
)

/* The gap at every tier (#2426): one row per tier of the year's ladder.
   `rows === null` renders the placeholder the loading skeleton reserves —
   the same table, so the reserved height comes from the same CSS. */
const TierGapTable: React.FC<{
  tiers: ReadonlyArray<DistrictRecognitionTier>
  rows: ReadonlyArray<TierGapRow> | null
}> = ({ tiers, rows }) => (
  <table className="dt dt-static w-full text-sm font-tm-body border-collapse">
    <caption className="sr-only">
      Still needed for each Distinguished District tier
    </caption>
    <thead>
      <tr className="text-sm text-gray-600 theme-dark:text-gray-400">
        <th
          scope="col"
          className="py-1 pr-2 text-left font-medium text-gray-600 theme-dark:text-gray-400"
        >
          Tier
        </th>
        <th
          scope="col"
          className="py-1 pl-2 text-right font-medium text-gray-600 theme-dark:text-gray-400"
        >
          Paid clubs
        </th>
        <th
          scope="col"
          className="py-1 pl-2 text-right font-medium text-gray-600 theme-dark:text-gray-400"
        >
          Payments
        </th>
        {/* "Distinguished" alone is wider than this column on a phone, so
            the phone header abbreviates; the name stays whole for AT. */}
        <th
          scope="col"
          aria-label="Distinguished clubs"
          className="py-1 pl-2 text-right font-medium text-gray-600 theme-dark:text-gray-400"
        >
          <span aria-hidden="true" className="md:hidden">
            Dist. clubs
          </span>
          <span aria-hidden="true" className="hidden md:inline">
            Distinguished clubs
          </span>
        </th>
      </tr>
    </thead>
    <tbody>
      {tiers.map(tier => {
        const row = rows?.find(r => r.tier === tier) ?? null
        return (
          <tr
            key={tier}
            data-met={row ? String(row.met) : undefined}
            className="border-t border-gray-200 theme-dark:border-gray-700"
          >
            <th
              scope="row"
              className="py-1.5 pr-2 text-left font-medium text-gray-900 theme-dark:text-gray-100"
            >
              {TIER_ROW_LABELS[tier]}
              {row?.met && (
                <span className="ml-1.5 text-sm font-semibold text-tm-loyal-blue">
                  met
                </span>
              )}
            </th>
            <GapCell remaining={row ? row.paidClubsRemaining : null} />
            <GapCell remaining={row ? row.paymentsRemaining : null} />
            <GapCell remaining={row ? row.distinguishedClubsRemaining : null} />
          </tr>
        )
      })}
    </tbody>
  </table>
)

const GapTile: React.FC<GapTileSpec> = ({
  label,
  count,
  gapPercent,
  unitSingular,
  unitPlural,
  link,
}) => {
  // `count === 0` is the canonical "met" signal (lesson 103); only the
  // un-evaluable case (no canonical, no ranking) leaves the headline blank.
  const closed = count === 0
  const noun = count === 1 ? unitSingular : unitPlural
  return (
    <div
      data-testid="gap-tile"
      className="rounded-md border border-gray-200 theme-dark:border-gray-700 px-3 py-2"
    >
      <div
        data-testid="gap-tile-label"
        className="text-xs uppercase tracking-wide text-gray-600 theme-dark:text-gray-400 font-tm-body"
      >
        {label}
      </div>
      <div
        data-testid="gap-tile-value"
        className={`mt-0.5 text-base font-semibold tabular-nums ${
          closed
            ? 'text-tm-loyal-blue'
            : 'text-gray-900 theme-dark:text-gray-100'
        }`}
      >
        {closed ? '✓' : count != null ? `${count} ${noun}` : '—'}
      </div>
      {!closed && count != null && (
        /* The link rides the percentage's row, so it adds no row to the
           375 Overview (#2390, PAGE_MAX_H). Only the short link fits there
           on the CI renderer's wider system-ui face at the 14px floor. */
        <div className="mt-0.5 text-xs text-gray-600 theme-dark:text-gray-400 font-tm-body">
          <span data-testid="gap-tile-subitem" className="tabular-nums">
            +{gapPercent.toFixed(1)}%
          </span>
          {link && (
            <span data-testid="gap-tile-link">
              <span aria-hidden="true"> · </span>
              <a
                href={link.href}
                className="text-tm-loyal-blue underline whitespace-nowrap"
              >
                {link.label}
              </a>
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/* Height-matched loading placeholder (#1105 / Lesson 107, 158). Reuses the
   real panel's chrome — the `redesign-panel` wrapper, the static title +
   "Program Item 1490" caption, the section borders, and the gap-tiles grid
   container — so the reserved height emerges from the SAME CSS that sizes the
   loaded panel (across breakpoints + dark mode) rather than a pinned `Npx`
   that drifts the day a label changes. Only the data rows (pill, summary,
   per-tile label/value) become skeleton bars. `aria-hidden` keeps it out of
   the AT tree and the gap-tile test queries. */
/** False inside a held placeholder (#2513): same geometry, no pulse. */
const PulseContext = React.createContext(true)

const SkeletonBar: React.FC<{ className: string }> = ({ className }) => {
  const pulse = React.useContext(PulseContext)
  return (
    <span
      className={`block ${pulse ? 'animate-pulse ' : ''}rounded bg-gray-200 theme-dark:bg-gray-700 ${className}`}
    />
  )
}

/**
 * A skeleton bar whose row height comes from real text: the row's own classes
 * plus an invisible `strut` line size it, and the bar is laid over it. The
 * height then follows the loaded row's CSS at every width, instead of a bar
 * height that has to be re-tuned (#2616).
 */
const StrutBar: React.FC<{
  className: string
  strut: string
  barClassName: string
}> = ({ className, strut, barClassName }) => (
  <div className={`relative ${className}`}>
    <span className="invisible">{strut}</span>
    <SkeletonBar className={`absolute left-0 top-1 bottom-1 ${barClassName}`} />
  </div>
)

/**
 * Program-year days from July 1 (day 0) through October 14 (day 105): the
 * window in which most districts still have unmet prerequisites and their
 * card loads with the checklist expanded (#2616).
 *
 * The cutoff is data-dependent: it is the date Toastmasters International
 * posts the prerequisite results, not a calendar rule. CDN
 * competitive-awards.json for 2026-27 shows 0 of 94 districts with every
 * prerequisite met on 2026-09-30, 10-08, 10-10, 10-12, 10-13 and 10-14, and
 * 90 of 94 on 10-15. 2025-26 never flipped inside the early window (0 of 128
 * on 2025-09-30 and 2025-10-31), so a pinned 2025-26 date after the cutoff
 * can still grow when its card loads.
 */
const EARLY_PROGRAM_YEAR_LAST_DAY = 105

/** True for a YYYY-MM-DD date from July 1 to October 14; false when absent. */
function isEarlyInProgramYear(asOfDate: string | undefined): boolean {
  if (!asOfDate) return false
  return calculateProgramYearDay(asOfDate) <= EARLY_PROGRAM_YEAR_LAST_DAY
}

/**
 * The skeleton, also used still (`held`) while the awards read waits for the
 * card to near the viewport (#2513): identical geometry so nothing shifts
 * when it fills, but no pulse (nothing is loading yet) and its own test id.
 */
const TrophyCaseSkeleton: React.FC<{
  programYear: string
  asOfDate?: string | undefined
  held?: boolean
}> = ({ programYear, asOfDate, held = false }) => {
  const expandedChecklist = isEarlyInProgramYear(asOfDate)
  return (
    <PulseContext.Provider value={!held}>
      <div
        className="redesign-panel print-held-card"
        aria-hidden="true"
        data-testid={
          held ? 'distinguished-trophy-held' : 'distinguished-trophy-skeleton'
        }
      >
        <p className="print-held-note font-tm-body">
          Still loading. Print again in a moment to include this card.
        </p>
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-lg font-bold text-gray-900 font-tm-headline">
              Distinguished District Status
            </h2>
            <p className="mt-0.5 text-xs uppercase tracking-wide text-gray-500 font-tm-body">
              Program Item 1490
            </p>
          </div>
          {/* Status badge placeholder — the loaded badge is plain text-base
            (24px line height, G1 #2766), so reserve h-6, not the old pill. */}
          <SkeletonBar className="h-6 w-48 rounded-full" />
        </div>

        {/* Prerequisite summary line — 44px touch-target floor like the real
        toggle/status row, so the reserved height tracks it. The checklist
        below it is reserved only for dates early in the program year (#2616):
        from July to about September nearly every district has unmet
        prerequisites (2026-08-15: 0 of 94 met; 10-15: 90 of 94), so its card
        loads expanded, one row per required prerequisite. Later dates, the
        common case (D61 meets every one), load it collapsed, and reserving the
        rows there made the placeholder 117px taller at 375 and 67px at 768.
        Each row carries its real label (invisible) so it wraps exactly like
        the loaded row at every column count. A district off the date's
        typical shape settles below the fold, the same bounded residual as the
        gap tiles below. */}
        <div className="mb-4">
          {expandedChecklist ? (
            /* Unmet prerequisites: the loaded summary is a plain status
               line, one text-sm row, not the 44px collapse toggle. */
            <StrutBar
              className="text-sm font-semibold font-tm-body"
              strut="⚠"
              barClassName="w-44"
            />
          ) : (
            <div className="flex items-center min-h-11">
              <SkeletonBar className="h-4 w-44" />
            </div>
          )}
          {expandedChecklist && (
            <ul className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1">
              {requiredPrerequisitesForProgramYear(programYear).map(key => (
                <li
                  key={key}
                  data-testid="distinguished-trophy-skeleton-prereq"
                  className="flex items-center gap-2 text-sm font-tm-body"
                >
                  <span className="invisible font-bold">✗</span>
                  <span className="invisible font-medium">
                    {PREREQUISITE_LABELS[key]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Gap-to-next-tier: the dominant slot. Reuse the real section border +
        3-up grid so the tiles land in place. We always reserve this block
        because it's the common loaded shape (any district below its top tier
        shows a gap). Districts that resolve with `nextTierGap == null` (already
        Smedley, or Unknown) omit it and settle slightly UPWARD — a bounded,
        rare residual, far smaller than the original 0→full downward pop, and
        unknowable before the query lands. Same accepted-collapse tradeoff as
        AwardsRaceSection (#750). */}
        <div className="border-t border-gray-200 pt-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <StrutBar
              className="text-sm font-semibold font-tm-body"
              strut="Gap to Distinguished"
              barClassName="w-40"
            />
          </div>
          {/* The "prerequisites must be met" line the loaded panel shows above
          the tiles while any prerequisite is unmet (#1647). */}
          {expandedChecklist && (
            <p
              data-testid="distinguished-trophy-skeleton-warning"
              className="invisible text-xs mb-2 font-tm-body"
            >
              ⚠ Prerequisites must be met before any tier can be earned
            </p>
          )}
          <div
            data-testid="distinguished-trophy-skeleton-tiles"
            className="grid grid-cols-1 md:grid-cols-3 gap-2"
          >
            {[0, 1, 2].map(i => (
              <div
                key={i}
                className="rounded-md border border-gray-200 theme-dark:border-gray-700 px-3 py-2"
              >
                {/* label · value · "+x%" sub-item — the three rows a populated
                GapTile renders in the common (count present, gate open)
                case. Each row carries the GapTile row's own classes and an
                invisible line of text, so its height comes from the same CSS
                as the loaded row instead of a pinned bar height (#2616). */}
                <StrutBar
                  className="text-xs uppercase tracking-wide font-tm-body"
                  strut="Paid Clubs"
                  barClassName="w-20"
                />
                <StrutBar
                  className="mt-0.5 text-base font-semibold tabular-nums"
                  strut="19 clubs"
                  barClassName="w-16"
                />
                <StrutBar
                  className="mt-0.5 text-xs font-tm-body"
                  strut="+11.8%"
                  barClassName="w-10"
                />
              </div>
            ))}
          </div>
          {/* The loaded panel's md+ explainer line under the tiles (#2390). */}
          <p className="invisible hidden md:block mt-2 text-xs font-tm-body">
            Confirmed clubs only. The Distinguished Clubs card above shows the
            same confirmed count, with provisional clubs beside it.
          </p>
          {/* The every-tier table, shown from 768 up (#2426): the same table and
          source line, invisible, so the panel does not grow when it lands.
          Phones fold it behind a toggle and reserve nothing. */}
          <div
            data-testid="distinguished-trophy-skeleton-tiers"
            className="invisible hidden md:block mt-3 md:max-w-2xl"
          >
            <TierGapTable
              tiers={districtTiersForProgramYear(programYear)}
              rows={null}
            />
            <p className="mt-1 text-xs font-tm-body">
              Thresholds: District Recognition Program (Item 1490),{' '}
              {programYear} rules.
            </p>
          </div>
        </div>
      </div>
    </PulseContext.Provider>
  )
}

/* Our estimate of the President's Membership Retention Award (#1614), one
   line. "Winner" only on the June 30 close; before that a top-3 district is
   "top 3 so far", the same words as the Awards page card. Loyal blue keeps
   it apart from the District Club Retention Award.

   Phones get a short form ("Retention #13 of 126 · 78.5% · estimate"): the
   375 Overview has about 12px left under PAGE_MAX_H (4000), so this line may
   cost one text row and no border or padding there. The award name and the
   longer wording show from md: up. */
const MembershipRetentionLine: React.FC<{
  badge: MembershipRetentionBadge
}> = ({ badge }) => {
  const { rank, of, value, isWinner, final, tied } = badge
  const longOnly = 'hidden md:inline'
  return (
    <p
      data-testid="membership-retention-badge"
      className="mt-1 md:mt-0 md:border-t md:border-[var(--line)] md:pt-4 text-sm text-[var(--ink-2)] font-tm-body"
    >
      <span data-testid="membership-retention-compact" className="md:hidden">
        Retention{' '}
      </span>
      <span className="font-semibold text-tm-loyal-blue tabular-nums">
        #{rank}
        {of != null && ` of ${of}`}
        {!final && !isWinner && (
          <span data-testid="membership-retention-long" className={longOnly}>
            {' so far'}
          </span>
        )}
      </span>
      <span data-testid="membership-retention-long" className={longOnly}>
        {' · '}President&apos;s Membership Retention Award
      </span>
      {' · '}
      <span className="tabular-nums">{value.toFixed(1)}%</span>
      {isWinner && final && (
        <>
          {' · '}
          <span className="font-semibold text-tm-loyal-blue">winner</span>
        </>
      )}
      {isWinner && !final && (
        <span data-testid="membership-retention-long" className={longOnly}>
          {' · '}
          <span className="font-semibold text-tm-loyal-blue">top 3 so far</span>
        </span>
      )}
      {tied && (
        <>
          <span data-testid="membership-retention-long" className={longOnly}>
            {' · '}
            <span aria-hidden="true" title={TIE_BREAK_UNPUBLISHED}>
              tied
            </span>
          </span>
          <span className="sr-only">{` (tied: ${TIE_BREAK_UNPUBLISHED})`}</span>
        </>
      )}
      {' · '}
      <span data-testid="membership-retention-long" className={longOnly}>
        Toast Stats{' '}
      </span>
      <a
        href={MEMBERSHIP_RETENTION_METHODOLOGY_HREF}
        aria-label="How we estimate the President's Membership Retention Award"
        className="text-tm-loyal-blue underline"
      >
        estimate
      </a>
    </p>
  )
}

export const DistinguishedDistrictTrophyCase: React.FC<
  DistinguishedDistrictTrophyCaseProps
> = ({
  status,
  isLoading = false,
  held = false,
  programYear,
  asOfDate,
  ranking,
  clubStrengthQualifies,
  clubStrengthGrowth,
  leadershipExcellenceQualifies,
  leadershipExcellenceYears,
  leadershipExcellenceOnTrack,
  educationTrainingQualifies,
  clubGrowthQualifies,
  membershipRetention,
}) => {
  const [userExpanded, setUserExpanded] = useState(false)
  const [allTiersOpen, setAllTiersOpen] = useState(false)

  // Reserve the slot while the (separate, slower) competitive-awards query is
  // in flight so its late arrival doesn't shift the page below it (#1105 /
  // Lesson 107). Once it settles with genuinely no status, collapse to null.
  if (held)
    return (
      <TrophyCaseSkeleton programYear={programYear} asOfDate={asOfDate} held />
    )
  if (!status)
    return isLoading ? (
      <TrophyCaseSkeleton programYear={programYear} asOfDate={asOfDate} />
    ) : null

  const { currentTier, allPrerequisitesMet, prerequisites, nextTierGap } =
    status
  // Drive the visible checklist rows from the program year's required
  // gate set (#1354) rather than the fixed PREREQUISITE_LABELS map — so a
  // retired requirement (e.g. Region Advisor Visit for 2026-27, #1344)
  // stops rendering as a permanently-unmet row. Unconditional: `programYear`
  // is required, so there is no "which era?" question left to answer with a
  // default.
  const visibleKeys = requiredPrerequisitesForProgramYear(programYear)
  const metCount = visibleKeys.filter(k => prerequisites[k]).length
  const totalCount = visibleKeys.length
  // Unmet prereqs are the whole point of the panel — never let the user
  // collapse the list when something needs attention.
  const expanded = !allPrerequisitesMet || userExpanded
  const summaryText = `${metCount} of ${totalCount} prerequisites met`

  // #2907: Club Strength is shown for past program years only; the cut-off
  // lives in utils/clubStrengthAward.ts.
  const showClubStrength =
    clubStrengthQualifies === true && isClubStrengthAwardShown(programYear)
  const additionalAwardsVisible =
    showClubStrength ||
    leadershipExcellenceQualifies ||
    educationTrainingQualifies ||
    clubGrowthQualifies

  /* Every tier's gap (#2426), under the year's own Item 1490 ladder. The
     Distinguished row prefers the canonical analytics fields (#686).
     Null without a rankings row. */
  const tierRows = deriveRemainingByTier(programYear, ranking, {
    paidClubsRemaining: status.paidClubsRemaining,
    paymentsRemaining: status.paymentsRemaining,
    distinguishedClubsRemaining: status.distinguishedClubsRemaining,
  })

  /* The three headline integers are the next tier's row, so the tiles and
     the table agree by construction. When the next tier is Distinguished
     the canonical fields (#686) stand alone, so the tiles still render
     without a rankings row. (#840 / lessons 103, 104) */
  const nextRow = nextTierGap
    ? tierRows?.find(r => r.tier === nextTierGap.tier)
    : undefined
  const canonicalNext = nextTierGap?.tier === 'Distinguished'
  const paidClubsCount =
    (canonicalNext ? status.paidClubsRemaining : undefined) ??
    nextRow?.paidClubsRemaining ??
    null
  const paymentsCount =
    (canonicalNext ? status.paymentsRemaining : undefined) ??
    nextRow?.paymentsRemaining ??
    null
  const distinguishedClubsCount =
    (canonicalNext ? status.distinguishedClubsRemaining : undefined) ??
    nextRow?.distinguishedClubsRemaining ??
    null

  return (
    <div className="redesign-panel">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-bold text-gray-900 font-tm-headline">
            Distinguished District Status
          </h2>
          <p className="mt-0.5 text-xs uppercase tracking-wide text-gray-500 font-tm-body">
            Program Item 1490
          </p>
        </div>
        <span
          data-testid="distinguished-status-pill"
          className="inline-flex items-center gap-2 text-base font-semibold text-gray-900"
          aria-label={`Current tier: ${TIER_LABELS[currentTier]}`}
        >
          <span aria-hidden="true">{TIER_ICONS[currentTier]}</span>
          {TIER_LABELS[currentTier]}
        </span>
      </div>

      <div className="mb-4">
        {allPrerequisitesMet ? (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls="prerequisite-list"
            onClick={() => setUserExpanded(prev => !prev)}
            // min-h-11 = 44px touch target on mobile per WCAG 2.5.5.
            className="flex items-center gap-2 min-h-11 px-1 -mx-1 text-sm font-semibold font-tm-body text-tm-loyal-blue hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
          >
            <span aria-hidden="true">✓</span>
            {summaryText}
            <span aria-hidden="true" className="text-xs">
              {expanded ? '▴' : '▾'}
            </span>
          </button>
        ) : (
          <div
            role="status"
            className="flex items-center gap-2 text-sm font-semibold font-tm-body text-tm-true-maroon"
          >
            <span aria-hidden="true">⚠</span>
            {summaryText}
          </div>
        )}
        {expanded && (
          <ul
            id="prerequisite-list"
            className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1"
          >
            {visibleKeys.map(key => {
              const met = prerequisites[key]
              return (
                <li
                  key={key}
                  className="flex items-center gap-2 text-sm font-tm-body"
                >
                  <span
                    className={
                      met
                        ? 'text-tm-loyal-blue font-bold'
                        : 'text-tm-true-maroon font-bold'
                    }
                    aria-hidden="true"
                  >
                    {met ? '✓' : '✗'}
                  </span>
                  <span
                    className={
                      met ? 'text-gray-900' : 'text-gray-700 font-medium'
                    }
                  >
                    {PREREQUISITE_LABELS[key]}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {nextTierGap && (
        <div className="border-t border-gray-200 pt-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            {/* Phones show the short tier name so the heading and the toggle
                share one line: the full name wrapped beside the toggle on
                CI's Linux fonts and cost the 375 Overview a row it does not
                have (4007 > 4000, PAGE_MAX_H). The panel title already says
                "Distinguished District"; the heading's name stays whole. */}
            <h3
              aria-label={`Gap to ${TIER_LABELS[nextTierGap.tier]}`}
              className="text-sm font-semibold text-gray-700 font-tm-body"
            >
              <span aria-hidden="true" className="md:hidden">
                Gap to{' '}
                {nextTierGap.tier in TIER_ROW_LABELS
                  ? TIER_ROW_LABELS[nextTierGap.tier as DistrictRecognitionTier]
                  : TIER_LABELS[nextTierGap.tier]}
              </span>
              <span aria-hidden="true" className="hidden md:inline">
                Gap to {TIER_LABELS[nextTierGap.tier]}
              </span>
            </h3>
            {tierRows && (
              /* Phones only (#2426): the 375 Overview has no row to spare
                 (PAGE_MAX_H), so the table folds behind this toggle, which
                 shares the heading's row. -my-3 py-3 gives a 44px touch
                 target without adding height. */
              <button
                type="button"
                aria-expanded={allTiersOpen}
                aria-controls={TIER_GAPS_ID}
                onClick={() => setAllTiersOpen(prev => !prev)}
                className="md:hidden -my-3 py-3 px-1 text-sm font-semibold font-tm-body text-tm-loyal-blue whitespace-nowrap hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
              >
                Every tier{' '}
                <span aria-hidden="true" className="text-xs">
                  {allTiersOpen ? '▴' : '▾'}
                </span>
              </button>
            )}
          </div>
          {!allPrerequisitesMet && (
            <p className="text-xs text-tm-true-maroon mb-2 font-tm-body">
              ⚠ Prerequisites must be met before any tier can be earned
            </p>
          )}
          <div
            data-testid="distinguished-gap-tiles"
            className="grid grid-cols-1 md:grid-cols-3 gap-2"
          >
            {/* Headline integer is the canonical countdown to the next tier,
                matching the region row's "Remaining to Distinguished" cells.
                Percentage demoted to a sub-item. Labels mirror the region
                page exactly. (#840 / lesson 103) */}
            <GapTile
              label="Paid Clubs"
              count={paidClubsCount}
              gapPercent={nextTierGap.clubGrowthGap}
              unitSingular="club"
              unitPlural="clubs"
            />
            <GapTile
              label="Payments"
              count={paymentsCount}
              gapPercent={nextTierGap.paymentGrowthGap}
              unitSingular="payment"
              unitPlural="payments"
            />
            {/* Confirmed clubs (#304/#2221), the share card's noun (#2304).
                The KPI card above shows the same confirmed count (#2554), with
                provisional beside it. */}
            <GapTile
              label="Distinguished Clubs"
              count={distinguishedClubsCount}
              gapPercent={nextTierGap.distinguishedPercentGap}
              unitSingular="confirmed club"
              unitPlural="confirmed clubs"
              link={{
                href: DISTINGUISHED_COUNTS_METHODOLOGY_HREF,
                label: 'How we count',
              }}
            />
          </div>
          {/* One line from 768 up (#2390). Phones carry the "confirmed
              clubs" noun and the link only: this line would cost the 375
              page a row it does not have. */}
          <p
            data-testid="distinguished-gap-explainer"
            className="hidden md:block mt-2 text-xs text-gray-600 theme-dark:text-gray-400 font-tm-body"
          >
            Confirmed clubs only. The Distinguished Clubs card above shows the
            same confirmed count, with <ProvisionalWord note={false} /> clubs
            beside it.
          </p>
          {tierRows && (
            <div
              id={TIER_GAPS_ID}
              data-testid="distinguished-tier-gaps"
              className={`${allTiersOpen ? '' : 'hidden'} md:block mt-3 md:max-w-2xl`}
            >
              <TierGapTable tiers={tierRows.map(r => r.tier)} rows={tierRows} />
              <p className="mt-1 text-xs text-gray-600 theme-dark:text-gray-400 font-tm-body">
                Thresholds: District Recognition Program (
                <a
                  href={ITEM_1490_HREF}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-tm-loyal-blue underline"
                >
                  Item 1490
                </a>
                ), {programYear} rules.
              </p>
            </div>
          )}
        </div>
      )}

      {additionalAwardsVisible && (
        <div className="border-t border-gray-200 pt-4">
          <h3 className="text-sm font-semibold text-gray-700 mb-2 font-tm-body">
            Additional Awards Earned
          </h3>
          <div className="flex flex-wrap gap-2">
            {showClubStrength && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-full border bg-green-50 text-green-800 border-green-200"
                title={`Club Strength Award — ${clubStrengthGrowth?.toFixed(1)}% avg club size growth`}
              >
                <span aria-hidden="true">💪</span>
                Club Strength
                {clubStrengthGrowth != null &&
                  ` (+${clubStrengthGrowth.toFixed(1)}%)`}
              </span>
            )}
            {leadershipExcellenceQualifies && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-full border bg-purple-50 text-purple-800 border-purple-200"
                title={`Leadership Excellence — ${leadershipExcellenceYears} consecutive Distinguished years`}
              >
                <span aria-hidden="true">⭐</span>
                Leadership Excellence ({leadershipExcellenceYears}yr)
              </span>
            )}
            {/* Award names: DRP Item 1490 Rev. 07/2026 p. 16 (#2907). The
                old "Excellence in Education & Training" and "Excellence in
                Club Growth" names appear in no Item 1490 revision. */}
            {educationTrainingQualifies && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-full border bg-blue-50 text-blue-800 border-blue-200"
                title="District Program Quality Award"
              >
                <span aria-hidden="true">🎓</span>
                District Program Quality Award
              </span>
            )}
            {clubGrowthQualifies && (
              <span
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-full border bg-teal-50 text-teal-800 border-teal-200"
                title="District Club Growth Award"
              >
                <span aria-hidden="true">📈</span>
                District Club Growth Award
              </span>
            )}
          </div>
        </div>
      )}

      {leadershipExcellenceOnTrack && !leadershipExcellenceQualifies && (
        <p className="border-t border-gray-200 pt-4 text-sm text-gray-700 font-tm-body">
          <span aria-hidden="true">⭐</span> On track for Leadership Excellence:{' '}
          {leadershipExcellenceYears} consecutive Distinguished years so far,
          and tracking Distinguished this year. Awarded at the year-end close.
        </p>
      )}

      {membershipRetention && (
        <MembershipRetentionLine badge={membershipRetention} />
      )}
    </div>
  )
}
