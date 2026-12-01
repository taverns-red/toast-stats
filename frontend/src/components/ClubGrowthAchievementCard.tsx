/**
 * ClubGrowthAchievementCard (#1476, epic #1473) — the District Club Growth
 * Achievement on the District Overview.
 *
 * Toastmasters International introduced this recognition for PY 2026-2027:
 * charter 3 or 5 new clubs by September 30, and 3, 5 or 10 by March 31. That
 * sentence is the entire published spec; the cumulative-from-July-1 reading
 * and the "highest tier reached" reading are operator rulings recorded on
 * #1473, and the copy below labels them as ours rather than TI's.
 *
 * ## What this component is responsible for
 *
 * Rendering four distinguishable answers per checkpoint, and never blurring
 * them into each other:
 *
 *  - **loading** — a structural skeleton holding the slot. The checkpoint
 *    reads resolve from a *separate, slower* query than the one that paints
 *    the page, so a null-until-data render pops the panel in from 0px and
 *    shoves the page down (#1105 / Lessons 107, 125, 158).
 *  - **pending** — the live race, and today the most valuable view: the
 *    running total, the next tier, a CLAMPED "N more" gap (never a signed
 *    delta — Lesson 102), and the deadline.
 *  - **settled** — the tier earned, or an explicit "no milestone reached",
 *    which is a different statement from "we could not tell".
 *  - **unavailable** — an explicit "not available", with the reason. This is
 *    the one that matters most: a missing checkpoint rendered as `0` or as an
 *    unreached tier is a plausible wrong number, and a plausible wrong number
 *    beats no number in visibility while losing badly on truth.
 *
 * ## What it deliberately does NOT do
 *
 * It does not fetch, and it does not decide which snapshot a checkpoint is
 * read from — `useClubGrowthMilestones` (#1475) owns that, including the rule
 * that a settled checkpoint is read from the first file after TI closed its
 * month (#3445) rather than recomputed from today's rankings. And it does
 * not re-derive the milestone thresholds, the checkpoint dates, or the
 * countdown: all three come out of
 * `resolveClubGrowthAchievement` (#1474), so the "N more" gap and the tier
 * that decides "earned" can never drift apart (Lesson 103).
 *
 * R3: `programYear` and `asOfDate` are passed by the parent, never re-derived
 * from response data.
 */
import React from 'react'

import {
  resolveClubGrowthAchievement,
  type ClubGrowthCheckpointId as PredicateCheckpointId,
  type ClubGrowthCheckpointState,
} from '../utils/clubGrowthAchievement'
import type { ClubGrowthCheckpoint as ClubGrowthCheckpointRead } from '../hooks/useClubGrowthMilestones'
import { CLUB_GROWTH_RECOGNITION } from './recognition/recognitionRegistry'

/** The rule-change log entry that documents this achievement (#1400 / #1474). */
const METHODOLOGY_HREF =
  '/methodology#py-2026-2027-district-club-growth-achievement'

export interface ClubGrowthAchievementCardProps {
  /** Program year, `"YYYY-YYYY"`, from the parent (R3). Gates the whole card. */
  programYear: string
  /**
   * The pinned snapshot date the page is displaying, from the parent (R3).
   * Decides which checkpoints have passed — the data's clock, not the wall's.
   */
  asOfDate: string | undefined
  /** Per-checkpoint reads from `useClubGrowthMilestones` (#1475). */
  checkpointReads: readonly ClubGrowthCheckpointRead[]
  /** True while those reads are still resolving. */
  isLoading?: boolean
  /**
   * The running charter total at `asOfDate`, from the rankings row the page
   * already holds (`newCharteredClubs`). Decides PENDING checkpoints only —
   * a settled one is read from its post-close file, never from today's number.
   * `null`/`undefined` means "not available", never "chartered nothing".
   */
  toDateCount?: number | null
  /**
   * The checkpoint reads wait for this card to near the viewport (#2513):
   * show the still placeholder at the skeleton's geometry.
   */
  held?: boolean
}

/**
 * The achievement's registry glyph (#1537) — the same mark the Awards page and
 * the rankings table use, so a reader learns one symbol. Decorative: the
 * heading text already names the achievement. Rendered identically in the
 * skeleton and the loaded card, so the heading line is the same height in
 * both and the swap cannot shift anything.
 */
