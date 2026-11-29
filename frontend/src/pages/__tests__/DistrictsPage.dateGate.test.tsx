/**
 * #3370: when the reader moves to another date, the landing must not draw the
 * old date's district rows next to the new date's rollups (the Distinguished
 * headline and each row's "+N qualifying today"). Rows and rollups must come
 * from the same snapshot. On first load, the rows must not be drawn and then
 * swapped for the loading shell when the dates index answers (layout shift).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import DistrictsPage from '../DistrictsPage'
import '../../__tests__/preloadRankingsTable'
import {
  fetchCdnDates,
  fetchCdnRankings,
  fetchCdnRankingsForDate,
  fetchCdnRegionRollups,
  type CdnRankingsData,
} from '../../services/cdn'

vi.mock('../../services/cdn', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/cdn')>()
  return {
    ...actual,
    // PY2025 latest: 2026-05-01 · PY2026 latest: 2026-08-01
    fetchCdnDates: vi.fn().mockResolvedValue({
      dates: ['2025-08-01', '2026-05-01', '2026-08-01'],
      count: 3,
      generatedAt: '2026-08-02T00:00:00Z',
    }),
    fetchCdnRankings: vi.fn().mockResolvedValue({
      rankings: [],
      asOfDate: '2026-08-01',
      generatedAt: '2026-08-02T00:00:00Z',
    }),
    fetchCdnRankingsForDate: vi.fn(),
    fetchCdnRankingsForDateExact: vi.fn().mockResolvedValue(null),
    fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2026-08-01'),
    fetchCdnRegionRollups: vi.fn(),
    fetchCdnCompetitiveAwards: vi.fn().mockResolvedValue(null),
    fetchCdnRegionMembershipSeries: vi.fn().mockResolvedValue(null),
  }
})

vi.mock('../../hooks/useDistricts', () => ({
  useDistricts: () => ({
    data: { districts: [] },
    isLoading: false,
    isError: false,
  }),
}))

const mockedDates = vi.mocked(fetchCdnDates)
const mockedLatest = vi.mocked(fetchCdnRankings)
const mockedForDate = vi.mocked(fetchCdnRankingsForDate)
const mockedRollups = vi.mocked(fetchCdnRegionRollups)

const ranking = (districtId: string) => ({
  districtId,
  districtName: `District ${districtId}`,
  region: '01',
  paidClubs: 100,
  paidClubBase: 90,
  clubGrowthPercent: 11.1,
  totalPayments: 5000,
  paymentBase: 5200,
  paymentGrowthPercent: -3.8,
  activeClubs: 100,
  distinguishedClubs: 25,
  selectDistinguished: 10,
  presidentsDistinguished: 5,
  distinguishedPercent: 25,
  clubsRank: 1,
  paymentsRank: 1,
  distinguishedRank: 1,
  aggregateScore: 299,
  overallRank: 1,
})

const rankingsWith = (date: string, districtId: string): CdnRankingsData => ({
  asOfDate: date,
  generatedAt: '2026-08-02T00:00:00Z',
  rankings: [ranking(districtId)],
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

const renderPage = (queryClient: QueryClient) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ProgramYearProvider>
        <MemoryRouter initialEntries={['/']}>
          <DistrictsPage />
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )

beforeEach(() => {
  localStorage.clear()
  vi.clearAllMocks()
})

afterEach(() => cleanup())

describe('DistrictsPage keeps rows and rollups on one date (#3370)', () => {
  it('draws no rows from the old date once the new date’s rollups answer', async () => {
    const newRankings = deferred<CdnRankingsData>()
    const newRollups = deferred<null>()
    mockedForDate.mockImplementation(date =>
      date === '2026-05-01'
        ? newRankings.promise
        : Promise.resolve(rankingsWith(date, '57'))
    )
    mockedRollups.mockImplementation(date =>
      date === '2026-05-01' ? newRollups.promise : Promise.resolve(null)
    )
    const queryClient = client()
    renderPage(queryClient)
    await screen.findByTestId('district-row-57')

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
    expect(screen.queryByTestId('district-row-57')).toBeNull()

    newRankings.resolve(rankingsWith('2026-05-01', '61'))
    expect(await screen.findByTestId('district-row-61')).toBeInTheDocument()
    expect(screen.queryByTestId('district-row-57')).toBeNull()
  })

  it('never swaps drawn rows for the shell when the dates index answers last', async () => {
    type Dates = Awaited<ReturnType<typeof fetchCdnDates>>
    const dates = deferred<Dates>()
    const datedRankings = deferred<CdnRankingsData>()
    mockedDates.mockImplementation(() => dates.promise)
    mockedLatest.mockResolvedValue(rankingsWith('2026-08-01', '57'))
    mockedForDate.mockImplementation(() => datedRankings.promise)
    mockedRollups.mockResolvedValue(null)
    const queryClient = client()
    renderPage(queryClient)

    // Everything but the dates index has answered.
    await waitFor(() =>
      expect(
        queryClient.getQueryState(['region-rollups', 'latest'])?.status
      ).toBe('success')
    )
    // React Query tells the page on a zero-delay timer; let it render.
    await act(() => new Promise(r => setTimeout(r, 0)))
    const drawnBeforeDates = screen.queryByTestId('district-row-57') !== null

    dates.resolve({
      dates: ['2025-08-01', '2026-05-01', '2026-08-01'],
      count: 3,
      generatedAt: '2026-08-02T00:00:00Z',
    } as Dates)
    await waitFor(() =>
      expect(mockedForDate).toHaveBeenCalledWith('2026-08-01')
    )
    await act(() => new Promise(r => setTimeout(r, 0)))
    const drawnAfterDates = screen.queryByTestId('district-row-57') !== null

    expect({ drawnBeforeDates, drawnAfterDates }).not.toEqual({
      drawnBeforeDates: true,
      drawnAfterDates: false,
    })

    datedRankings.resolve(rankingsWith('2026-08-01', '57'))
    expect(await screen.findByTestId('district-row-57')).toBeInTheDocument()
  })
})
