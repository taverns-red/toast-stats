/**
 * Division / Area club mini-tables — mobile status-chip treatment (#871, CC-4).
 *
 * These two mini-tables rendered the raw `currentStatus` enum
 * ("intervention-required") as `whitespace-nowrap` text that clips to
 * "interv…" at 375px. At <768px they must instead render a StatusChip
 * (`.clubs-status-pill`), with the desktop rendering left unchanged
 * ("Desktop unchanged" acceptance criterion).
 *
 * `useIsMobile` is mocked per-test so we exercise both the <768px (chip) and
 * the >=768px (unchanged raw text) branches without a layout engine.
 */
import React from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'
import DivisionPage from '../DivisionPage'
import AreaPage from '../AreaPage'

const mockUseIsMobile = vi.fn(() => false)
vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => mockUseIsMobile(),
}))

// DivisionPage now also reads the raw snapshot for the shared
// DivisionPerformanceCard (#1015). This suite only exercises the club
// mini-table de-table behaviour, so stub the snapshot query as "no data" —
// the recognition card is absent and the club list (under test) renders.
// PY-selector wiring (#1302): DivisionPage/AreaPage now own program-year state
// via useDistrictProgramYearControls. Mock its two dependencies so these tests
// stay provider-free and PY-agnostic (fixed to the snapshot's PY 2025-2026).
vi.mock('../../hooks/useDistrictData', () => ({
  useDistrictCachedDates: () => ({
    data: {
      districtId: '61',
      dates: ['2026-03-15'],
      count: 1,
      dateRange: { startDate: '2026-03-15', endDate: '2026-03-15' },
    },
  }),
}))
vi.mock('../../hooks/useUrlProgramYear', async () => {
  const { getProgramYear } = await import('../../utils/programYear')
  return {
    useUrlProgramYear: () => ({
      selectedProgramYear: getProgramYear(2025),
      setSelectedProgramYear: () => {},
      selectedDate: undefined,
      setSelectedDate: () => {},
    }),
  }
})

// The freshness pill reads the GLOBAL as-of date (#1321). These tests are
// deliberately provider-free and assert recognition data, not the pill, so stub
// it rather than stand up a QueryClientProvider.
vi.mock('../../hooks/useLatestAsOfDate', () => ({
  useGlobalFreshness: () => ({ asOfDate: undefined, isLatest: false }),
}))

vi.mock('../../hooks/useMembershipData', () => ({
  useDistrictStatistics: vi.fn(() => ({
    data: undefined,
    isLoading: false,
    error: null,
  })),
}))

const CLUB: ClubTrend = {
  clubId: 'c1',
  clubName: 'Limestone City Club',
  divisionId: 'A',
  divisionName: 'Division A',
  areaId: '01',
  areaName: 'Area 01',
  distinguishedLevel: 'NotDistinguished',
  currentStatus: 'vulnerable',
  riskFactors: [],
  membershipTrend: [{ date: '2025-07-15', count: 18 }],
  dcpGoalsTrend: [{ date: '2025-07-15', goalsAchieved: 3 }],
}

vi.mock('../../hooks/useDistrictAnalytics', async () => {
  const actual = await vi.importActual<
    typeof import('../../hooks/useDistrictAnalytics')
  >('../../hooks/useDistrictAnalytics')
  return {
    ...actual,
    useDistrictAnalytics: vi.fn(() => ({
      data: { allClubs: [CLUB] },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    })),
  }
})

function renderDivision() {
  return render(
    <MemoryRouter initialEntries={['/district/61/division/A']}>
      <Routes>
        <Route
          path="/district/:districtId/division/:divId"
          element={<DivisionPage />}
        />
      </Routes>
    </MemoryRouter>
  )
}

function renderArea() {
  return render(
    <MemoryRouter initialEntries={['/district/61/division/A/area/01']}>
      <Routes>
        <Route
          path="/district/:districtId/division/:divId/area/:areaId"
          element={<AreaPage />}
        />
      </Routes>
    </MemoryRouter>
  )
}

afterEach(() => {
  cleanup()
  mockUseIsMobile.mockReturnValue(false)
})

