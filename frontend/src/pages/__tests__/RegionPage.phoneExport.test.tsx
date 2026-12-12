/**
 * Export CSV on /region/:n at phone width (#3568). The rankings table's own
 * button lives in the page toolbar, which phones do not see; the context
 * bar's sheet offers the same export, as the Districts page does (#1846).
 * The file is the full-table sheet's columns in the order the page sorted.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import RegionPage from '../RegionPage'
import { fetchCdnRankings } from '../../services/cdn'

const downloadCSV = vi.fn()

vi.mock('../../utils/csvExport', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/csvExport')>()),
  downloadCSV: (csv: string, filename: string) => downloadCSV(csv, filename),
}))

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => true }))

vi.mock('../../services/cdn', () => ({
  fetchCdnDistrictRegionHistory: vi.fn().mockResolvedValue(null),
  fetchCdnDates: vi.fn().mockResolvedValue({ dates: [], count: 0 }),
  fetchCdnRankings: vi.fn(),
  fetchCdnRankingsForDate: vi.fn(),
  fetchCdnCompetitiveAwards: vi.fn().mockResolvedValue(null),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2026-05-12'),
  fetchCdnManifest: vi
    .fn()
    .mockResolvedValue({ latestSnapshotDate: '2026-05-12', generatedAt: 'x' }),
}))

const mkRanking = (overrides: Record<string, unknown>) => ({
  districtId: '1',
  districtName: '1',
  region: '07',
  paidClubs: 100,
  totalPayments: 5000,
  distinguishedClubs: 50,
  aggregateScore: 300,
  overallRank: 1,
  paidClubBase: 90,
  paymentBase: 4500,
  clubGrowthPercent: 10,
  paymentGrowthPercent: 10,
  activeClubs: 100,
  selectDistinguished: 20,
  presidentsDistinguished: 10,
  distinguishedPercent: 50,
  clubsRank: 1,
  paymentsRank: 1,
  distinguishedRank: 1,
  ...overrides,
})

const renderRegion = (search = '') => {
  vi.mocked(fetchCdnRankings).mockResolvedValue({
    rankings: [
      mkRanking({ districtId: '7', aggregateScore: 300, paidClubs: 120 }),
      mkRanking({ districtId: '8', aggregateScore: 200, paidClubs: 140 }),
    ],
    asOfDate: '2026-05-12',
  } as never)
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <ProgramYearProvider>
        <MemoryRouter initialEntries={[`/region/07${search}`]}>
          <Routes>
            <Route path="/region/:n" element={<RegionPage />} />
          </Routes>
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )
}

const openPageOptions = async () => {
  await screen.findByRole('table', { name: 'Region 07 district rankings' })
  fireEvent.click(screen.getByRole('button', { name: /Page options/ }))
  return screen.getByRole('dialog', { name: /Region 07/ })
}

beforeEach(() => downloadCSV.mockClear())
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('RegionPage phone Export CSV (#3568)', () => {
  it('offers Export CSV in the page options sheet', async () => {
    renderRegion()
    const sheet = await openPageOptions()
    expect(
      within(sheet).getByRole('button', { name: /Export CSV/ })
    ).toBeVisible()
  })

  it('offers Export CSV in the full-table sheet too (#3573)', async () => {
    renderRegion()
    await screen.findByRole('table', { name: 'Region 07 district rankings' })
    fireEvent.click(screen.getByRole('button', { name: /full table/i }))
    const sheet = screen.getByRole('dialog', { name: /all columns/ })
    expect(
      within(sheet).getByRole('button', { name: /Export CSV/ })
    ).toBeVisible()
  })

  it('writes the same file from the full-table sheet as from page options (#3573)', async () => {
    renderRegion('?sort=clubs&dir=desc')
    const options = await openPageOptions()
    fireEvent.click(within(options).getByRole('button', { name: /Export CSV/ }))
    const fromOptions = downloadCSV.mock.calls[0]![0]
    cleanup()
    downloadCSV.mockClear()

    renderRegion('?sort=clubs&dir=desc')
    await screen.findByRole('table', { name: 'Region 07 district rankings' })
    fireEvent.click(screen.getByRole('button', { name: /full table/i }))
    const sheet = screen.getByRole('dialog', { name: /all columns/ })
    fireEvent.click(within(sheet).getByRole('button', { name: /Export CSV/ }))
    expect(downloadCSV.mock.calls[0]![0]).toBe(fromOptions)
  })

  it('exports every sheet column, one row per district, in the page sort', async () => {
    renderRegion('?sort=clubs&dir=desc')
    const sheet = await openPageOptions()
    fireEvent.click(within(sheet).getByRole('button', { name: /Export CSV/ }))

    expect(downloadCSV).toHaveBeenCalledTimes(1)
    const [csv, filename] = downloadCSV.mock.calls[0]!
    expect(filename).toBe('region-07-district-rankings-2026-05-12.csv')
    const lines = csv.split('\n')
    expect(lines[0]).toContain('District,District name,Region rank')
    expect(lines[0]).toContain(
      'Distinguished Qualifying Today (Not Yet Confirmed)'
    )
    expect(lines[1]!.startsWith('D8,')).toBe(true)
    expect(lines[2]!.startsWith('D7,')).toBe(true)
  })
})
