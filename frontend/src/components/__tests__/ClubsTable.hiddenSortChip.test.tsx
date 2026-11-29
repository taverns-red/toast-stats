/**
 * A sort or filter on something the phone rows don't show gets a chip (#3272).
 *
 * From 768 up the sorted or filtered column is revealed instead
 * (ClubsTable.layout.test.tsx), so no chip is needed there.
 */

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { ClubsTable } from '../ClubsTable'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'
import type { FilterState } from '../filters/types'
import { stubViewportWidth } from '../../test-utils/viewportMatchMedia'
import { SHORT_LANDSCAPE_QUERY } from '../../utils/contextBar'

const makeClub = (over: Partial<ClubTrend> = {}): ClubTrend => ({
  clubId: 'c1',
  clubName: 'Alpha Club',
  divisionId: 'div-1',
  divisionName: 'A',
  areaId: 'area-1',
  areaName: '1',
  distinguishedLevel: 'NotDistinguished',
  currentStatus: 'thriving',
  riskFactors: [],
  membershipTrend: [{ date: '2026-03-01T00:00:00.000Z', count: 20 }],
  dcpGoalsTrend: [{ date: '2026-03-01T00:00:00.000Z', goalsAchieved: 5 }],
  ...over,
})

const CLUBS = [makeClub(), makeClub({ clubId: 'c2', clubName: 'Bravo Club' })]

const renderTable = (props: Partial<ComponentProps<typeof ClubsTable>> = {}) =>
  render(
    <MemoryRouter initialEntries={['/district/61/clubs']}>
      <ClubsTable clubs={CLUBS} districtId="61" isLoading={false} {...props} />
    </MemoryRouter>
  )

const yearsFilter: FilterState = {
  yearsChartered: {
    field: 'yearsChartered',
    type: 'numeric',
    value: [2, null],
  },
}

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('sorted by something the phone rows do not show (#3272)', () => {
  it('shows a "Sorted by New members (hidden)" chip', () => {
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
    })
    const bar = screen.getByRole('region', { name: 'Active filters and sort' })
    expect(bar).toHaveTextContent('Sorted by New members (hidden)')
  })

  it('clears the sort back to club name when the chip is removed', async () => {
    const user = userEvent.setup()
    const onSortChange = vi.fn()
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
      onSortChange,
    })
    await user.click(
      screen.getByRole('button', { name: 'Clear sort by New members' })
    )
    expect(onSortChange).toHaveBeenCalledWith('name', 'asc')
    expect(screen.queryByText(/Sorted by/)).toBeNull()
  })

  it('shows no chip when the rows show what they are sorted by', () => {
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'membership',
      initialSortDirection: 'desc',
    })
    expect(screen.queryByText(/Sorted by/)).toBeNull()
  })

  it('shows no chip from 768 up, where the sorted column is revealed', () => {
    stubViewportWidth(1024)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
    })
    expect(screen.queryByText(/Sorted by/)).toBeNull()
  })
})

describe('filtered by something the phone rows do not show (#3272)', () => {
  it('marks the filter chip "(hidden)"', () => {
    stubViewportWidth(375)
    renderTable({ initialFilterState: yearsFilter })
    const bar = screen.getByRole('region', { name: 'Active filters' })
    const chip = within(bar)
      .getByText(/^Years/)
      .closest('li')!
    expect(chip).toHaveTextContent('Years (hidden):')
  })

  it('does not mark the chip from 768 up, where the column is revealed', () => {
    stubViewportWidth(1024)
    renderTable({ initialFilterState: yearsFilter })
    const bar = screen.getByRole('region', { name: 'Active filters' })
    expect(bar).not.toHaveTextContent('(hidden)')
  })

  it('does not mark a filter the phone rows show', () => {
    stubViewportWidth(375)
    renderTable({
      initialFilterState: {
        membership: {
          field: 'membership',
          type: 'numeric',
          value: [10, null],
        },
      },
    })
    const bar = screen.getByRole('region', { name: 'Active filters' })
    expect(bar).not.toHaveTextContent('(hidden)')
  })
})

