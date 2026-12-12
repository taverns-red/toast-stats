import React from 'react'
import type { ProgramYear } from '../utils/programYear'
import type { SnapshotDate } from '../types/snapshotDate'
import type {
  ProgramYearSetter,
  SnapshotDateSetter,
} from '../hooks/useUrlProgramYear'
import { USER_PICK } from '../hooks/useUrlProgramYear'
import { formatDisplayDate } from '../utils/dateFormatting'
import { computeFreshness, isFreshnessCurrent } from '../utils/dataFreshness'
import { Tooltip } from './Tooltip'
import {
  LATEST_DATE_LABEL_SIZER,
  latestDateLabel,
  latestDateLabelSizer,
} from '../utils/latestDateLabel'

/* Tight horizontal cluster — the freshness indicator, the PY picker and the
   date picker — shared by the club hero and every page header that carries
   the toolbar (landing, district, region(s), division, area, awards, clubs
   world/race). #2171: the indicator is plain text with its status dot, and
   the pickers are compact 32px controls; their look lives in
   styles/components/data-controls.css, re-toned on the club hero's navy. */

export interface DataControlsBarProps {
  /** The pinned snapshot date currently being viewed (the month-end during
   * closing). Also the fallback pill date when no as-of date is known. */
  latestSnapshotDate: string | undefined
  /** The "as of" date (sourceCsvDate) — shown in the pill when set, instead of
   * the pinned snapshot date (#1296). Falls back to latestSnapshotDate. */
  asOfDate?: string | undefined
  /** True when viewing the most recent available snapshot. DataControlsBar
   * derives the month-end reconciliation state itself via computeFreshness
   * (#1310) — a single source of truth so no consumer can render the pill in a
   * different freshness state than another. A finalized historical month-end
   * (isLatest=false) is never flagged as reconciling, and the pill then reads
   * "Data as of" with a neutral dot rather than "Data fresh" (#2635). Left
   * undefined, the pill keeps its "fresh" reading. */
  isLatest?: boolean
  /** True when the date on screen is the newest snapshot there is (for the
   * viewed scope), which is what earns "Data fresh". Defaults to `isLatest`
   * when omitted; a district whose newest snapshot lags the global scrape
   * passes true here while `isLatest` stays false (no reconciliation). */
  isNewestSnapshot?: boolean
  availableProgramYears: ProgramYear[]
  selectedProgramYear: ProgramYear
  /** Called with `USER_PICK` — a pick pushes a history entry (#2412). */
  onProgramYearChange: ProgramYearSetter
  availableDates: SnapshotDate[]
  selectedDate: SnapshotDate | undefined
  /** Called with `USER_PICK` — a pick pushes a history entry (#2412). */
  onDateChange: SnapshotDateSetter
  /** True when the page names the date on screen with no date picked
   * (#3288): the chip reads `resolvedDate` as "Nov 11, 2026 · latest" and
   * holds that width while it resolves. Off, it reads "Latest in PY". */
  namesResolvedDate?: boolean
  /** The date on screen, passed by the page that fetched it (R3). */
  resolvedDate?: string | undefined
  /** True when `resolvedDate` closes an ended program year: the chip then
   * reads "Jun 30, 2025 · year end" rather than "· latest". */
  resolvedYearEnded?: boolean
  /** Size the chip for the ending `resolvedYearEnded` says it shows, not for
   * the widest label. Only for a page whose `resolvedYearEnded` is final
   * before the toolbar renders; one that flips it after load would grow the
   * chip by 17px. Off, the sizer is always the widest label (#3440).
   * Enforced by DataControlsBar.test "keeps one sizer when resolvedYearEnded
   * flips after load". */
  sizerFollowsYearEnd?: boolean
  /** #922 — true while the query feeding latestSnapshotDate is still in
   * flight. On a cold load the rankings query usually resolves first, so
   * without this the toolbar paints 2-chip and rewraps (one row shorter on
   * mobile) when the pill lands — a real-user CLS hit. While pending, the
   * pill's slot is reserved with an aria-hidden placeholder. */
  freshnessPending?: boolean
}

