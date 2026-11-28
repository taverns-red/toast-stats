/**
 * #3308: the region table's Distinguished cells grow a "+N qualifying today"
 * line from the region rollups. The page must not draw rows until the rollups
 * have answered, or the rows get taller under the reader and the table jumps.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import '@testing-library/jest-dom/vitest'
import RegionPage from '../RegionPage'
import { fetchCdnRankings, fetchCdnRegionRollups } from '../../services/cdn'

vi.mock('../../services/cdn', () => ({
  fetchCdnDistrictRegionHistory: vi.fn().mockResolvedValue(null),
  fetchCdnDates: vi.fn().mockResolvedValue({ dates: [], count: 0 }),
  fetchCdnRankings: vi.fn(),
  fetchCdnRankingsForDate: vi.fn(),
  fetchCdnCompetitiveAwards: vi.fn().mockResolvedValue(null),
  fetchCdnManifest: vi
    .fn()
    .mockResolvedValue({ latestSnapshotDate: '2026-05-12', generatedAt: 'x' }),
  fetchCdnRegionRollups: vi.fn(),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2026-05-12'),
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
  districtId: '86',
  districtName: 'D86',
  region: '01',
  paidClubs: 100,
  paidClubBase: 90,
  totalPayments: 5000,
  paymentBase: 4500,
  distinguishedClubs: 50,
  aggregateScore: 300,
  overallRank: 1,
  clubGrowthPercent: 10,
  paymentGrowthPercent: 10,
  activeClubs: 100,
  selectDistinguished: 20,
  presidentsDistinguished: 10,
  distinguishedPercent: 50,
  clubsRank: 1,
  paymentsRank: 1,
  distinguishedRank: 1,
}

const rollups = {
  regions: { '01': { distinguishedCounts: counts(50, 7) } },
  districts: { '86': { distinguishedCounts: counts(50, 7) } },
} as unknown as Rollups

const TABLE = { name: /region 0?1 district rankings/i }

const setup = () =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ProgramYearProvider>
        <MemoryRouter
          initialEntries={['/region/1?sort=distinguished&dir=desc']}
        >
          <Routes>
            <Route path="/region/:n" element={<RegionPage />} />
            <Route path="*" element={null} />
          </Routes>
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )

describe('RegionPage waits for the rollups before drawing rows (#3308)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.mocked(fetchCdnRankings).mockResolvedValue({
      rankings: [row],
      asOfDate: '2025-11-22',
      generatedAt: '2025-11-22T00:00:00Z',
    } as unknown as Awaited<ReturnType<typeof fetchCdnRankings>>)
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('draws no table while the rollups are pending, then rows with their extra', async () => {
    let answer: (value: Rollups) => void = () => {}
    vi.mocked(fetchCdnRegionRollups).mockReturnValue(
      new Promise<Rollups>(resolve => {
        answer = resolve
      })
    )
    setup()

    await expect(
      screen.findByRole('table', TABLE, { timeout: 1000 })
    ).rejects.toThrow()

    answer(rollups)
    const table = await screen.findByRole('table', TABLE)
    const r86 = within(table)
      .getAllByRole('row')
      .find(r => /D86/.test(r.textContent ?? ''))!
    expect(
      within(r86).getByTestId('distinguished-provisional')
    ).toHaveTextContent('+7 qualifying today')
  })
})
