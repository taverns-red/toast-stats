/**
 * #3370: when the reader moves to another date, /regions must not draw the
 * old date's region rows next to the new date's rollups (the "+N qualifying
 * today" counts and the training figures). Rows and rollups must come from
 * the same snapshot.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import RegionsPage from '../RegionsPage'
import {
  fetchCdnRankingsForDate,
  fetchCdnRegionRollups,
  type CdnRankingsData,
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
  fetchCdnRegionMembershipSeries: vi.fn().mockResolvedValue(null),
  fetchCdnRegionRollups: vi.fn(),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2026-08-01'),
}))

const mockedForDate = vi.mocked(fetchCdnRankingsForDate)
const mockedRollups = vi.mocked(fetchCdnRegionRollups)

const ranking = (region: string, districtId: string) => ({
  districtId,
  districtName: `District ${districtId}`,
  region,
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
  aggregateScore: 300,
})

const rankingsIn = (date: string, region: string): CdnRankingsData => ({
  asOfDate: date,
  generatedAt: '2026-08-02T00:00:00Z',
  rankings: [ranking(region, `${region}1`)],
})

const deferred = <T,>() => {
  let resolve: (value: T) => void = () => {}
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

const client = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } })

const renderAt = (url: string, queryClient: QueryClient) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ProgramYearProvider>
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/regions" element={<RegionsPage />} />
          </Routes>
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

afterEach(() => cleanup())

describe('RegionsPage keeps rows and rollups on one date (#3370)', () => {
  it('draws no rows from the old date once the new date’s rollups answer', async () => {
    const newRankings = deferred<CdnRankingsData>()
    const newRollups = deferred<null>()
    mockedForDate.mockImplementation(date =>
      date === '2026-05-01'
        ? newRankings.promise
        : Promise.resolve(rankingsIn(date, '01'))
    )
    mockedRollups.mockImplementation(date =>
      date === '2026-05-01' ? newRollups.promise : Promise.resolve(null)
    )
    const queryClient = client()
    renderAt('/regions', queryClient)
    await screen.findByRole('link', { name: /^region 01/i })

    await userEvent.selectOptions(screen.getByTestId('py-chip-select'), '2025')
    await waitFor(() =>
      expect(mockedRollups).toHaveBeenCalledWith('2026-05-01')
    )
    newRollups.resolve(null)
    await waitFor(() =>
      expect(
        queryClient.getQueryState(['region-rollups', '2026-05-01'])?.status
      ).toBe('success')
    )
    // React Query tells the page on a zero-delay timer; let it render.
    await act(() => new Promise(r => setTimeout(r, 0)))
    expect(screen.queryByRole('link', { name: /^region 01/i })).toBeNull()

    newRankings.resolve(rankingsIn('2026-05-01', '05'))
    expect(
      await screen.findByRole('link', { name: /^region 05/i })
    ).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /^region 01/i })).toBeNull()
  })
})
