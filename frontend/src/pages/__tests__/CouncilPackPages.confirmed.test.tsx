/**
 * #3645 — the print packs judge area and division recognition on the published
 * confirmed counts, as the Area and Division pages do, and show provisional
 * clubs separately.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import AreaPrintPage from '../AreaPrintPage'
import DivisionPrintPage from '../DivisionPrintPage'

const published = vi.hoisted(() => ({ counts: undefined as unknown }))

// Both clubs of Area 10 read Distinguished on the snapshot.
const CLUBS = ['123456', '234567'].map(id => ({
  Division: 'A',
  Area: '10',
  'Club Number': id,
  'Club Name': `Club ${id}`,
  'Club Status': 'Active',
  'Club Distinguished Status': 'Distinguished',
  'Division Club Base': '2',
  'Area Club Base': '2',
  'Nov Visit award': '1',
  'May Visit award': '0',
  CSP: 'Y',
}))

vi.mock('../../hooks/useDistrictData', () => ({
  useDistrictCachedDates: () => ({
    data: {
      districtId: '61',
      dates: ['2026-10-27'],
      count: 1,
      dateRange: { startDate: '2026-10-27', endDate: '2026-10-27' },
    },
  }),
}))
vi.mock('../../hooks/useUrlProgramYear', async () => {
  const { getProgramYear } = await import('../../utils/programYear')
  return {
    useUrlProgramYear: () => ({
      selectedProgramYear: getProgramYear(2026),
      setSelectedProgramYear: () => {},
      selectedDate: undefined,
      setSelectedDate: () => {},
    }),
  }
})
vi.mock('../../hooks/useLatestAsOfDate', () => ({
  useGlobalFreshness: () => ({ asOfDate: '2026-10-26', isLatest: true }),
}))
vi.mock('../../hooks/useMembershipData', () => ({
  useDistrictStatistics: () => ({
    data: { divisionPerformance: CLUBS, clubPerformance: CLUBS },
    isLoading: false,
    error: null,
  }),
}))
vi.mock('../../hooks/useDistrictAnalytics', () => ({
  useDistrictAnalytics: () => ({
    data: {
      allClubs: [],
      interventionRequiredClubs: [],
      distinguishedCountsByDivision: published.counts,
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}))

afterEach(() => {
  published.counts = undefined
  cleanup()
})

function publish(confirmed: number, provisional: number) {
  const distinguishedCounts = { confirmed, provisional }
  published.counts = [
    {
      divisionId: 'A',
      distinguishedCounts,
      areas: [{ areaId: '10', distinguishedCounts }],
    },
  ]
}

function renderAt(path: string, routePath: string, el: React.ReactElement) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={routePath} element={el} />
      </Routes>
    </MemoryRouter>
  )
}

const areaPack = () =>
  renderAt(
    '/district/61/division/A/area/10/print',
    '/district/:districtId/division/:divId/area/:areaId/print',
    <AreaPrintPage />
  )
const divisionPack = () =>
  renderAt(
    '/district/61/division/A/print',
    '/district/:districtId/division/:divId/print',
    <DivisionPrintPage />
  )

/** The value beside a Recognition fact's label. */
function fact(label: string) {
  return within(screen.getByTestId('council-pack')).getByText(label, {
    selector: 'dt',
  }).nextElementSibling
}

const areaCells = () =>
  within(screen.getByTestId('council-pack-areas'))
    .getByRole('row', { name: /^10\b/ })
    .querySelectorAll('td')

describe('print packs on confirmed counts (#3645)', () => {
  it('area pack: confirmed headline and status, provisional beside it', () => {
    publish(0, 2)
    areaPack()
    expect(fact('Distinguished clubs')).toHaveTextContent(
      '0 +2 provisional (Distinguished needs 1)'
    )
    expect(fact('Status')?.textContent).toBe('Not Distinguished')
  })

  it('division pack: the division and each area row', () => {
    publish(0, 2)
    divisionPack()
    expect(fact('Distinguished clubs')).toHaveTextContent(
      '0 +2 provisional (Distinguished needs 1)'
    )
    expect(fact('Status')?.textContent).not.toMatch(/^(?!Not ).*Distinguished/)
    expect(areaCells()[0]?.textContent).toBe('Not Distinguished')
    expect(areaCells()[2]?.textContent).toBe('0/1 +2 provisional')
  })

  it('keeps the snapshot counts when none are published', () => {
    divisionPack()
    expect(fact('Distinguished clubs')).toHaveTextContent(
      /^2 \(Distinguished needs 1\)$/
    )
    expect(areaCells()[2]?.textContent).toBe('2/1')
  })
})
