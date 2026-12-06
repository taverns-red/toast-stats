/* MobileRowList (#1833, mobile epic #1827 Phase 1 — primitive).
 *
 * The phone pattern for "browse one entity at a time" data (review §5.2,
 * Lesson 105): a compact row instead of a 125–140 px card or an overflowing
 * table. Each row is
 *
 *   line 1  name (ellipsizes, or wraps to 2 lines with `wrapTitle`) ... chip ›
 *   line 2  two or three key numbers
 *   line 3  optional `detail`, only on rows that set it (up to 82 px)
 *
 * and the WHOLE row is one real <Link> to the entity's routed page (ADR-005,
 * CC-7), so long-press / open-in-new-tab work and there is no nested control.
 * Rows are 56–64 px (CSS contract in mobile-row-list.css). The chip is passed
 * in by the caller and must carry a glyph or text, not colour alone.
 *
 * Long lists: `groups` render as collapsed-by-default disclosure headers with
 * row counts (open state controlled by the caller so it can live in the URL,
 * R3 — or uncontrolled when the caller passes nothing); any list over 50 rows
 * shows 50, then "Show 25 more". Desktop callers keep their tables — this is
 * mounted only below 768 (`useIsMobile(768)`).
 */

import React, { useCallback, useId, useState } from 'react'
import { Link } from 'react-router-dom'

export interface MobileRow {
  /** Stable key. */
  id: string
  /** Routed destination for the whole row. Absent: a plain row with no
   *  chevron, for an item with no page to open. Such a row ignores
   *  `ariaLabel` (a plain div can't carry one) and `current`. */
  to?: string
  /** Router location state for the destination (e.g. back-link context). */
  state?: unknown
  /** Line 1: the entity's name. */
  title: string
  /** Line 1, right: status chip (glyph/text + colour, never colour alone). */
  chip?: React.ReactNode
  /**
   * A small control right after the chip, such as an info button (#3454).
   * A button can't sit inside the row's link, so it renders beside the link
   * in the same list item and is laid over line 2 after the chip, in tab
   * order after the row. Only for `chipPlacement="meta"` rows without
   * `detail`, whose line 2 is the bottom line; ignored otherwise.
   */
  chipAction?: React.ReactNode
  /**
   * Line 1, right after the name: a short word-flag (e.g. "Coach", #1968).
   * Like the chip it never shrinks — the name ellipsizes instead. It must be
   * words, not colour alone, and also be said in `ariaLabel` when one is set.
   */
  badge?: React.ReactNode
  /** Line 2: two or three key numbers. */
  meta?: React.ReactNode
  /**
   * Line 3, only on rows that need it: a fact that would not fit beside the
   * numbers without cutting them (the club tier, #3309). The row grows to
   * 82 px; rows without it keep the 56–64 px contract.
   */
  detail?: React.ReactNode
  /** Optional trailing visual before the chevron (e.g. a sparkline). */
  trailing?: React.ReactNode
  /** Accessible name override; defaults to the row's text content. */
  ariaLabel?: string
  /** DOM id on the row link (e.g. a deep-link scroll target). */
  domId?: string
  /** Marks the row as the current item (`aria-current` + highlight). */
  current?: boolean
  /** `to` is an off-site URL: a new-tab anchor, not a router link. */
  external?: boolean
}

export interface MobileRowGroup {
  id: string
  label: string
  rows: MobileRow[]
  /** Short status summary shown beside the count, e.g. health markers with
   *  counts. */
  summary?: React.ReactNode
  /** Accessible name for the group's toggle, e.g. "Division A, 18 clubs, 10
   *  need intervention, 5 vulnerable". A marker summary says nothing to a
   *  screen reader, so a group that has one should also give this (#2676). */
  accessibleName?: string
}

