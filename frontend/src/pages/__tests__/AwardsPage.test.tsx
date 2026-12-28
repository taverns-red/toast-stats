/* /awards page (#370 / #371-#373).
   Mounts AwardsPage with mocked useCompetitiveAwards data so the test
   stays small (no full-app mount). */

import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import type { CompetitiveAwardStandings } from '../../services/cdn'

// #1301 — AwardsPage now hosts the shared PY selector (useProgramYearControls
// → the ['available-dates'] CDN query). An empty dates index keeps
// effectiveDate undefined, so the awards fetch (mocked below) is unchanged.
vi.mock('../../services/cdn', () => ({
  fetchCdnDates: vi.fn().mockResolvedValue({ dates: [], count: 0 }),
  // Club Growth recipients (#1537) read the snapshot index + checkpoint files.
  fetchCdnSnapshotIndex: vi.fn().mockResolvedValue({}),
  fetchCdnRankingsForDateExact: vi.fn().mockResolvedValue(null),
}))

// AwardsPage now sources the freshness as-of date from this shared hook (#1310).
// These tests exercise the award tables, not the pill — stub it to undefined so
// the pill falls back to the snapshot date (its prior behaviour here).
vi.mock('../../hooks/useLatestAsOfDate', () => ({
  useLatestAsOfDate: () => ({
    asOfDate: undefined,
    latestSnapshotDate: undefined,
  }),
}))

const mockStandings: CompetitiveAwardStandings = {
  metadata: {
    snapshotId: '2026-04-15',
    calculatedAt: '2026-04-15T00:00:00.000Z',
    totalDistricts: 117,
  },
  extensionAward: [
    {
      districtId: '17',
      districtName: 'District 17',
      region: '5',
      rank: 1,
      value: 14,
      isWinner: false,
    },
    {
      districtId: '60',
      districtName: 'District 60',
      region: '8',
      rank: 2,
      value: 10,
      isWinner: false,
    },
    {
      districtId: '93',
      districtName: 'District 93',
      region: '11',
      rank: 3,
      value: 9,
      isWinner: false,
    },
  ],
  twentyPlusAward: [
    {
      districtId: '60',
      districtName: 'District 60',
      region: '8',
      rank: 1,
      value: 22,
      isWinner: true,
    },
    {
      districtId: '57',
      districtName: 'District 57',
      region: '1',
      rank: 2,
      value: 18,
      isWinner: true,
    },
  ],
  retentionAward: [
    {
      districtId: '102',
      districtName: '102',
      region: '14',
      rank: 1,
      value: 94.1,
      isWinner: true,
    },
  ],
  byDistrict: {},
}

let mockStandingsLoaded = true

vi.mock('../../hooks/useCompetitiveAwards', () => ({
  useCompetitiveAwards: () => ({
    data: mockStandingsLoaded ? mockStandings : undefined,
    isLoading: !mockStandingsLoaded,
    isError: false,
  }),
}))

import AwardsPage from '../AwardsPage'

const renderPage = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ProgramYearProvider>
        <MemoryRouter>
          <AwardsPage />
        </MemoryRouter>
      </ProgramYearProvider>
    </QueryClientProvider>
  )
}

describe('AwardsPage (#371-#373)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockStandingsLoaded = true
  })

  describe('page header', () => {
    it('shows no district count until the standings load', () => {
      mockStandingsLoaded = false
      renderPage()
      expect(screen.queryByText(/\d+ districts/i)).not.toBeInTheDocument()
      expect(screen.getByText(/^awards$/i)).toBeInTheDocument()
    })

    it('renders the eyebrow + h1 + lede', () => {
      renderPage()
      expect(screen.getByText(/awards · 117 districts/i)).toBeInTheDocument()
      expect(
        screen.getByRole('heading', { level: 1, name: /district awards/i })
      ).toBeInTheDocument()
      expect(
        screen.getByText(/competitive district-level awards/i)
      ).toBeInTheDocument()
    })

    it('links to /methodology section for Borda details (#373)', () => {
      renderPage()
      const links = screen.getAllByRole('link', { name: /methodology/i })
      const methodology = links.find(l =>
        l.getAttribute('href')?.startsWith('/methodology')
      )
      expect(methodology).toBeDefined()
    })
  })

  describe('award leaderboards', () => {
    it("renders President's Extension Award with all 3 fixture rows", () => {
      renderPage()
      const heading = screen.getByRole('heading', {
        name: /president'?s extension award/i,
      })
      const section = heading.closest('section')
      expect(section).toBeTruthy()
      expect(within(section!).getByText('District 17')).toBeInTheDocument()
      expect(within(section!).getByText('District 60')).toBeInTheDocument()
      expect(within(section!).getByText('District 93')).toBeInTheDocument()
    })

    it('marks Achieved status on awards with winners (#372)', () => {
      renderPage()
      const heading = screen.getByRole('heading', {
        name: /20-plus award/i,
      })
      const section = heading.closest('section')
      expect(within(section!).getByText(/achieved/i)).toBeInTheDocument()
    })

    it('links each district to its detail page', () => {
      renderPage()
      const link = screen.getByRole('link', { name: /district 17/i })
      expect(link).toHaveAttribute('href', '/district/17')
    })

    it('a district whose name is the bare number still reads "District 102" to a screen reader (#2648)', () => {
      renderPage()
      // WCAG 2.5.3 (#2648): the name starts with the visible label "D102"
      // and expands it. Exact, so a run-together "District102" or a split
      // "D istrict 102" cannot pass.
      const link = screen.getByRole('link', { name: 'D102 (District 102)' })
      expect(link).toHaveAttribute('href', '/district/102')
      // WCAG 2.5.3 (#2648): the accessible name contains the visible label
      // ("D102"), so voice control can say what it sees. No aria-label
      // override; the hidden letters complete the word instead.
      expect(link).not.toHaveAttribute('aria-label')
      const visible = Array.from(link.childNodes)
        .filter(
          n => !(n instanceof HTMLElement && n.classList.contains('sr-only'))
        )
        .map(n => n.textContent)
        .join('')
      expect(visible.trim()).toBe('D102')
    })
  })
})
