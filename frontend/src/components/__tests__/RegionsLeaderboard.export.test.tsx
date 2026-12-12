/**
 * Export CSV on the /regions leaderboard (#3568): the file is the table the
 * user is looking at, one row per region in the order shown, in the columns
 * this width shows. Phones export from the full-table sheet, which holds
 * every column.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter } from 'react-router-dom'
import type { RegionRollups } from '@taverns-red/shared-contracts'
import { RegionsLeaderboard } from '../RegionsLeaderboard'
import type { RegionRollup } from '../../utils/aggregateRegions'
import { regionsTrainingOverview } from '../../utils/regionTraining'

const downloadCSV = vi.fn()

vi.mock('../../utils/csvExport', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/csvExport')>()),
  downloadCSV: (csv: string, filename: string) => downloadCSV(csv, filename),
}))

vi.mock('../../hooks/useBreakpointTier', () => ({
  useBreakpointTier: () => 'desktop',
}))

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }))

const mkRollup = (
  region: string,
  o: Partial<RegionRollup> = {}
): RegionRollup => ({
  region,
  districtCount: 8,
  paidClubs: 500,
  paidClubBase: 480,
  clubGrowthPercent: 4.16,
  paymentGrowthPercent: 9.09,
  totalPayments: 12000,
  paymentBase: 11000,
  distinguishedClubs: 200,
  distinguishedPercent: 41.6,
  clubsRank: 1,
  paymentsRank: 1,
  distinguishedRank: 1,
  aggregateScore: 1500,
  leadingDistrictId: '1',
  leadingDistrictName: 'District 1',
  requirements: {
    dspSubmitted: { met: 7, total: 8 },
    trainingMet: { met: 8, total: 8 },
    marketAnalysisSubmitted: { met: 6, total: 8 },
    communicationPlanSubmitted: { met: 7, total: 8 },
    regionAdvisorVisitMet: { met: 8, total: 8 },
  },
  ...o,
})

const ROLLUPS = [
  mkRollup('01', { aggregateScore: 1500 }),
  mkRollup('02', {
    aggregateScore: 1700,
    paidClubs: 650,
    leadingDistrictId: '9',
    leadingDistrictName: 'District 9',
  }),
]

const dist = (atZero: number, atFour: number, atSeven: number) => [
  atZero,
  0,
  0,
  0,
  atFour,
  0,
  0,
  atSeven,
]

const FILE = {
  world: { officerTraining: { round1: dist(2, 5, 3), round2: dist(10, 0, 0) } },
  regions: {
    '01': { officerTraining: { round1: dist(2, 1, 1), round2: dist(4, 0, 0) } },
    '02': { officerTraining: null },
  },
} as unknown as RegionRollups

const OCT = regionsTrainingOverview(FILE, '2026-10-25', '2026-2027')

const renderBoard = (url = '/regions', asOfDate?: string) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <RegionsLeaderboard
        rollups={ROLLUPS}
        training={OCT}
        asOfDate={asOfDate}
        provisionalByRegion={new Map([['02', 5]])}
      />
    </MemoryRouter>
  )

beforeEach(() => downloadCSV.mockClear())
afterEach(() => {
  cleanup()
  mobile.value = false
})

describe('RegionsLeaderboard: Export CSV (#3568)', () => {
  it('offers an Export CSV button above the table', () => {
    renderBoard()
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeVisible()
  })

  it('exports the shown columns, one row per region, named by the date', () => {
    renderBoard('/regions', '2026-10-25')
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))

    expect(downloadCSV).toHaveBeenCalledTimes(1)
    const [csv, filename] = downloadCSV.mock.calls[0]!
    expect(filename).toBe('region-rankings-2026-10-25.csv')
    expect(csv.split('\n')).toEqual([
      expect.stringMatching(
        /^Region,Leading district,Leading district name,Districts,Paid clubs,Payments,Distinguished,Distinguished Qualifying Today \(Not Yet Confirmed\),Distinguished %,Score,Round 1 \(Jun–Aug\): 4\+ officers trained,Round 1 \(Jun–Aug\): All 7 officers trained,"Round 2 training, opens Nov\s1"$/
      ),
      '1,D1,District 1,8,500,12000,200,,42,1500,50,25,not started',
      '2,D9,District 9,8,650,12000,200,5,42,1700,not available,,not available',
    ])
  })

  it('writes plain spaces in every header, though the screen keeps a non-breaking one in the date', () => {
    renderBoard('/regions', '2026-10-25')
    expect(screen.getByRole('table').textContent).toContain('\u00a0')
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    const header = downloadCSV.mock.calls[0]![0].split('\n')[0]!
    expect(header).toContain('opens Nov 1')
    expect(header).not.toContain('\u00a0')
  })

  it('follows the sort in the URL', () => {
    renderBoard('/regions?sort=score&dir=desc')
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    const lines = downloadCSV.mock.calls[0]![0].split('\n')
    expect(lines[1]!.startsWith('2,')).toBe(true)
    expect(lines[2]!.startsWith('1,')).toBe(true)
  })

  it('leaves the date out of the filename when the data has none', () => {
    renderBoard('/regions', undefined)
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    expect(downloadCSV.mock.calls[0]![1]).toBe('region-rankings.csv')
  })

  it('offers it in the phone full-table sheet too', () => {
    mobile.value = true
    renderBoard()
    fireEvent.click(screen.getByRole('button', { name: /full table/i }))
    const sheet = screen.getByRole('dialog')
    fireEvent.click(within(sheet).getByRole('button', { name: /Export CSV/ }))
    expect(downloadCSV).toHaveBeenCalledTimes(1)
    expect(downloadCSV.mock.calls[0]![0].split('\n')).toHaveLength(3)
  })
})
