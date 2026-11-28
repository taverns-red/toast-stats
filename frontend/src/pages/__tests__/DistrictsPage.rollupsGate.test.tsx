/**
 * #3308: the landing's Distinguished KPI, basis note and table cells take
 * their "+N qualifying today" from the region rollups. The page must not draw
 * the rows until the rollups have answered, or the figures and rows shift
 * under the reader when they arrive.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import DistrictsPage from '../DistrictsPage'
import '../../__tests__/preloadRankingsTable'
import { fetchCdnRankings, fetchCdnRegionRollups } from '../../services/cdn'
import { renderWithProviders } from '../../__tests__/test-utils'

vi.mock('../../services/cdn', () => ({
  fetchCdnDates: vi.fn().mockResolvedValue({
    dates: [],
    count: 0,
    generatedAt: '2025-01-01T00:00:00Z',
  }),
  fetchCdnSnapshotIndex: vi.fn().mockResolvedValue({}),
  fetchCdnRankings: vi.fn(),
  fetchCdnManifest: vi.fn().mockResolvedValue({
    latestSnapshotDate: '2025-11-22',
    generatedAt: '2025-01-01T00:00:00Z',
  }),
  fetchCdnRegionRollups: vi.fn(),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2025-11-22'),
  fetchCdnRegionMembershipSeries: vi.fn().mockResolvedValue(null),
  cdnAnalyticsUrl: vi.fn().mockReturnValue('https://cdn.taverns.red/test'),
  fetchFromCdn: vi.fn(),
}))

vi.mock('../../hooks/useDistricts', () => ({
  useDistricts: () => ({
    data: { districts: [] },
    isLoading: false,
    isError: false,
  }),
}))

type Rollups = Awaited<ReturnType<typeof fetchCdnRegionRollups>>

const tier = { confirmed: 0, provisional: 0 }
const counts = (confirmed: number, provisional: number) => ({
  confirmed,
  provisional,
  byTier: {
    distinguished: { confirmed, provisional },
    select: tier,
    presidents: tier,
    smedley: tier,
  },
})

const row = {
  districtId: '57',
  districtName: 'District 57',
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
}

const rollups = {
  world: {
    distinguishedCounts: counts(25, 11),
    health: { thriving: 0, vulnerable: 0, interventionRequired: 0 },
    membership: 0,
    clubs: 0,
    growth: { prospective: 0, chartered: 0, suspended: 0 },
  },
  regions: null,
  districts: { '57': { distinguishedCounts: counts(25, 11) } },
} as unknown as Rollups

describe('DistrictsPage waits for the rollups before drawing rows (#3308)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    vi.mocked(fetchCdnRankings).mockResolvedValueOnce({
      rankings: [row],
      asOfDate: '2025-11-22',
      generatedAt: '2025-01-01T00:00:00Z',
    })
  })

  it('draws no rows while the rollups are pending, then the KPI with its extra', async () => {
    let answer: (value: Rollups) => void = () => {}
    vi.mocked(fetchCdnRegionRollups).mockReturnValue(
      new Promise<Rollups>(resolve => {
        answer = resolve
      })
    )
    renderWithProviders(<DistrictsPage />)

    await expect(
      screen.findByTestId('district-row-57', {}, { timeout: 2000 })
    ).rejects.toThrow()

    answer(rollups)
    await screen.findByTestId('district-row-57')
    const kpi = screen.getByTestId('kpi-distinguished-clubs')
    expect(
      within(kpi).getByTestId('distinguished-provisional')
    ).toHaveTextContent('+11 qualifying today')
  })
})