const AchievementGlyph: React.FC = () => {
  const { Icon, id, accentVar } = CLUB_GROWTH_RECOGNITION
  return (
    <span
      aria-hidden="true"
      data-recognition={id}
      className="mr-1.5 inline-flex h-4 w-4 align-[-0.125em]"
      style={{ color: `var(${accentVar})` }}
    >
      <Icon className="h-4 w-4" />
    </span>
  )
}

/* ── Small pure helpers ──────────────────────────────────────────────────── */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/**
 * `2026-09-30` → `September 30, 2026`. Parsed from the string's own parts;
 * `new Date('YYYY-MM-DD')` is UTC-midnight but reads back in local time, which
 * rolls a month-end date back a day west of Greenwich.
 */
const formatFullDate = (iso: string): string => {
  const month = MONTHS[Number.parseInt(iso.slice(5, 7), 10) - 1]
  if (!month) return iso
  return `${month} ${Number.parseInt(iso.slice(8, 10), 10)}, ${iso.slice(0, 4)}`
}

/** `2026-09-30` → `September 30` — the deadline as the copy says it aloud. */
const formatMonthDay = (iso: string): string => {
  const month = MONTHS[Number.parseInt(iso.slice(5, 7), 10) - 1]
  if (!month) return iso
  return `${month} ${Number.parseInt(iso.slice(8, 10), 10)}`
}

const clubWord = (n: number): string => (n === 1 ? 'club' : 'clubs')

/** The hook's checkpoint id for a predicate checkpoint id. */
const READ_ID: Record<PredicateCheckpointId, ClubGrowthCheckpointRead['id']> = {
  september30: 'september',
  march31: 'march',
}

/**
 * Why a checkpoint has no count, in a sentence. Each hook reason keeps its own
 * wording so the reader can tell a missing file from a missing district from a
 * file too old to carry the field from one whose charter counts were never
 * populated (#1501) — four different things to go fix.
 */
const unavailableDetail = (
  read: ClubGrowthCheckpointRead | undefined
): string => {
  if (read?.status === 'unavailable') {
    switch (read.unavailableReason) {
      case 'snapshot-missing':
        return 'no snapshot was archived for this checkpoint.'
      case 'district-absent':
        return 'this district does not appear in the checkpoint’s data.'
      case 'count-absent':
        return 'the checkpoint’s data predates new-club charter counts.'
      case 'count-not-collected':
        return 'charter counts were not collected for this checkpoint’s snapshot.'
      default:
        break
    }
  }
  return 'the charter count for this district could not be read.'
}

/**
 * Provenance for a read whose date is not the checkpoint's own date.
 *
 * Two independent ways that happens, and both are legitimate: the file read
 * is not dated on the checkpoint (`isFallbackDate`: the post-close file,
 * #3445, or a prior one when no run landed on the deadline), and/or that
 * file's dashboard `sourceCsvDate` is later than its pinned date because of
 * month-end reconciliation. Say which, rather than quietly presenting the
 * number as if it were stamped on the deadline. A date is said once: an
 * as-of equal to the file's own date adds nothing.
 */