interface MobileRowListProps {
  /** Accessible name of the list (or group set). */
  label: string
  /** Plural noun for the "Show N more …" control. */
  noun?: string
  /** Flat rows. Ignored when `groups` is provided. */
  rows?: MobileRow[]
  /** Grouped rows — collapsed by default. */
  groups?: MobileRowGroup[]
  /** Controlled open groups. Omit for uncontrolled (local) state. */
  openGroupIds?: readonly string[]
  /** Called with a group id when its header is tapped (controlled mode). */
  onToggleGroup?: (id: string) => void
  /**
   * Where the chip sits. `'title'` (default) puts it beside the name on line 1
   * — right for short names (divisions). `'meta'` leads line 2 with it so a
   * long name (clubs) keeps the whole first line at 375 px.
   */
  chipPlacement?: 'title' | 'meta'
  /** Drop side borders/radius so the list can bleed to its panel's edges. */
  flush?: boolean
  /**
   * Let a long name wrap to two lines instead of ellipsizing (#2329) — for
   * lists whose names are the point of the row (club names on the Action
   * List). A wrapped row grows to 82 px; a one-line row is unchanged.
   */
  wrapTitle?: boolean
  /**
   * Row id that must be rendered even past the 50-row cap (e.g. a
   * `?highlight=` deep link) — the list reveals far enough to include it.
   */
  revealRowId?: string | undefined
}

export const INITIAL_VISIBLE_ROWS = 50
export const SHOW_MORE_STEP = 25

