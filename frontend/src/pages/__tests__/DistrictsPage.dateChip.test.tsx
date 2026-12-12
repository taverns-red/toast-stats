/**
 * The landing page's date chip and phone sheet name the date on screen (#3440),
 * worded like the district (#3288) and region (#3299) pages, not "Latest in PY".
 */
import { describe, it, expect, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DistrictsPage from '../DistrictsPage'
import '../../__tests__/preloadRankingsTable'
import { renderWithProviders } from '../../__tests__/test-utils'

vi.mock('../../services/cdn', async importOriginal => {
  const actual = await importOriginal<typeof import('../../services/cdn')>()
  const rankings = {
    rankings: [],
    asOfDate: '2026-11-11',
    generatedAt: '2026-11-11T00:00:00Z',
  }
  return {
    ...actual,
    fetchCdnDates: vi.fn().mockResolvedValue({
      dates: ['2026-03-15', '2026-06-30', '2026-08-01', '2026-11-11'],
      count: 4,
      generatedAt: '2026-11-11T00:00:00Z',
    }),
    fetchCdnRankings: vi.fn().mockResolvedValue(rankings),
    fetchCdnRankingsForDate: vi.fn().mockResolvedValue(rankings),
    fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2026-11-11'),
    fetchCdnRankingsForDateExact: vi.fn().mockResolvedValue(rankings),
    fetchCdnRegionRollups: vi.fn().mockResolvedValue(null),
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

describe('DistrictsPage date chip (#3440)', () => {
  it('names the latest date in the chip and the phone sheet', async () => {
    renderWithProviders(<DistrictsPage />, { initialEntries: ['/'] })
    await waitFor(() =>
      expect(screen.getByTestId('date-chip')).toHaveTextContent(
        'Nov 11, 2026 · latest'
      )
    )
    expect(screen.queryByText('Latest in PY')).not.toBeInTheDocument()
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetDate = screen.getByTestId('context-sheet-date')
    expect(
      within(sheetDate).getByRole('option', { name: 'Nov 11, 2026 · latest' })
    ).toHaveValue('')
  })

  // The chip holds the width of the widest label it can show. At 1024 the
  // toolbar sits beside the intro, so a "year end" sizer on a current-year
  // chip took 17px the intro needs (landing-header-tablet smoke: intro 312px
  // against a 320px floor).
  it('sizes a current-year chip for a "latest" label, not "year end"', async () => {
    renderWithProviders(<DistrictsPage />, { initialEntries: ['/'] })
    const sizer = await screen.findByTestId('date-chip-sizer')
    expect(sizer).toHaveTextContent('May 30, 2026 · latest')
  })

  it('sizes an ended-year chip for the "year end" label', async () => {
    renderWithProviders(<DistrictsPage />, { initialEntries: ['/?py=2025'] })
    await waitFor(() =>
      expect(screen.getByTestId('date-chip-sizer')).toHaveTextContent(
        'May 30, 2026 · year end'
      )
    )
  })

  it("names an ended year's last date as its year end", async () => {
    renderWithProviders(<DistrictsPage />, { initialEntries: ['/?py=2025'] })
    await waitFor(() =>
      expect(screen.getByTestId('date-chip')).toHaveTextContent(
        'Jun 30, 2026 · year end'
      )
    )
    await userEvent.click(screen.getByTestId('context-bar-chip'))
    const sheetDate = screen.getByTestId('context-sheet-date')
    expect(
      within(sheetDate).getByRole('option', { name: 'Jun 30, 2026 · year end' })
    ).toHaveValue('')
  })
})