const provenanceText = (
  read: ClubGrowthCheckpointRead | undefined,
  checkpointDate: string
): string | null => {
  if (!read) return null
  const parts: string[] = []
  const readDate =
    read.isFallbackDate && read.resolvedFromDate
      ? read.resolvedFromDate
      : checkpointDate
  if (readDate !== checkpointDate) {
    parts.push(`read from the ${readDate} snapshot`)
  }
  const asOf = read.asOfDate?.slice(0, 10)
  if (asOf && asOf !== readDate) {
    parts.push(`dashboard as of ${asOf}`)
  }
  if (parts.length === 0) return null
  const sentence = parts.join(' · ')
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`
}

/* ── Chip styling ────────────────────────────────────────────────────────────
   Every utility used here already has a symmetric `[data-theme='dark']`
   override in `styles/dark-mode.css` — background AND foreground remap
   together, which is the failure mode Lesson 094 is about. No raw
   prefers-color-scheme variant (#715 — it misfires when the OS prefers dark
   but the app shows light), and no opacity-variant utility (those bake
   hardcoded rgba, R10 tripwire). */

const STATUS_CHIP: Record<string, string> = {
  earned: 'bg-tm-true-maroon text-white border-tm-true-maroon',
  pending: 'bg-tm-loyal-blue-10 text-tm-loyal-blue border-tm-loyal-blue',
  none: 'bg-gray-100 text-gray-700 border-gray-300',
  unknown: 'bg-gray-50 text-gray-600 border-gray-300 border-dashed',
}

type MilestoneState = 'reached' | 'unreached' | 'unavailable'

const MILESTONE_CHIP: Record<MilestoneState, string> = {
  reached: 'bg-tm-true-maroon text-white border-tm-true-maroon font-semibold',
  unreached: 'bg-gray-100 text-gray-700 border-gray-300',
  unavailable: 'bg-gray-50 text-gray-600 border-gray-300 border-dashed',
}

const MILESTONE_STATE_LABEL: Record<MilestoneState, string> = {
  reached: 'reached',
  unreached: 'not reached',
  unavailable: 'not available',
}

/* ── Sub-components ──────────────────────────────────────────────────────── */

const MilestoneChips: React.FC<{
  baseId: PredicateCheckpointId
  milestones: readonly number[]
  /** `undefined` = unknowable; do NOT compare a missing count against a tier. */
  count: number | undefined
}> = ({ baseId, milestones, count }) => (
  <ul
    data-testid={`club-growth-milestones-${baseId}`}
    className="mt-3 flex flex-wrap items-center gap-1.5"
  >
    {milestones.map(milestone => {
      const state: MilestoneState =
        count === undefined
          ? 'unavailable'
          : count >= milestone
            ? 'reached'
            : 'unreached'
      return (
        <li
          key={milestone}
          data-testid={`club-growth-milestone-${baseId}-${milestone}`}
          data-state={state}
          className={`inline-flex min-w-8 items-center justify-center rounded-full border px-2.5 py-1 text-xs tabular-nums font-tm-body ${MILESTONE_CHIP[state]}`}
        >
          <span aria-hidden="true">{milestone}</span>
          <span className="sr-only">
            {milestone} {clubWord(milestone)} — {MILESTONE_STATE_LABEL[state]}
          </span>
        </li>
      )
    })}
  </ul>
)

const CheckpointBlock: React.FC<{
  state: ClubGrowthCheckpointState
  read: ClubGrowthCheckpointRead | undefined
}> = ({ state, read }) => {
  const base = `club-growth-checkpoint-${state.id}`
  const provenance = provenanceText(read, state.date)

  const statusKey =
    state.status === 'unknown'
      ? 'unknown'
      : state.status === 'pending'
        ? 'pending'
        : state.milestoneReached !== null
          ? 'earned'
          : 'none'

  const statusLabel = {
    unknown: 'Not available',
    pending: 'In progress',
    earned: 'Milestone earned',
    none: 'No milestone',
  }[statusKey]

  return (
    <li
      data-testid={base}
      data-status={state.status}
      className="rounded-md border border-gray-200 px-3 py-3"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="text-sm font-semibold text-gray-900 font-tm-body">
          By {formatFullDate(state.date)}
        </h3>
        <span
          data-testid={`${base}-status`}
          className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold font-tm-body ${STATUS_CHIP[statusKey]}`}
        >
          {statusLabel}
        </span>
      </div>

      {/* The data row. `min-h-11` is the 44px floor the rest of the app sizes
          interactive rows on; the block's height otherwise emerges from the
          same CSS in every state, so the loading → loaded → unavailable swaps
          don't move the page (Lessons 125, 158). */}
      <div className="mt-2 min-h-11">
        {state.status === 'unknown' ? (
          <p
            data-testid={`${base}-unavailable`}
            className="text-sm text-gray-700 font-tm-body"
          >
            Not available — {unavailableDetail(read)}
          </p>
        ) : (
          <>
            <p className="flex items-baseline gap-1.5">
              <span
                data-testid={`${base}-count`}
                className="text-2xl font-bold text-gray-900 font-tm-headline tabular-nums"
              >
                {state.count}
              </span>
              <span className="text-xs text-gray-600 font-tm-body">
                new {clubWord(state.count)} chartered
                {state.status === 'pending' ? ' so far' : ''}
              </span>
            </p>
            {state.status === 'pending' ? (
              state.nextMilestone !== null ? (
                <p
                  data-testid={`${base}-remaining`}
                  className="mt-1 text-sm text-gray-700 font-tm-body"
                >
                  {state.remaining} more by {formatMonthDay(state.date)} to
                  reach the {state.nextMilestone}-club milestone
                </p>
              ) : (
                <p
                  data-testid={`${base}-remaining`}
                  className="mt-1 text-sm text-gray-700 font-tm-body"
                >
                  Every milestone for this checkpoint is reached — confirmed
                  after {formatMonthDay(state.date)}
                </p>
              )
            ) : state.milestoneReached !== null ? (
              <p
                data-testid={`${base}-earned`}
                className="mt-1 text-sm font-semibold text-tm-true-maroon font-tm-body"
              >
                Milestone earned: {state.milestoneReached} new{' '}
                {clubWord(state.milestoneReached)}
              </p>
            ) : (
              <p
                data-testid={`${base}-none`}
                className="mt-1 text-sm text-gray-700 font-tm-body"
              >
                No milestone reached by {formatMonthDay(state.date)}
              </p>
            )}
          </>
        )}
      </div>

      <MilestoneChips
        baseId={state.id}
        milestones={state.milestones}
        count={state.status === 'unknown' ? undefined : state.count}
      />

      {provenance && (
        <p
          data-testid={`${base}-provenance`}
          className="mt-2 text-xs text-gray-600 font-tm-body"
        >
          {provenance}
        </p>
      )}
    </li>
  )
}

