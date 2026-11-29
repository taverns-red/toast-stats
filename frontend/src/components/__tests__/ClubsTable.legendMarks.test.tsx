/**
 * The phone list on the Clubs page sits under HealthLegend, so every health
 * mark the list draws must be one the legend explains, and the other way
 * round (#3343, after #3309). Marks are the health shapes (`svg[data-marker]`)
 * in the rows and in the division group summaries.
 */
import type { ReactElement } from 'react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render as rtlRender, screen, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import '@testing-library/jest-dom'
import { ClubsTable } from '../ClubsTable'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'

const render = (ui: ReactElement) => rtlRender(ui, { wrapper: MemoryRouter })

const club = (
  id: string,
  div: string,
  currentStatus: ClubTrend['currentStatus']
): ClubTrend => ({
  clubId: id,
  clubName: `Club ${id}`,
  divisionId: div,
  divisionName: `Division ${div}`,
  areaId: `${div}1`,
  areaName: `Area ${div}1`,
  distinguishedLevel: 'NotDistinguished',
  currentStatus,
  riskFactors: [],
  membershipBase: 18,
  membershipTrend: [{ date: '2026-05-01', count: 20 }],
  dcpGoalsTrend: [{ date: '2026-05-01', goalsAchieved: 5 }],
})

const CLUBS: ClubTrend[] = [
  club('1', 'A', 'intervention-required'),
  club('2', 'A', 'vulnerable'),
  club('3', 'A', 'thriving'),
]

const markers = (root: Element) =>
  new Set(
    [...root.querySelectorAll('svg[data-marker]')].map(m =>
      m.getAttribute('data-marker')
    )
  )

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ClubsTable phone marks match HealthLegend (#3343)', () => {
  it('draws the legend shapes in open rows, and no glyphs', () => {
    const { container } = render(
      <ClubsTable
        clubs={CLUBS}
        districtId="61"
        openGroups={['A']}
        onOpenGroupsChange={vi.fn()}
      />
    )
    const legend = screen.getByTestId('health-legend')
    const list = container.querySelector('.clubs-mobile-rows')!
    expect(markers(list)).toEqual(markers(legend))
    expect(list.textContent).not.toMatch(/[✗✕⚠✓]/)
  })

  it('draws the legend shapes in the flat result list, and no glyphs', () => {
    const { container } = render(
      <ClubsTable
        clubs={CLUBS}
        districtId="61"
        initialSortField="membership"
        initialSortDirection="desc"
      />
    )
    const legend = screen.getByTestId('health-legend')
    const list = container.querySelector('.clubs-mobile-rows')!
    expect(screen.getAllByTestId('mobile-row')).toHaveLength(3)
    expect(markers(list)).toEqual(markers(legend))
    expect(list.textContent).not.toMatch(/[✗✕⚠✓]/)
  })

  it('counts a collapsed division with the legend shapes, not glyphs', () => {
    render(<ClubsTable clubs={CLUBS} districtId="61" />)
    const group = screen.getByRole('button', { name: /Division A/ })
    expect(group).not.toHaveTextContent(/[✗⚠]/)
    expect(markers(group)).toEqual(
      new Set(['intervention-required', 'vulnerable'])
    )
    expect(group).toHaveTextContent(/1\s*·\s*1/)
  })
})