// min-h-[44px]: the WCAG 2.5.5 / handoff 44px touch-target floor (#886, epic
// #888 Sprint 2). Each item keeps a 44px-tall box — the picker is a <label>
// with an inset-0 opacity-0 <select> overlay, so the overlay inherits the
// label's height (L111 family) — while #2171 draws the VISIBLE control as a
// 32px face inside it. The freshness item shares the floor so the row keeps
// one height and the landing skeleton's wrap geometry holds.
const ITEM_BASE = 'relative inline-flex items-center min-h-[44px]'

const FreshnessPill: React.FC<{
  date: string
  /** When set, the pill shows a month-end reconciliation state (#1296). */
  reconcilingMonthLabel?: string | undefined
  /** False when the date on screen is not the latest snapshot (#2635): the
   * pill then says "Data as of" with a neutral dot, never "fresh". */
  isCurrent?: boolean
}> = ({ date, reconcilingMonthLabel, isCurrent = true }) => {
  const reconciling = Boolean(reconcilingMonthLabel)
  const shownDate = formatDisplayDate(date)
  const meaning = reconciling
    ? `${reconcilingMonthLabel} month-end reconciliation: figures change daily until they're final. As of ${shownDate}.`
    : isCurrent
      ? `These are the newest figures, as of ${shownDate}.`
      : `Figures as of ${shownDate}. Newer figures exist.`
  return (
    <div
      data-testid="freshness-pill"
      data-reconciling={reconciling ? 'true' : undefined}
      className={`${ITEM_BASE} data-controls__fresh`}
    >
      {/* #3280 — the meaning opens from the pill itself (tap, keyboard,
          hover), so touch and keyboard users get it and no icon adds width.
          #2472: the visible label stays as short as "Data fresh · <date>",
          since every layout reserves FRESHNESS_PILL_WIDTH for it. The panel
          inherits the pill's nowrap, hence whitespace-normal. */}
      <Tooltip
        content={meaning}
        position="bottom"
        className="whitespace-normal"
      >
        <span className="inline-flex items-center gap-1.5">
          <span
            data-testid="freshness-dot"
            aria-hidden="true"
            className={`data-controls__dot ${
              reconciling
                ? 'bg-amber-500'
                : isCurrent
                  ? 'bg-green-500'
                  : 'bg-gray-400'
            }`}
          />
          <span>
            {reconciling
              ? `Reconciling · ${shownDate}`
              : isCurrent
                ? `Data fresh · ${shownDate}`
                : `Data as of · ${shownDate}`}
          </span>
        </span>
      </Tooltip>
    </div>
  )
}

/** #922 — width of the pill-slot placeholder rendered while the snapshot
 * date is pending. Matches the rendered indicator ("Data fresh · <Mon D,
 * YYYY>": 179px as a pill; 145px as #2171's plain text, measured on the PR
 * preview at 768 and 1280, Chromium) so the toolbar's wrap geometry is
 * settled from the first loaded paint. The landing renderShell skeleton
 * pins the same width (ACTIONS_SKELETON_WIDTHS.freshnessPill). */
export const FRESHNESS_PILL_WIDTH = 145

const FreshnessPillSkeleton: React.FC = () => (
  <div
    data-testid="freshness-pill-skeleton"
    aria-hidden="true"
    className={ITEM_BASE}
    style={{ width: FRESHNESS_PILL_WIDTH }}
  />
)

/* Native <select> under a compact picker face — keeps full keyboard a11y and
   platform popover behaviour without re-implementing dropdowns. The face
   draws a focus ring from the label's :focus-within (data-controls.css), so
   keyboard users still see focus on the invisible select (WCAG 2.4.7). */