/** The published rule and our reading of it — static copy, rendered verbatim
 *  by the skeleton too so it wraps identically (#1647, Lesson 107). */
const RuleCopy: React.FC = () => (
  <>
    <p className="text-sm text-gray-700 font-tm-body">
      Toastmasters International recognises districts that charter 3 or 5 new
      clubs by September 30, and 3, 5 or 10 new clubs by March 31.
    </p>
    {/* The announcement above is the whole published rule. Everything in this
        line is our reading of it (#1473 A2/A3) and says so. */}
    <p className="mt-1 text-xs text-gray-600 font-tm-body">
      We read the counts as cumulative from July 1 — so the March total includes
      the clubs already counted in September — and show the highest milestone
      reached at each checkpoint.
    </p>
  </>
)

/** False inside a held placeholder (#2513): same geometry, no pulse. */
const PulseContext = React.createContext(true)

/** A text-shaped placeholder: the text is laid out (so it wraps like the
 *  loaded copy) but painted as a pulsing bar. */
const GhostText: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const pulse = React.useContext(PulseContext)
  return (
    <span
      className={`${pulse ? 'animate-pulse ' : ''}rounded bg-gray-200 theme-dark:bg-gray-700 text-transparent`}
    >
      {children}
    </span>
  )
}

/**
 * Structural skeleton (Lessons 107, 158): reuse the real chrome — the
 * `redesign-panel` wrapper, the static title, caption, methodology-link slot
 * and rule copy, the two-up checkpoint grid and each block's border/padding.
 * The data rows are the loaded block's own rows with representative copy
 * painted as text-shaped bars, built from the year's real checkpoint dates and
 * milestones. Total height is never stated, so it emerges from the same CSS
 * that sizes the loaded card at every breakpoint and in dark mode. The old
 * skeleton drew the rule copy as two short bars and omitted the 44px link,
 * so the card grew 47px (desktop) to 223px (mobile) when it loaded (#1647).
 */