describe('the Coach badge counts as shown on phones (#3272 review)', () => {
  it('does not mark a coach filter "(hidden)"', () => {
    stubViewportWidth(375)
    renderTable({
      initialFilterState: {
        coach: {
          field: 'coach',
          type: 'categorical',
          value: ['Active'],
          operator: 'in',
        },
      },
    })
    const bar = screen.getByRole('region', { name: 'Active filters' })
    expect(bar).toHaveTextContent('Coach:')
    expect(bar).not.toHaveTextContent('(hidden)')
  })
})

const neededFilter: FilterState = {
  membersNeeded: {
    field: 'membersNeeded',
    type: 'numeric',
    value: [1, null],
  },
}

describe('Clear all with a hidden sort (#3272 review)', () => {
  it('clears the filters and the hidden sort', async () => {
    const user = userEvent.setup()
    const onSortChange = vi.fn()
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
      initialFilterState: neededFilter,
      onSortChange,
    })
    await user.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(onSortChange).toHaveBeenCalledWith('name', 'asc')
    expect(screen.queryByText(/Sorted by/)).toBeNull()
  })
})

describe('focus after removing a chip (#3272 review)', () => {
  it('moves to Filter & sort when the sort chip was the only chip', async () => {
    const user = userEvent.setup()
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
    })
    await user.click(
      screen.getByRole('button', { name: 'Clear sort by New members' })
    )
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Filter & sort' })
    )
  })

  it('moves to the Filters button when the last filter chip goes', async () => {
    const user = userEvent.setup()
    stubViewportWidth(1024)
    renderTable({ initialFilterState: neededFilter })
    await user.click(
      screen.getByRole('button', { name: 'Remove Needed filter' })
    )
    expect(document.activeElement).toHaveClass('clubs-filters-trigger')
  })

  it('moves to the next chip when other chips remain', async () => {
    const user = userEvent.setup()
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
      initialFilterState: neededFilter,
    })
    await user.click(
      screen.getByRole('button', { name: 'Clear sort by New members' })
    )
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: 'Remove Needed filter' })
    )
  })

  it('moves to Filter & sort after Clear all', async () => {
    const user = userEvent.setup()
    stubViewportWidth(375)
    renderTable({ initialFilterState: neededFilter })
    await user.click(screen.getByRole('button', { name: 'Clear all' }))
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: /^Filter & sort/ })
    )
  })
})

describe('short landscape uses the phone rows (#3272 review)', () => {
  it('shows the hidden-sort chip', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query === SHORT_LANDSCAPE_QUERY,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )
    const target = document.createElement('div')
    document.body.appendChild(target)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
      compactToolbarTarget: target,
    })
    const bar = screen.getByRole('region', { name: 'Active filters and sort' })
    expect(bar).toHaveTextContent('Sorted by New members (hidden)')
    target.remove()
  })
})

describe('coach filters the rows can only partly show (#3272 re-review)', () => {
  it('marks a "Completed" coach filter "(hidden)": rows mark active coaches only', () => {
    stubViewportWidth(375)
    renderTable({
      initialFilterState: {
        coach: {
          field: 'coach',
          type: 'categorical',
          value: ['Completed'],
          operator: 'in',
        },
      },
    })
    const bar = screen.getByRole('region', { name: 'Active filters' })
    expect(bar).toHaveTextContent('Coach (hidden):')
  })
})

describe('the bar names the sort when it holds one (#3272 re-review)', () => {
  it('is called "Active filters and sort" with a sort chip', () => {
    stubViewportWidth(375)
    renderTable({
      initialSortField: 'newMembers',
      initialSortDirection: 'desc',
    })
    expect(
      screen.getByRole('region', { name: 'Active filters and sort' })
    ).toBeInTheDocument()
  })
})
