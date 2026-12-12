/**
 * Export CSV on /regions at phone width (#3573). /region/:n offers it in the
 * Page options sheet and the full-table sheet (#3568); /regions must offer it
 * in the same two places, and both must write the same file: the leaderboard's
 * columns for a phone, in the order it is sorted, for the regions it lists.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import RegionsPage from '../RegionsPage'

const downloadCSV = vi.fn()

vi.mock('../../utils/csvExport', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/csvExport')>()),
  downloadCSV: (csv: string, filename: string) => downloadCSV(csv, filename),
}))

vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => true }))
vi.mock('../../hooks/useBreakpointTier', () => ({
  useBreakpointTier: () => 'phone',
}))

vi.mock('../../services/cdn', () => {
  const ranking = (
    region: string,
    districtId: string,
    aggregateScore: number
  ) => ({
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
    aggregateScore,
    smedleyDistinguished: 2,
    dspSubmitted: true,
    trainingMet: true,
    marketAnalysisSubmitted: true,
    communicationPlanSubmitted: true,
    regionAdvisorVisitMet: true,
    clubsWith20PlusMembers: 10,
    newCharteredClubs: 1,
    newPayments: 100,
    aprilPayments: 200,
    octoberPayments: 300,
    latePayments: 0,
    charterPayments: 0,
  })
  const rankings = {
    asOfDate: '2026-10-16',
    rankings: [ranking('01', '21', 100), ranking('05', '61', 300)],
  }
  return {
    fetchCdnDates: vi.fn().mockResolvedValue({
      dates: ['2026-10-16'],
      count: 1,
      generatedAt: '2026-10-17T00:00:00Z',
    }),
    fetchCdnRankings: vi.fn().mockResolvedValue(rankings),
    fetchCdnRankingsForDate: vi.fn().mockResolvedValue(rankings),
    fetchCdnRegionMembershipSeries: vi.fn().mockResolvedValue(null),
    fetchCdnRegionRollups: vi.fn().mockResolvedValue(null),
  }
})

const renderPage = (search = '') =>
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <ProgramYearProvider>
        <MemoryRouter initialEntries={[`/regions${search}`]}>
          <Routes>
            <Route path="/regions" element={<RegionsPage />} />
          </Routes>
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )

const openPageOptions = async () => {
  // The loading shell has a Page options chip of its own, with no actions.
  await screen.findByRole('table', { name: 'Region rankings' })
  fireEvent.click(await screen.findByRole('button', { name: /Page options/ }))
  return screen.getByRole('dialog', { name: /Regions/ })
}

const openFullTable = async () => {
  fireEvent.click(await screen.findByRole('button', { name: /full table/i }))
  return screen.getByRole('dialog', { name: /all columns/ })
}

const exportFrom = (sheet: HTMLElement): string => {
  downloadCSV.mockClear()
  fireEvent.click(within(sheet).getByRole('button', { name: /Export CSV/ }))
  expect(downloadCSV).toHaveBeenCalledTimes(1)
  return downloadCSV.mock.calls[0]![0] as string
}

beforeEach(() => downloadCSV.mockClear())
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('RegionsPage phone Export CSV (#3573)', () => {
  it('offers Export CSV in the page options sheet', async () => {
    renderPage()
    const sheet = await openPageOptions()
    expect(
      within(sheet).getByRole('button', { name: /Export CSV/ })
    ).toBeVisible()
  })

  it('offers Export CSV in the full-table sheet', async () => {
    renderPage()
    const sheet = await openFullTable()
    expect(
      within(sheet).getByRole('button', { name: /Export CSV/ })
    ).toBeVisible()
  })

  it('writes the same file from both places, in the URL sort', async () => {
    renderPage('?sort=region&dir=desc')
    const fromOptions = exportFrom(await openPageOptions())
    cleanup()
    renderPage('?sort=region&dir=desc')
    const fromSheet = exportFrom(await openFullTable())

    expect(fromOptions).toBe(fromSheet)
    const lines = fromOptions.split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]!.startsWith('5,')).toBe(true)
    expect(lines[2]!.startsWith('1,')).toBe(true)
  })

  it('exports only the region the finder has picked', async () => {
    renderPage('?region=01')
    const csv = exportFrom(await openPageOptions())
    const lines = csv.split('\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]!.startsWith('1,')).toBe(true)
  })
})