const ClubGrowthAchievementCardSkeleton: React.FC<{
  checkpoints: readonly ClubGrowthCheckpointState[]
  /** Still (no pulse) while the checkpoint reads wait for the viewport (#2513). */
  held?: boolean
}> = ({ checkpoints, held = false }) => (
  <PulseContext.Provider value={!held}>
    <div
      className="redesign-panel print-held-card"
      aria-hidden="true"
      data-testid={
        held ? 'club-growth-held' : 'club-growth-achievement-skeleton'
      }
    >
      <p className="print-held-note font-tm-body">
        Still loading. Print again in a moment to include this card.
      </p>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div>
          <h2 className="text-lg font-bold text-gray-900 font-tm-headline">
            <AchievementGlyph />
            Club Growth Achievement
          </h2>
          <p className="mt-0.5 text-xs uppercase tracking-wide text-gray-500 font-tm-body">
            New clubs chartered
          </p>
        </div>
        <span
          data-testid="club-growth-skeleton-link"
          className="inline-flex min-h-11 items-center text-xs font-semibold font-tm-body"
        >
          <GhostText>How this is measured</GhostText>
        </span>
      </div>
      <RuleCopy />
      <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">
        {checkpoints.map(state => (
          <div
            key={state.id}
            data-testid="club-growth-skeleton-checkpoint"
            className="rounded-md border border-gray-200 px-3 py-3"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="text-sm font-semibold font-tm-body">
                <GhostText>By {formatFullDate(state.date)}</GhostText>
              </h3>
              <span className="inline-flex items-center rounded-full border border-gray-200 px-2.5 py-1 text-xs font-semibold font-tm-body">
                <GhostText>In progress</GhostText>
              </span>
            </div>
            <div className="mt-2 min-h-11">
              <p className="flex items-baseline gap-1.5">
                <span className="text-2xl font-bold font-tm-headline tabular-nums">
                  <GhostText>0</GhostText>
                </span>
                <span className="text-xs font-tm-body">
                  <GhostText>new clubs chartered so far</GhostText>
                </span>
              </p>
              <p className="mt-1 text-sm font-tm-body">
                <GhostText>
                  {state.milestones[0] ?? 3} more by{' '}
                  {formatMonthDay(state.date)} to reach the{' '}
                  {state.milestones[0] ?? 3}-club milestone
                </GhostText>
              </p>
            </div>
            <ul className="mt-3 flex flex-wrap items-center gap-1.5">
              {state.milestones.map(milestone => (
                <li
                  key={milestone}
                  className="inline-flex min-w-8 items-center justify-center rounded-full border border-gray-200 px-2.5 py-1 text-xs tabular-nums font-tm-body"
                >
                  <GhostText>{milestone}</GhostText>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  </PulseContext.Provider>
)

/* ── The card ────────────────────────────────────────────────────────────── */

export const ClubGrowthAchievementCard: React.FC<
  ClubGrowthAchievementCardProps
> = ({
  programYear,
  asOfDate,
  checkpointReads,
  isLoading,
  toDateCount,
  held = false,
}) => {
  const readFor = (id: ClubGrowthCheckpointRead['id']) =>
    checkpointReads.find(r => r.id === id)

  // A settled checkpoint's count comes ONLY from a `resolved` read of that
  // checkpoint's post-close file, or its own file when that can't answer
  // (#3445). `undefined` (unavailable, or still loading) stays undefined all
  // the way to the predicate, which turns it into `unknown` — never into 0.
  const settledCount = (
    read: ClubGrowthCheckpointRead | undefined
  ): number | undefined =>
    read?.status === 'resolved' && typeof read.newCharteredClubs === 'number'
      ? read.newCharteredClubs
      : undefined

  const sep30Count = settledCount(readFor('september'))
  const mar31Count = settledCount(readFor('march'))

  const result = resolveClubGrowthAchievement({
    programYear,
    asOfDate: asOfDate ?? '',
    ...(sep30Count !== undefined && { sep30Count }),
    ...(mar31Count !== undefined && { mar31Count }),
    ...(toDateCount !== undefined && toDateCount !== null && { toDateCount }),
  })

  // A1/A5: before PY 2026-2027 the achievement did not exist, so there is
  // nothing to show and nothing to reserve — not an empty shell, not a zeroed
  // card, not "not earned". Absent. This is the FIRST gate: it must win over
  // the loading branch too.
  if (!result.applicable) return null

  const loading =
    isLoading === true ||
    checkpointReads.length === 0 ||
    checkpointReads.some(r => r.status === 'loading')

  if (loading || held)
    return (
      <ClubGrowthAchievementCardSkeleton
        checkpoints={result.checkpoints}
        held={held}
      />
    )

  // Past this point the card never returns null: every remaining state —
  // settled, pending, unavailable — renders the same outer geometry, so no
  // transition between them shifts the page (Lesson 125).
  return (
    <section
      className="redesign-panel"
      data-testid="club-growth-achievement"
      aria-labelledby="club-growth-achievement-title"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
        <div>
          <h2
            id="club-growth-achievement-title"
            className="text-lg font-bold text-gray-900 font-tm-headline"
          >
            <AchievementGlyph />
            Club Growth Achievement
          </h2>
          <p className="mt-0.5 text-xs uppercase tracking-wide text-gray-500 font-tm-body">
            New clubs chartered · {result.programYear}
          </p>
        </div>
        <a
          href={METHODOLOGY_HREF}
          className="inline-flex min-h-11 items-center text-xs font-semibold text-tm-loyal-blue font-tm-body hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded"
        >
          How this is measured
        </a>
      </div>

      <RuleCopy />

      <ul
        data-testid="club-growth-checkpoints"
        className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3"
      >
        {result.checkpoints.map(state => (
          <CheckpointBlock
            key={state.id}
            state={state}
            read={readFor(READ_ID[state.id])}
          />
        ))}
      </ul>
    </section>
  )
}

export default ClubGrowthAchievementCard
