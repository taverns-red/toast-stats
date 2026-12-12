/**
 * Export CSV on the region district rankings: the file is the table
 * the user is looking at, one row per district, in the visible columns.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter } from 'react-router-dom'
import { RegionDistrictRankingsTable } from '../RegionDistrictRankingsTable'
import type { RegionRankedDistrict } from '../regionRankingsTableFeatures'

const downloadCSV = vi.fn()

vi.mock('../../utils/csvExport', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/csvExport')>()),
  downloadCSV: (csv: string, filename: string) => downloadCSV(csv, filename),
}))

vi.mock('../../hooks/useBreakpointTier', () => ({
  useBreakpointTier: () => 'tablet',
}))

const mk = (o: Partial<RegionRankedDistrict>): RegionRankedDistrict =>
  ({
    districtId: '1',
    districtName: 'District 1',
    region: '01',
    regionRank: 1,
    regionRankTied: false,
    overallRank: 4,
    aggregateScore: 900,
    paidClubs: 52,
    paidClubBase: 50,
    totalPayments: 1200,
    paymentBase: 1000,
    distinguishedClubs: 20,
    ...o,
  }) as RegionRankedDistrict

const rows = [
  mk({}),
  mk({
    districtId: '2',
    districtName: 'District 2',
    regionRank: 2,
    overallRank: 9,
    aggregateScore: 800,
    paidClubs: 40,
    paidClubBase: 44,
  }),
]

const renderTable = (
  variant: 'page' | 'sheet' = 'page',
  opts: { rows?: typeof rows; asOfDate?: string | undefined } = {}
) =>
  render(
    <MemoryRouter>
      <RegionDistrictRankingsTable
        region="01"
        rows={opts.rows ?? rows}
        sort={{ field: 'aggregate', direction: 'desc' }}
        onSort={() => {}}
        asOfDate={'asOfDate' in opts ? opts.asOfDate : '2026-12-10'}
        variant={variant}
        awards={null}
        trendOf={() => undefined}
      />
    </MemoryRouter>
  )

beforeEach(() => {
  window.localStorage.clear()
  downloadCSV.mockClear()
})
afterEach(() => cleanup())

describe('RegionDistrictRankingsTable: Export CSV (#3300)', () => {
  it('offers an Export CSV button on the page table', () => {
    renderTable()
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeVisible()
  })

  it('exports one row per district in the visible columns, named by region and date', () => {
    renderTable()
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))

    expect(downloadCSV).toHaveBeenCalledTimes(1)
    const [csv, filename] = downloadCSV.mock.calls[0]!
    expect(filename).toBe('region-01-district-rankings-2026-12-10.csv')
    expect(csv.split('\n')).toEqual([
      'District,District name,Region rank,Score,Paid clubs,Payments,Distinguished,Distinguished Qualifying Today (Not Yet Confirmed)',
      'D1,District 1,1,900,52,1200,20,',
      'D2,District 2,2,800,40,1200,20,',
    ])
  })

  it('leaves the date out of the filename when the data has none', () => {
    renderTable('page', { asOfDate: undefined })
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    expect(downloadCSV.mock.calls[0]![1]).toBe(
      'region-01-district-rankings.csv'
    )
  })

  it('disables the button when there are no districts', () => {
    renderTable('page', { rows: [] })
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled()
  })

  it('offers the button in the phone sheet, with every column and no Columns menu (#3573)', () => {
    renderTable('sheet')
    expect(screen.queryByRole('button', { name: /Columns/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    const header = downloadCSV.mock.calls[0]![0].split('\n')[0]!
    expect(header).toContain('Distinguished Qualifying Today')
    expect(header).toContain('Region rank')
  })
})