export const Chevron: React.FC<{ className: string }> = ({ className }) => (
  <svg
    className={className}
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    aria-hidden="true"
  >
    <path
      d="M6 3l5 5-5 5"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

type ChipPlacement = 'title' | 'meta'

const RowItem: React.FC<{ row: MobileRow; chipPlacement: ChipPlacement }> = ({
  row,
  chipPlacement,
}) => {
  // The chip action is laid over line 2, so it needs line 2 to be the
  // bottom line: chip on line 2, no line 3, and a link to sit beside.
  const action =
    row.chipAction != null &&
    row.chip != null &&
    chipPlacement === 'meta' &&
    row.detail == null &&
    row.to !== undefined
      ? row.chipAction
      : null
  const chip = row.chip != null && (
    <span className="mobile-row__chip">
      {row.chip}
      {/* Keeps room after the chip for the action laid over it. */}
      {action && <span className="mobile-row__action-space" />}
    </span>
  )
  const lines = row.detail != null ? ' mobile-row--three-line' : ''
  const className = `mobile-row${lines}${row.current ? ' mobile-row--current' : ''}`
  const body = (
    <>
      <span className="mobile-row__body">
        <span className="mobile-row__line1">
          <span className="mobile-row__title">{row.title}</span>
          {row.badge != null && (
            <span className="mobile-row__badge">{row.badge}</span>
          )}
          {chipPlacement === 'title' && chip}
        </span>
        {(row.meta != null || chipPlacement === 'meta') && (
          <span className="mobile-row__line2">
            {chipPlacement === 'meta' && chip}
            {row.meta != null && (
              <span className="mobile-row__meta">{row.meta}</span>
            )}
          </span>
        )}
        {row.detail != null && (
          <span className="mobile-row__line3">{row.detail}</span>
        )}
      </span>
      {row.trailing != null && (
        <span className="mobile-row__trailing">{row.trailing}</span>
      )}
      {row.to !== undefined && <Chevron className="mobile-row__chevron" />}
    </>
  )
  return (
    <li className={action ? 'mobile-row-item--action' : undefined}>
      {row.to === undefined ? (
        <div
          className={`mobile-row mobile-row--static${lines}`}
          data-testid="mobile-row"
          id={row.domId}
        >
          {body}
        </div>
      ) : row.external ? (
        <a
          href={row.to}
          target="_blank"
          rel="noopener noreferrer"
          className={className}
          data-testid="mobile-row"
          aria-label={row.ariaLabel ?? `${row.title} (opens in a new tab)`}
          id={row.domId}
        >
          {body}
        </a>
      ) : (
        <Link
          to={row.to}
          state={row.state}
          className={className}
          data-testid="mobile-row"
          aria-label={row.ariaLabel}
          id={row.domId}
          aria-current={row.current ? 'true' : undefined}
        >
          {body}
        </Link>
      )}
      {action && (
        // Beside the link, not in it: a button inside a link is invalid and
        // a tap on it would open the row. A hidden copy of the chip puts the
        // action exactly where the chip ends.
        <span className="mobile-row__action-layer">
          <span
            className="mobile-row__chip mobile-row__chip--ghost"
            aria-hidden="true"
          >
            {row.chip}
          </span>
          {action}
        </span>
      )}
    </li>
  )
}

/** A list of rows with the 50 → +25 "show more" step. */
const RowBlock: React.FC<{
  rows: MobileRow[]
  noun: string
  label?: string
  id?: string
  chipPlacement: ChipPlacement
  revealRowId?: string | undefined
}> = ({ rows, noun, label, id, chipPlacement, revealRowId }) => {
  const [shown, setVisible] = useState(INITIAL_VISIBLE_ROWS)
  // A deep-linked row past the cap is revealed (derived, so it also holds
  // when the rows arrive after the first render).
  const revealIndex = revealRowId
    ? rows.findIndex(r => r.id === revealRowId)
    : -1
  const visible = Math.max(shown, revealIndex + 1)
  const remaining = rows.length - visible
  const next = Math.min(SHOW_MORE_STEP, remaining)
  return (
    <>
      <ul className="mobile-row-list__rows" aria-label={label} id={id}>
        {rows.slice(0, visible).map(row => (
          <RowItem key={row.id} row={row} chipPlacement={chipPlacement} />
        ))}
      </ul>
      {remaining > 0 && (
        <button
          type="button"
          className="mobile-row-list__more"
          onClick={() => setVisible(visible + SHOW_MORE_STEP)}
        >
          Show {next} more {noun}
          <span className="mobile-row-list__more-count">
            {' '}
            ({remaining} hidden)
          </span>
        </button>
      )}
    </>
  )
}

export const MobileRowList: React.FC<MobileRowListProps> = ({
  label,
  noun = 'rows',
  rows = [],
  groups,
  openGroupIds,
  onToggleGroup,
  chipPlacement = 'title',
  flush = false,
  wrapTitle = false,
  revealRowId,
}) => {
  const rootClass = `mobile-row-list${flush ? ' mobile-row-list--flush' : ''}${
    wrapTitle ? ' mobile-row-list--wrap' : ''
  }`
  const baseId = useId()
  const [localOpen, setLocalOpen] = useState<readonly string[]>([])
  const controlled = openGroupIds !== undefined
  const open = controlled ? openGroupIds : localOpen

  const toggle = useCallback(
    (id: string) => {
      if (controlled) {
        onToggleGroup?.(id)
        return
      }
      setLocalOpen(prev =>
        prev.includes(id) ? prev.filter(g => g !== id) : [...prev, id]
      )
      onToggleGroup?.(id)
    },
    [controlled, onToggleGroup]
  )

  if (!groups) {
    return (
      <div className={rootClass}>
        <RowBlock
          rows={rows}
          noun={noun}
          label={label}
          chipPlacement={chipPlacement}
          revealRowId={revealRowId}
        />
      </div>
    )
  }

  return (
    <div className={rootClass} role="group" aria-label={label}>
      {groups.map((group, i) => {
        const isOpen = open.includes(group.id)
        const panelId = `${baseId}-g${i}`
        return (
          <section className="mobile-row-group" key={group.id}>
            <h3 className="mobile-row-group__heading">
              <button
                type="button"
                className="mobile-row-group__toggle"
                aria-expanded={isOpen}
                aria-controls={panelId}
                aria-label={group.accessibleName}
                onClick={() => toggle(group.id)}
              >
                <Chevron
                  className={`mobile-row-group__chevron${
                    isOpen ? ' mobile-row-group__chevron--open' : ''
                  }`}
                />
                <span className="mobile-row-group__label">{group.label}</span>
                {group.summary && (
                  <span className="mobile-row-group__summary">
                    {group.summary}
                  </span>
                )}
                <span className="mobile-row-group__count">
                  {group.rows.length}
                  <span className="sr-only"> {noun}</span>
                </span>
              </button>
            </h3>
            <div id={panelId} hidden={!isOpen}>
              {isOpen && (
                <RowBlock
                  rows={group.rows}
                  noun={noun}
                  label={`${group.label} ${noun}`}
                  chipPlacement={chipPlacement}
                />
              )}
            </div>
          </section>
        )
      })}
    </div>
  )
}

export default MobileRowList