describe('Division/Area status chip at <768px (#871 CC-4)', () => {
  it('DivisionPage de-tables to compact rows (#1833) with a health label on mobile', () => {
    mockUseIsMobile.mockReturnValue(true)
    const { container } = renderDivision()
    // de-tabled: no wide table that would clip the chip at 375px
    expect(container.querySelector('table')).toBeNull()
    expect(container.querySelector('.mobile-row')).not.toBeNull()
    // #3309: the phone row uses the table's health cell, as the legend shows.
    const health = container.querySelector('.mobile-row .dt-health')
    expect(health).not.toBeNull()
    expect(health?.querySelector('svg[data-marker]')).toHaveAttribute(
      'data-marker',
      'vulnerable'
    )
    expect(health).toHaveTextContent('Vulnerable')
    // raw enum must not leak
    expect(container.textContent).not.toContain('vulnerable')
  })

  it('DivisionPage desktop table states health in words, never a raw slug (#2639)', () => {
    mockUseIsMobile.mockReturnValue(false)
    const { container } = renderDivision()
    expect(container.querySelector('table')).not.toBeNull()
    expect(container.querySelector('.clubs-status-pill')).toBeNull()
    expect(container.textContent).toContain('Vulnerable')
    for (const cell of container.querySelectorAll('td')) {
      expect(cell.textContent ?? '').not.toMatch(/^[a-z]+(-[a-z]+)+$/)
      expect(cell.textContent ?? '').not.toBe('vulnerable')
    }
  })

  it('DivisionPage desktop table names the column "Health" and scopes every header (#2639)', () => {
    mockUseIsMobile.mockReturnValue(false)
    const { container } = renderDivision()
    const heads = [...container.querySelectorAll('th')]
    expect(heads.map(h => h.textContent?.trim())).toContain('Health')
    expect(heads.map(h => h.textContent?.trim())).not.toContain('Status')
    // Column headers scope=col; club names are row headers (#2718).
    for (const th of heads)
      expect(th).toHaveAttribute('scope', th.closest('thead') ? 'col' : 'row')
    // Named by its caption (#2718), not an aria-label.
    expect(container.querySelector('table')).toHaveAccessibleName()
  })

  it('AreaPage de-tables to compact rows (#1833) with a health label on mobile', () => {
    mockUseIsMobile.mockReturnValue(true)
    const { container } = renderArea()
    expect(container.querySelector('table')).toBeNull()
    const health = container.querySelector('.mobile-row .dt-health')
    expect(health).not.toBeNull()
    expect(health?.querySelector('svg[data-marker]')).toHaveAttribute(
      'data-marker',
      'vulnerable'
    )
    expect(
      within(health as HTMLElement).getByText('Vulnerable')
    ).toBeInTheDocument()
  })

  it('AreaPage desktop table states health in words, never a raw slug (#2639)', () => {
    mockUseIsMobile.mockReturnValue(false)
    const { container } = renderArea()
    expect(container.querySelector('table')).not.toBeNull()
    expect(container.querySelector('.clubs-status-pill')).toBeNull()
    expect(container.textContent).toContain('Vulnerable')
    for (const cell of container.querySelectorAll('td')) {
      expect(cell.textContent ?? '').not.toMatch(/^[a-z]+(-[a-z]+)+$/)
      expect(cell.textContent ?? '').not.toBe('vulnerable')
    }
  })

  it('AreaPage desktop table names the column "Health" and scopes every header (#2639)', () => {
    mockUseIsMobile.mockReturnValue(false)
    const { container } = renderArea()
    const heads = [...container.querySelectorAll('th')]
    expect(heads.map(h => h.textContent?.trim())).toContain('Health')
    expect(heads.map(h => h.textContent?.trim())).not.toContain('Status')
    // Column headers scope=col; club names are row headers (#2718).
    for (const th of heads)
      expect(th).toHaveAttribute('scope', th.closest('thead') ? 'col' : 'row')
    // Named by its caption (#2718), not an aria-label.
    expect(container.querySelector('table')).toHaveAccessibleName()
  })
})
