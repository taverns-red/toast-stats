/**
 * #3328: when the reader moves to another date, the region page must not draw
 * the old date's rows next to the new date's awards. The awards decide the
 * recognition cards and the tier columns, so rows and awards must come from
 * the same snapshot.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import {
  act,
  render,
  screen,
  cleanup,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import RegionPage from '../RegionPage'
import {
  fetchCdnRankingsForDate,
  fetchCdnCompetitiveAwards,
  type CdnRankingsData,
  type CompetitiveAwardStandings,
} from '../../services/cdn'

vi.mock('../../services/cdn', () => ({
  // PY2025 latest: 2026-05-01 · PY2026 latest: 2026-08-01
  fetchCdnDates: vi.fn().mockResolvedValue({
    dates: ['2025-08-01', '2026-05-01', '2026-08-01'],
    count: 3,
    generatedAt: '2026-08-02T00:00:00Z',
  }),
  fetchCdnRankings: vi.fn().mockResolvedValue({
    asOfDate: '2026-08-01',
    generatedAt: '2026-08-02T00:00:00Z',
    rankings: [],
  }),
  fetchCdnRankingsForDate: vi.fn(),
  fetchCdnRankingsForDateExact: vi.fn().mockResolvedValue(null),
  fetchCdnCompetitiveAwards: vi.fn(),
  fetchCdnManifest: vi
    .fn()
    .mockResolvedValue({ latestSnapshotDate: '2026-08-01' }),
  fetchCdnDistrictRegionHistory: vi.fn().mockResolvedValue(null),
  fetchCdnRegionRollups: vi.fn().mockResolvedValue(null),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2026-08-01'),
}))

const mockedForDate = vi.mocked(fetchCdnRankingsForDate)
const mockedAwards = vi.mocked(fetchCdnCompetitiveAwards)

const ranking = (districtId: string, score: number) => ({
  districtId,
  districtName: `District ${districtId}`,
  region: '07',
  paidClubs: 50,
  paidClubBase: 48,
  clubGrowthPercent: 4,
  totalPayments: 2000,
  paymentBase: 1900,
  paymentGrowthPercent: 5,
  activeClubs: 50,
  distinguishedClubs: 20,
  selectDistinguished: 5,
  presidentsDistinguished: 3,
  distinguishedPercent: 40,
  clubsRank: 1,
  paymentsRank: 1,
  distinguishedRank: 1,
  overallRank: 1,
  aggregateScore: score,
})

const rankingsWith = (districtId: string): CdnRankingsData => ({
  asOfDate: '2026-08-01',
  generatedAt: '2026-08-02T00:00:00Z',
  rankings: [ranking(districtId, 300)],
})

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

const TABLE = { name: /region 07 district rankings/i }

const districtCells = (table: HTMLElement) =>
  within(table)
    .getAllByTestId('region-district-cell')
    .map(c => c.textContent ?? '')

const renderAt = (url: string) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ProgramYearProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/region/:n" element={<RegionPage />} />
          </Routes>
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )
  return client
}

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

afterEach(() => cleanup())

describe('RegionPage keeps rows and awards on one date (#3328)', () => {
  it('draws no rows from the old date once the new date’s awards answer', async () => {
    const newRankings = deferred<CdnRankingsData>()
    const newAwards = deferred<CompetitiveAwardStandings | null>()
    mockedForDate.mockImplementation(date =>
      date === '2026-05-01'
        ? newRankings.promise
        : Promise.resolve(rankingsWith('57'))
    )
    mockedAwards.mockImplementation(date =>
      date === '2026-05-01' ? newAwards.promise : Promise.resolve(null)
    )
    const client = renderAt('/region/07')
    const before = await screen.findByRole('table', TABLE)
    expect(districtCells(before).join()).toContain('57')

    await userEvent.selectOptions(screen.getByTestId('py-chip-select'), '2025')
    await waitFor(() => expect(mockedAwards).toHaveBeenCalledWith('2026-05-01'))
    newAwards.resolve(null)
    await waitFor(() =>
      expect(
        client.getQueryState(['competitive-awards', '2026-05-01'])?.status
      ).toBe('success')
    )
    await act(() => new Promise(r => setTimeout(r, 0)))

    expect(screen.getByTestId('region-loading-shell')).toBeInTheDocument()
    expect(screen.queryByTestId('district-number-chip-D57')).toBeNull()

    newRankings.resolve(rankingsWith('61'))
    const after = await screen.findByRole('table', TABLE)
    const cells = districtCells(after).join()
    expect(cells).toContain('61')
    expect(cells).not.toContain('57')
  })
})
