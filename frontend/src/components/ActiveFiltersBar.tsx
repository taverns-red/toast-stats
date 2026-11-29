import React, { useRef, type RefObject } from 'react'
import { ColumnFilter, FilterState, SortField } from './filters/types'
import { describeActiveFilters } from '../utils/clubFilterDescribe'

export interface ActiveFiltersBarProps {
  filterState: FilterState
  setFilter: (field: SortField, filter: ColumnFilter | null) => void
  clearAllFilters: () => void
  /** Fields the reader can't see right now; their chips say "(hidden)". */
  hiddenFields?: ReadonlySet<string>
  /** The sort, when it is by a field the reader can't see. */
  hiddenSort?: { label: string; onClear: () => void } | undefined
  /** Where focus goes when removing a chip empties the bar, so it never
   *  drops to the page body (ClubsTable.hiddenSortChip.test.tsx). */
  focusWhenEmptyRef?: RefObject<HTMLElement | null>
}

const RemoveIcon: React.FC = () => (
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
)

/**
 * ActiveFiltersBar — the visible, removable summary of every active club filter
 * (#817, epic #818 Sprint 4 / table-ux-review §B4).
 *
 * Sprints 1–3 left the active filter set implicit: the preset chips lit up, the
 * Filters-drawer trigger carried a count badge, but a filter set INSIDE the
 * drawer (e.g. "Division contains A", "Members ≥ 20") was invisible once the
 * drawer closed. This bar makes the full set legible and individually
 * removable, reusing the shared `describeActiveFilters` so a chip here names a
 * filter exactly as the zero-results state does.
 *
 * It does not own filter state — it reads `filterState` and calls back through
 * the same `setFilter`/`clearAllFilters` the drawer and presets use (R11: one
 * filter state, more entry points, pipeline untouched).
 */
export const ActiveFiltersBar: React.FC<ActiveFiltersBarProps> = ({
  filterState,
  setFilter,
  clearAllFilters,
  hiddenFields,
  hiddenSort,
  focusWhenEmptyRef,
}) => {
  const listRef = useRef<HTMLUListElement>(null)
  const descriptors = describeActiveFilters(filterState)
  const chipCount = descriptors.length + (hiddenSort ? 1 : 0)
  if (chipCount === 0) return null

  // Focus the next chip's remove button, or the previous one at the end. The
  // chips are keyed, so that button survives the re-render.
  const removeChip = (button: HTMLElement, remove: () => void) => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>(
        '.clubs-active-filters__remove'
      ) ?? []
    )
    const at = buttons.indexOf(button)
    const neighbour = buttons[at + 1] ?? buttons[at - 1]
    remove()
    if (chipCount > 1 && neighbour) neighbour.focus()
    else focusWhenEmptyRef?.current?.focus()
  }

  const clearAll = () => {
    clearAllFilters()
    focusWhenEmptyRef?.current?.focus()
  }

  return (
    <div
      className="clubs-active-filters"
      role="region"
      aria-label={hiddenSort ? 'Active filters and sort' : 'Active filters'}
    >
      <span className="clubs-active-filters__label">Active:</span>
      <ul ref={listRef} className="clubs-active-filters__list">
        {hiddenSort && (
          <li key="sort" className="clubs-active-filters__chip">
            {/* One text run, so on a phone it wraps like a sentence rather
                than as two columns. */}
            <span className="clubs-active-filters__chip-value">
              <span className="clubs-active-filters__chip-label">
                Sorted by
              </span>{' '}
              {hiddenSort.label} (hidden)
            </span>
            <button
              type="button"
              className="clubs-active-filters__remove"
              aria-label={`Clear sort by ${hiddenSort.label}`}
              onClick={e => removeChip(e.currentTarget, hiddenSort.onClear)}
            >
              <RemoveIcon />
            </button>
          </li>
        )}
        {descriptors.map(({ field, label, value }) => (
          <li key={field} className="clubs-active-filters__chip">
            <span className="clubs-active-filters__chip-label">
              {hiddenFields?.has(field) ? `${label} (hidden):` : `${label}:`}
            </span>
            <span className="clubs-active-filters__chip-value">{value}</span>
            <button
              type="button"
              className="clubs-active-filters__remove"
              aria-label={`Remove ${label} filter`}
              onClick={e =>
                removeChip(e.currentTarget, () =>
                  setFilter(field as SortField, null)
                )
              }
            >
              <RemoveIcon />
            </button>
          </li>
        ))}
      </ul>
      {descriptors.length > 0 && (
        <button
          type="button"
          className="clubs-active-filters__clear-all"
          onClick={clearAll}
        >
          Clear all
        </button>
      )}
    </div>
  )
}