const ChipSelect: React.FC<{
  testId: string
  ariaLabel: string
  value: string
  onChange: (value: string) => void
  display: React.ReactNode
  options: { value: string; label: string }[]
  /** Invisible text the face is at least as wide as. */
  sizer?: string | undefined
}> = ({ testId, ariaLabel, value, onChange, display, options, sizer }) => {
  const currentLabel = options.find(o => o.value === value)?.label
  return (
    <label
      data-testid={testId}
      className={`${ITEM_BASE} data-controls__picker cursor-pointer`}
    >
      <span className="data-controls__face">
        {sizer ? (
          <span className="data-controls__sized">
            <span>{display}</span>
            <span
              aria-hidden="true"
              data-testid={`${testId}-sizer`}
              className="data-controls__sizer"
            >
              {sizer}
            </span>
          </span>
        ) : (
          <span>{display}</span>
        )}
        <span aria-hidden="true" className="data-controls__caret">
          ▾
        </span>
      </span>
      <select
        data-testid={`${testId}-select`}
        aria-label={currentLabel ? `${ariaLabel}: ${currentLabel}` : ariaLabel}
        value={value}
        onChange={e => onChange(e.target.value)}
        // appearance-none + min-h-[44px]: the <select> IS the touch target, and
        // inset-0 sizes it to the label's PADDING box (44px − 2px border = 42px,
        // measured in both engines on PR #943). The floor must live on the
        // select; appearance-none opts out of native sizing so WebKit honours
        // min-height (Lesson 111). opacity-0 keeps it invisible — the ▾ caret
        // above is the affordance.
        className="absolute inset-0 opacity-0 cursor-pointer appearance-none min-h-[44px]"
      >
        {options.map(o => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

const formatPyShort = (py: ProgramYear): string =>
  `PY ${py.year}–${(py.year + 1).toString().slice(-2)}`

export const DataControlsBar: React.FC<DataControlsBarProps> = ({
  latestSnapshotDate,
  asOfDate,
  isLatest,
  isNewestSnapshot,
  availableProgramYears,
  selectedProgramYear,
  onProgramYearChange,
  availableDates,
  selectedDate,
  onDateChange,
  namesResolvedDate = false,
  resolvedDate,
  resolvedYearEnded = false,
  sizerFollowsYearEnd = false,
  freshnessPending = false,
}) => {
  // With a date picked, the date on screen is that pick, not the year's
  // newest, so the "latest" choice stays generic.
  const latestLabel = latestDateLabel(
    namesResolvedDate && !selectedDate ? resolvedDate : undefined,
    { yearEnded: resolvedYearEnded }
  )
  const sortedDates = [...availableDates].sort((a, b) => b.localeCompare(a))
  // Single source of truth for the pill (#1310): derive the display date and
  // the month-end reconciliation state here so every consumer only supplies raw
  // facts (asOfDate, the pinned snapshotDate, isLatest) and can't drift.
  const freshness = computeFreshness({
    asOfDate,
    snapshotDate: latestSnapshotDate,
    isLatest: isLatest ?? false,
  })
  const pillDate = freshness.displayDate
  const reconcilingMonthLabel = freshness.reconcilingMonthLabel

  return (
    <div
      role="toolbar"
      aria-label="Data controls"
      className="data-controls flex flex-wrap items-center gap-2"
    >
      {pillDate ? (
        <FreshnessPill
          date={pillDate}
          reconcilingMonthLabel={reconcilingMonthLabel}
          isCurrent={isFreshnessCurrent({ isLatest, isNewestSnapshot })}
        />
      ) : (
        freshnessPending && <FreshnessPillSkeleton />
      )}

      <ChipSelect
        testId="py-chip"
        ariaLabel="Program year"
        value={String(selectedProgramYear.year)}
        onChange={v => {
          const py = availableProgramYears.find(p => p.year === Number(v))
          if (py) onProgramYearChange(py, USER_PICK)
        }}
        display={formatPyShort(selectedProgramYear)}
        options={availableProgramYears.map(py => ({
          value: String(py.year),
          label: formatPyShort(py),
        }))}
      />

      <ChipSelect
        testId="date-chip"
        ariaLabel="Snapshot date"
        value={selectedDate ?? ''}
        onChange={v =>
          onDateChange(
            sortedDates.find(d => d === v),
            USER_PICK
          )
        }
        display={selectedDate ? formatDisplayDate(selectedDate) : latestLabel}
        sizer={
          namesResolvedDate
            ? sizerFollowsYearEnd
              ? latestDateLabelSizer(resolvedYearEnded)
              : LATEST_DATE_LABEL_SIZER
            : undefined
        }
        options={[
          { value: '', label: latestLabel },
          ...sortedDates.map(d => ({
            value: d,
            label: formatDisplayDate(d) ?? d,
          })),
        ]}
      />
    </div>
  )
}
