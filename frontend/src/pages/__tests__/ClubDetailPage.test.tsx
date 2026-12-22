/**
 * Tests for ClubDetailPage (#208) — full subpage with routing.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  screen,
  render,
  cleanup,
  within,
  fireEvent,
  act,
} from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import { QueryClientProvider, QueryClient } from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import { DarkModeProvider } from '../../contexts/DarkModeContext'
import ClubDetailPage from '../ClubDetailPage'
import { useDistrictAnalytics } from '../../hooks/useDistrictAnalytics'
import { useClubHistory } from '../../hooks/useClubHistory'
import { useDistrictStatistics } from '../../hooks/useMembershipData'
import { AFTER_PAINT_FALLBACK_MS } from '../../hooks/useAfterPaint'

// Mock localStorage
const localStorageMock = {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
  clear: vi.fn(),
  length: 0,
  key: vi.fn(),
}
Object.defineProperty(global, 'localStorage', {
  value: localStorageMock,
  writable: true,
})

// Mock matchMedia (required by DarkModeContext)
Object.defineProperty(window, 'matchMedia', {
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
  writable: true,
})

// #2403 — this file must never reach the live CDN. Un-stubbed reads that
// settled mid-file (as on CI) re-rendered later mounts inside render() and
// spent their mockReturnValueOnce overrides. The integration setup's network
// guard (#2405) fails any test that fetches; it replaced this file's own
// fetch stub, which missed reads deferred past a test's end (#2408).

// ── Mock hooks ──────────────────────────────────────────────────────────────

vi.mock('../../hooks/useDistricts', () => ({
  useDistricts: vi.fn(() => ({
    data: {
      districts: [{ id: '61', name: 'District 61' }],
    },
  })),
}))

vi.mock('../../hooks/useDistrictData', () => ({
  useDistrictCachedDates: vi.fn(() => ({
    data: { dates: ['2025-10-15'] },
  })),
}))

/** Shared by the input and the check that it is never rendered. */
const MADE_UP_STREET = '999 Example Street'

const baseMockClub = {
  clubId: '00000912',
  clubName: 'St Lawrence Toastmasters',
  divisionId: 'A',
  divisionName: 'Division A',
  areaId: 'A1',
  areaName: 'Area A1',
  membershipTrend: [
    { date: '2025-07-31', count: 46 },
    { date: '2025-08-31', count: 47 },
    { date: '2025-09-30', count: 51 },
    { date: '2025-10-31', count: 41 },
  ],
  dcpGoalsTrend: [
    { date: '2025-07-31', goalsAchieved: 2 },
    { date: '2025-10-31', goalsAchieved: 8 },
  ],
  membershipBase: 46,
  currentStatus: 'thriving' as const,
  riskFactors: [],
  distinguishedLevel: 'NotDistinguished' as const,
  octoberRenewals: 5,
  aprilRenewals: 3,
  newMembers: 2,
}

// #1441 — the not-found branch now consults the club index before concluding
// a club is gone. Only that one export is stubbed (partial mock): the page's
// other CDN reads keep their existing behaviour in this file.
// #1804 — no club-district history here (never the live CDN): a club absent
// from the district falls back to the club index. The history-backed paths
// are covered by ClubDetailPage.preMove and ClubRedirectPage.programYear.
vi.mock('../../services/cdnClubDistrictHistory', () => ({
  fetchClubDistrictHistoryShard: vi.fn().mockResolvedValue(null),
}))

vi.mock('../../services/cdn', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/cdn')>()),
  fetchCdnClubIndex: vi.fn().mockResolvedValue({ clubs: {} }),
  // #2403 — ProgramYearProvider's default-PY read. Fixture, not the live CDN.
  fetchCdnDates: vi.fn().mockResolvedValue({
    dates: ['2025-10-15'],
    count: 1,
    generatedAt: '2025-10-16T00:00:00Z',
  }),
  // #2408 — the after-paint reads (#1852, #1901): the freshness pill's
  // manifest and latest rankings, and the worldwide race. Fixtures dated to
  // the one snapshot above, with no rankings rows and no race: none of the
  // tests here asserts on that data.
  fetchCdnManifest: vi.fn().mockResolvedValue({
    latestSnapshotDate: '2025-10-15',
    generatedAt: '2025-10-16T00:00:00Z',
  }),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2025-10-15'),
  fetchCdnRankings: vi.fn().mockResolvedValue({
    rankings: [],
    asOfDate: '2025-10-15',
    generatedAt: '2025-10-16T00:00:00Z',
  }),
  fetchCdnGlobalClubRace: vi.fn().mockResolvedValue(null),
  // #2430 — the Recent changes feed's dated snapshot reads. None of the
  // tests here asserts on the feed (its own tests do), so each read
  // resolves to "unavailable", never the live CDN.
  fetchCdnDistrictSnapshot: vi
    .fn()
    .mockRejectedValue(new Error('not read in this test')),
}))

// #2403 — the page's snapshot read, settled with no club record: the hero
// and stats come from the analytics mock below, as every test here assumes.
vi.mock('../../hooks/useMembershipData', () => ({
  useDistrictStatistics: vi.fn(() => ({ data: null, isLoading: false })),
}))

// #1791 — the trend's prior years come from the club's year-end history.
vi.mock('../../hooks/useClubHistory', () => ({
  useClubHistory: vi.fn(() => ({
    rows: [],
    gaps: [],
    clubName: null,
    isLoading: false,
    isError: false,
    error: null,
  })),
}))

vi.mock('../../hooks/useDistrictAnalytics', () => ({
  useDistrictAnalytics: vi.fn(() => ({
    data: {
      districtId: '61',
      allClubs: [baseMockClub],
    },
    isLoading: false,
    error: null,
  })),
  ClubTrend: {},
}))

// Several describes below set a lasting `mockReturnValue` on these hooks, and
// `vi.clearAllMocks()` (setup) keeps implementations and unspent
// `mockReturnValueOnce` values. Under a shuffled order (`--sequence.shuffle`)
// one describe's club then leaked into another's tests. Reset both hooks to
// their factory defaults before every test; a describe's own beforeEach runs
// after this one and still applies (#2405).
beforeEach(() => {
  vi.mocked(useDistrictAnalytics).mockReset()
  vi.mocked(useClubHistory).mockReset()
})

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
})

function renderWithRoute(
  clubId: string = '00000912',
  fromClubsSearch?: string,
  /** Extra router state, e.g. `{ fromEntity }` from an area page (#2646). */
  extraState?: Record<string, unknown>
) {
  const entry =
    fromClubsSearch || extraState
      ? {
          pathname: `/district/61/club/${clubId}`,
          state: {
            ...(fromClubsSearch ? { fromClubsSearch } : {}),
            ...extraState,
          },
        }
      : `/district/61/club/${clubId}`
  return render(
    <QueryClientProvider client={queryClient}>
      <ProgramYearProvider>
        <DarkModeProvider>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route
                path="/district/:districtId/club/:clubId"
                element={<ClubDetailPage />}
              />
            </Routes>
          </MemoryRouter>
        </DarkModeProvider>
      </ProgramYearProvider>
    </QueryClientProvider>
  )
}

describe('ClubDetailPage (#208)', () => {
  afterEach(() => {
    cleanup()
  })

  // #875 (epic #876 Sprint 2, CC-3): the membership trend collapses to a
  // sparkline-then-expand wrapper below 768px. The page's matchMedia mock is
  // writable, so flip the max-width query to mobile for this block only.
  describe('mobile membership-trend collapse (#875)', () => {
    const setMobile = (mobile: boolean) => {
      ;(window.matchMedia as unknown as ReturnType<typeof vi.fn>) = vi
        .fn()
        .mockImplementation((query: string) => ({
          matches: /max-width/.test(query) ? mobile : false,
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }))
    }
    afterEach(() => setMobile(false))

    // #1843 (review §6.3): 2×2 stat strip, Education and Compliance as
    // disclosure cards open by default.
    it('puts the strip at 2×2 and the panels in open disclosure cards (#1843)', () => {
      setMobile(true)
      const { container } = renderWithRoute()
      const grid = container.querySelector('.club-stats-grid') as HTMLElement
      expect(
        [...grid.children].filter(el => el.classList.contains('club-stat'))
      ).toHaveLength(4)
      expect(grid.querySelector('details')).not.toBeNull()
      for (const name of ['Education', 'Compliance']) {
        const region = screen.getByRole('region', { name })
        expect(region.querySelector('details')).toHaveAttribute('open')
      }
    })

    it('collapses the mem-chart behind an expand trigger', () => {
      setMobile(true)
      const { container } = renderWithRoute()
      expect(container.querySelector('svg.mem-chart')).toBeNull()
      expect(
        screen.getByRole('button', { name: /expand membership trend chart/i })
      ).toBeInTheDocument()
    })

    it('opens the mem-chart in a sheet when tapped', () => {
      setMobile(true)
      renderWithRoute()
      fireEvent.click(
        screen.getByRole('button', { name: /expand membership trend chart/i })
      )
      expect(screen.getByRole('dialog')).toBeInTheDocument()
      // The sheet is portalled to document.body, not inside `container`.
      expect(document.querySelector('svg.mem-chart')).not.toBeNull()
    })

    it('renders the mem-chart directly at desktop widths', () => {
      setMobile(false)
      const { container } = renderWithRoute()
      expect(container.querySelector('svg.mem-chart')).not.toBeNull()
      expect(
        screen.queryByRole('button', { name: /expand .* chart/i })
      ).not.toBeInTheDocument()
    })
  })

  it('renders club name and breadcrumbs', () => {
    renderWithRoute()

    // Club name appears in breadcrumb + heading
    expect(
      screen.getAllByText('St Lawrence Toastmasters').length
    ).toBeGreaterThanOrEqual(1)

    // Breadcrumbs (#442) — leading 'Home' crumb removed; trail starts at
    // the parent district. The new hero also renders "District 61" in
    // its sub-line, so query the breadcrumb anchor explicitly.
    expect(screen.queryByText('Home')).not.toBeInTheDocument()
    const breadcrumbLink = screen.getByRole('link', { name: 'District 61' })
    expect(breadcrumbLink).toHaveAttribute('href', '/district/61')
  })

  it('self-titles the document with club and district (#780)', () => {
    renderWithRoute()
    // render() flushes the title effect inside act(), so the title is set
    // synchronously — no waitFor (whose polling would leak a deferred render
    // into the next test and consume its mockReturnValueOnce).
    expect(document.title).toBe(
      'St Lawrence Toastmasters — District 61 — Toast Stats'
    )
  })

  it('renders the District › Clubs › Club trail with a Clubs crumb (#577)', () => {
    renderWithRoute()

    // Intermediate Clubs crumb links to the clubs subview so users coming
    // from a filtered list keep their context.
    const clubsCrumb = screen.getByRole('link', { name: 'Clubs' })
    expect(clubsCrumb).toHaveAttribute('href', '/district/61/clubs')

    // The club name is the current page, not a link.
    const current = screen.getByText('St Lawrence Toastmasters', {
      selector: '[aria-current="page"]',
    })
    expect(current).toBeInTheDocument()
  })

  it('round-trips the prior clubs filter into the Clubs crumb (#577)', () => {
    renderWithRoute('00000912', '?status=vulnerable')

    expect(screen.getByRole('link', { name: 'Clubs' })).toHaveAttribute(
      'href',
      '/district/61/clubs?status=vulnerable'
    )
  })

  it('renders a bottom back link to the same parent as the breadcrumb (#618, #2646)', () => {
    renderWithRoute()

    // #577 removed the old bottom *button* as redundant with the breadcrumb.
    // The #618 redesign reintroduces a bottom back affordance as an anchor.
    // #2646 (UNIT-07): it goes to the SAME parent as the breadcrumb and the
    // phone back arrow (the clubs list), not a third place (the district hub).
    const backLink = screen.getByTestId('club-back-link')
    expect(backLink).toHaveTextContent('Back to Clubs')
    expect(backLink).toHaveAttribute('href', '/district/61/clubs')

    // Still no *button* affordance — the reference is an anchor, and we keep
    // a single styled treatment.
    expect(
      screen.queryAllByRole('button', { name: /Back to Clubs/i })
    ).toHaveLength(0)
  })

  // #2646 (UNIT-07): one parent for the phone back arrow, the breadcrumb's
  // parent crumb and the bottom link. From an area page it is that area.
  describe('one parent for every way up (#2646)', () => {
    const parentHrefs = () => ({
      back: screen.getByTestId('context-bar-back').getAttribute('href'),
      crumb: within(screen.getByTestId('subpage-breadcrumb'))
        .getAllByRole('link')
        .map(a => a.getAttribute('href')),
      bottom: screen.getByTestId('club-back-link').getAttribute('href'),
    })

    it('leads to the clubs list when opened from nowhere in particular', () => {
      renderWithRoute()
      const { back, crumb, bottom } = parentHrefs()
      expect(back).toBe('/district/61/clubs')
      expect(crumb).toEqual(['/district/61', '/district/61/clubs'])
      expect(bottom).toBe('/district/61/clubs')
    })

    it('leads to the area when opened from an area page', () => {
      const AREA = '/district/61/division/A/area/A1'
      renderWithRoute('00000912', undefined, {
        fromEntity: { label: 'Area A1', to: AREA },
      })
      const { back, crumb, bottom } = parentHrefs()
      expect(back).toBe(AREA)
      expect(crumb).toEqual(['/district/61', AREA])
      expect(bottom).toBe(AREA)
      expect(screen.getByTestId('club-back-link')).toHaveTextContent(
        'Back to Area A1'
      )
    })

    it('ignores a fromEntity that points outside this district', () => {
      renderWithRoute('00000912', undefined, {
        fromEntity: { label: 'Elsewhere', to: 'https://example.com/' },
      })
      expect(parentHrefs().back).toBe('/district/61/clubs')
    })

    it('makes the hero Area and Division real links', () => {
      renderWithRoute()
      const hero = document.querySelector('.club-hero__sub') as HTMLElement
      expect(
        within(hero).getByRole('link', { name: 'Area A1' })
      ).toHaveAttribute('href', '/district/61/division/A/area/A1')
      expect(
        within(hero).getByRole('link', { name: 'Division A' })
      ).toHaveAttribute('href', '/district/61/division/A')
    })
  })

  it('renders membership stats grid with correct net change', () => {
    renderWithRoute()

    // Stats labels — #618 renames "Net Change" → "Net Δ" to match the
    // pixel-perfect club-reference.html stat strip. #619 adds a chart-stats
    // row that ALSO labels "Base"/"Current", so those are now non-unique;
    // scope the assertion to the stats grid.
    const grid = screen
      .getAllByText('Base')
      .map(el => el.closest('.club-stats-grid'))
      .find(Boolean)
    expect(grid).toBeTruthy()
    const inGrid = within(grid as HTMLElement)
    expect(inGrid.getByText('Current')).toBeInTheDocument()
    expect(
      inGrid.getByText('Change since the start of the program year')
    ).toBeInTheDocument()
    expect(inGrid.getByText('DCP Goals')).toBeInTheDocument()

    // Net Δ = -5 (appears in stats grid + chart)
    expect(screen.getAllByText('\u22125').length).toBeGreaterThanOrEqual(1)
  })

  // #1441 — now async: the page waits for the club index to settle before it
  // will claim a club is gone, so an unknown id resolves to the not-found panel
  // only once the index comes back without it.
  it('renders not found state for invalid club ID', async () => {
    renderWithRoute('99999999')

    expect(
      await screen.findByRole('heading', {
        level: 1,
        name: /^Club 99999999 isn't in /,
      })
    ).toBeInTheDocument()
  })

  // #2408 — the breadcrumb, freshness-pill and worldwide-race reads wait for
  // the after-paint gate (#1852, #1901). A test that awaits long enough for
  // it to open made them for real: main went red when a slow CI poll in the
  // not-found test let it open. Hold the test past the gate's fallback so
  // the reads always start here; the network guard fails it if any is live.
  it('makes its after-paint reads without reaching the live CDN', async () => {
    renderWithRoute()
    await act(
      () =>
        new Promise<void>(resolve =>
          setTimeout(resolve, AFTER_PAINT_FALLBACK_MS + 50)
        )
    )
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /St Lawrence Toastmasters/,
      })
    ).toBeInTheDocument()
  })

  // #1104 — a transient CDN fetch reject must surface a distinct, retryable
  // error state, NOT the false "Club Not Found" empty state (which claims the
  // club was removed). Error is checked before the loaded-but-absent branch.
  it('renders a retryable error state — not "Club Not Found" — when the analytics fetch rejects', () => {
    const refetch = vi.fn()
    vi.mocked(useDistrictAnalytics).mockReturnValueOnce({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    renderWithRoute()

    expect(screen.queryByTestId('not-found-panel')).not.toBeInTheDocument()
    const retry = screen.getByRole('button', { name: /retry loading data/i })
    expect(retry).toBeInTheDocument()
    fireEvent.click(retry)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('renders DCP status section', () => {
    renderWithRoute()

    expect(screen.getByText('DCP Status')).toBeInTheDocument()
    expect(screen.getByText('Current Level')).toBeInTheDocument()
    // #619 — label matches club-reference.html ("Outlook", was
    // "Distinguished Outlook"). The "DCP Status" panel header supplies context.
    expect(screen.getByText('Outlook')).toBeInTheDocument()
  })

  // #432 — CHARTERED <Month YYYY> in club hero eyebrow. Only one
  // page-mount test here (the "present" case proves the wiring); the
  // absent case is implicitly covered by all other tests in the file
  // (none of which set charterDate). Keeping integration tests narrow
  // honours Lesson 51 / 53 — every page mount adds parallel-coverage
  // contention pressure.
  it('renders the chartered date segment in the eyebrow when charterDate is present', () => {
    const mockedHook = vi.mocked(useDistrictAnalytics)
    mockedHook.mockReturnValueOnce({
      data: {
        districtId: '61',
        allClubs: [{ ...baseMockClub, charterDate: '1987-02-15' }],
      },
      isLoading: false,
      error: null,
      // `as unknown as` — UseQueryResult is a 23-field discriminated union
      // no hand-built mock satisfies; matches the existing cast at l.298 (#1368).
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    renderWithRoute()

    // The eyebrow text concatenates the club id + chartered date.
    // CSS uppercases it; the JSX source uses mixed case.
    expect(
      screen.getByText(/club #00000912 · chartered february 1987/i)
    ).toBeInTheDocument()
  })

  // #1783 — where-it-meets line. One page mount proves the wiring and the
  // never-email/phone rule end to end; the absent case is covered by every
  // other test in this file (none set FAC fields) plus the explicit check.
  it('renders the where-it-meets line and never renders email or phone (#1783)', () => {
    const mockedHook = vi.mocked(useDistrictAnalytics)
    mockedHook.mockReturnValueOnce({
      data: {
        districtId: '61',
        allClubs: [
          {
            ...baseMockClub,
            address: {
              street: `${MADE_UP_STREET} `,
              city: 'Kingston',
              region: 'ON',
              postalCode: 'K0K 0A1',
              country: 'Canada',
            },
            email: 'officer@example.com',
            phone: '+16135550000',
            website: 'https://example.org/',
            meetingDay: 'Tuesday',
            meetingTime: '7:30 pm',
            allowsVirtualAttendance: true,
          },
        ],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    const { container } = renderWithRoute()

    expect(screen.getByText('Tuesday · 7:30 pm')).toBeInTheDocument()
    expect(screen.getByText('Online or hybrid')).toBeInTheDocument()
    expect(screen.getByText('Kingston, ON, Canada')).toBeInTheDocument()
    expect(container.innerHTML).not.toContain(MADE_UP_STREET) // #3593
    expect(
      screen.getByRole('link', { name: /contact on toastmasters\.org/i })
    ).toHaveAttribute(
      'href',
      'https://www.toastmasters.org/Find-a-Club/00000912'
    )

    const html = container.innerHTML
    expect(html).not.toContain('officer@example.com')
    expect(html).not.toContain('6135550000')
    expect(container.querySelector('a[href^="mailto:"]')).toBeNull()
    expect(container.querySelector('a[href^="tel:"]')).toBeNull()
  })

  // #1879 — and never a meeting link. Live shape: TI's FAC carries the Zoom
  // link (sometimes with MtgID + Passcode) in address.street, not website
  // (made-up records in that shape).
  it('never renders a meeting link, meeting ID or passcode (#1879)', () => {
    const mockedHook = vi.mocked(useDistrictAnalytics)
    mockedHook.mockReturnValueOnce({
      data: {
        districtId: '61',
        allClubs: [
          {
            ...baseMockClub,
            address: {
              street:
                'https://us06web.zoom.us/j/999999999, MtgID: 999 9999 999 Passcode:987654',
              city: 'Ottawa',
              region: 'ON',
              postalCode: 'K0K0F6',
              country: 'Canada',
            },
            website:
              'https://9999931.toastmastersclubs.org/agenda-00000000.html',
            meetingDay: 'Mondays',
            meetingTime: '18:30 - 20:00  Ottawa EST',
            allowsVirtualAttendance: true,
          },
        ],
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    const { container } = renderWithRoute()

    expect(screen.getByText('Meets online')).toBeInTheDocument()
    expect(screen.getByText('Ottawa, ON, Canada')).toBeInTheDocument()
    // #1843: the hero link (≥768) and the phone row — both the filtered URL.
    const sites = screen.getAllByRole('link', { name: /club website/i })
    expect(sites).toHaveLength(2)
    for (const site of sites)
      expect(site).toHaveAttribute(
        'href',
        'https://9999931.toastmastersclubs.org/agenda-00000000.html'
      )
    expect(
      screen.getByRole('link', { name: /contact on toastmasters\.org/i })
    ).toBeInTheDocument()

    const html = container.innerHTML
    expect(html).not.toMatch(
      /zoom\.us|teams\.microsoft|teams\.live|meet\.google|webex\.com|gotomeeting|meet\.goto|meet\.jit\.si/i
    )
    expect(html).not.toContain('999999999')
    expect(html).not.toContain('987654')
    expect(html).not.toMatch(/passcode|mtgid/i)
  })

  // #3460 — Find-a-Club's free-text Location and the reports' `location`
  // can name a contact person. The hero shows the structured address only.
  it('never renders the free-text Location or a report location (#3460)', () => {
    const mockedHook = vi.mocked(useDistrictAnalytics)
    mockedHook.mockReturnValueOnce({
      data: {
        districtId: '61',
        allClubs: [
          {
            ...baseMockClub,
            address: { street: '999 Example Street', city: 'Kingston' },
            meetingDay: 'Tuesday',
            meetingTime: '7:30 pm',
            allowsVirtualAttendance: true,
            location: 'Room 4 (ask Jane Example)',
          },
        ],
        districtReports: {
          districtId: '61',
          programYear: '2025-2026',
          generatedAt: '2025-10-16T09:00:00.000Z',
          sections: {
            educationAchievements: {
              sources: [
                {
                  reportType: 'education-achievements',
                  tableId: 'y',
                  asOf: 'October 15, 2025',
                },
              ],
              records: [
                {
                  club: '912',
                  division: 'A',
                  area: 'A1',
                  name: 'St Lawrence Toastmasters',
                  location: 'see Jane Example',
                  award: 'PM1Presentation Mastery Level 1',
                  achievementCount: 4,
                },
              ],
            },
            octoberDuesRenewal: {
              sources: [
                {
                  reportType: 'dues-renewal-october',
                  tableId: 'z',
                  asOf: 'October 15, 2025',
                },
              ],
              records: [
                {
                  club: '912',
                  division: 'A',
                  area: 'A1',
                  renewalStatus: 'Paid',
                  name: 'St Lawrence Toastmasters',
                  location: 'president Jane Example',
                },
              ],
            },
          },
        },
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    const { container } = renderWithRoute()

    expect(container.innerHTML).not.toContain('Jane Example')
    expect(screen.getByText('Kingston')).toBeInTheDocument()
  })

  it('omits the where-it-meets line when the snapshot has no FAC data (#1783)', () => {
    const { container } = renderWithRoute()
    expect(container.querySelector('.club-meets')).toBeNull()
    expect(
      screen.queryByRole('link', { name: /contact on toastmasters\.org/i })
    ).not.toBeInTheDocument()
  })

  // #1790 — Education panel in the §3.2 panel slot, fed by the reports
  // sidecar the analytics hook already fetched for the page's date (R3).
  it('renders the Education panel from the reports ledger, after the trend row (#1790)', () => {
    const mockedHook = vi.mocked(useDistrictAnalytics)
    mockedHook.mockReturnValueOnce({
      data: {
        districtId: '61',
        allClubs: [baseMockClub],
        districtReports: {
          districtId: '61',
          programYear: '2025-2026',
          generatedAt: '2025-10-16T09:00:00.000Z',
          sections: {
            educationAchievements: {
              sources: [
                {
                  reportType: 'education-achievements',
                  tableId: 'c757d313-f815-4b22-93dc-b839d04cec7b',
                  asOf: 'October 15, 2025',
                },
              ],
              records: [
                {
                  club: '912',
                  division: 'A',
                  area: 'A1',
                  name: 'St Lawrence Toastmasters',
                  location: 'Ottawa',
                  award: 'PM1Presentation Mastery Level 1',
                  achievementCount: 4,
                },
              ],
            },
          },
        },
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    const { container } = renderWithRoute()
    const panel = screen.getByRole('region', { name: 'Education' })
    expect(within(panel).getByText('Awards').nextSibling).toHaveTextContent('4')
    const trendGrid = container.querySelector('.club-trend-grid') as HTMLElement
    expect(trendGrid.compareDocumentPosition(panel)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
  })

  it('says education is not available when the date has no reports file (#1790)', () => {
    renderWithRoute()
    expect(
      within(screen.getByRole('region', { name: 'Education' })).getByText(
        /not available for this date/i
      )
    ).toBeInTheDocument()
  })

  // #1790 — Compliance panel beside Education. #1843 — the stat strip is
  // back to eight cells (4×2 from 768, review §6.3): Awards and Coach are
  // read from the Education and Compliance panels directly below it.
  it('renders the Compliance panel; Awards/Coach live in the panels, not the strip (#1790, #1843)', () => {
    const mockedHook = vi.mocked(useDistrictAnalytics)
    mockedHook.mockReturnValueOnce({
      data: {
        districtId: '61',
        allClubs: [baseMockClub],
        districtReports: {
          districtId: '61',
          programYear: '2025-2026',
          generatedAt: '2025-10-16T09:00:00.000Z',
          sections: {
            officerList: {
              sources: [
                {
                  reportType: 'officer-list',
                  tableId: 'x',
                  asOf: 'October 15, 2025',
                },
              ],
              records: [
                {
                  club: '912',
                  clubName: 'St Lawrence Toastmasters',
                  division: 'A',
                  area: 'A1',
                  listStatus: 'Received - 06/20/2025',
                  electionCadence: 'annual',
                  officerListSubmitted: true,
                },
              ],
            },
            educationAchievements: {
              sources: [
                {
                  reportType: 'education-achievements',
                  tableId: 'y',
                  asOf: 'October 15, 2025',
                },
              ],
              records: [
                {
                  club: '912',
                  division: 'A',
                  area: 'A1',
                  name: '',
                  location: '',
                  award: 'PM1Presentation Mastery Level 1',
                  achievementCount: 4,
                },
              ],
            },
            coaches: {
              sources: [
                {
                  reportType: 'coaches',
                  tableId: 'z',
                  asOf: 'October 15, 2025',
                },
              ],
              records: [],
            },
          },
        },
      },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    const { container } = renderWithRoute()
    const panel = screen.getByRole('region', { name: 'Compliance' })
    expect(panel).toHaveTextContent('Received Jun 20, 2025')
    expect(panel).toHaveTextContent('No coach')

    const edu = screen.getByRole('region', { name: 'Education' })
    expect(within(edu).getByText('Awards').nextSibling).toHaveTextContent('4')

    const grid = container.querySelector('.club-stats-grid') as HTMLElement
    expect(
      [...grid.querySelectorAll('.club-stat__label')].map(l => l.textContent)
    ).toEqual([
      'Base',
      'Current',
      'Change since the start of the program year',
      'DCP Goals',
      'Oct Renewals',
      'Apr Renewals',
      'New Members',
      'CSP',
    ])
  })

  it("ticks April dues from the snapshot's districtPerformance row (#3634)", () => {
    const mocked = vi.mocked(useDistrictStatistics)
    const before = mocked.getMockImplementation()!
    mocked.mockImplementation(
      () =>
        ({
          data: {
            data: {
              districtPerformance: [{ Club: '912', 'Apr. Ren.': '10' }],
            },
          },
          isLoading: false,
        }) as unknown as ReturnType<typeof useDistrictStatistics>
    )
    try {
      renderWithRoute()
      expect(
        screen.getByRole('region', { name: 'Compliance' })
      ).toHaveTextContent('10 paid, meets the minimum of 8')
    } finally {
      mocked.mockImplementation(before)
    }
  })

  it('says Compliance is not available when the date has no reports file (#1790)', () => {
    renderWithRoute()
    expect(
      screen.getByRole('region', { name: 'Compliance' })
    ).toHaveTextContent(/not available for this date/i)
  })

  it('renders DCP Goals Progress section', () => {
    renderWithRoute()

    expect(screen.getByText('DCP Goals Progress')).toBeInTheDocument()
    expect(screen.getByText('8 / 10 goals')).toBeInTheDocument()
  })

  it('renders CSP stat card', () => {
    renderWithRoute()

    expect(screen.getByText('CSP')).toBeInTheDocument()
  })
})

// ============================================================
// Provisional Distinguished Badge — ClubDetailPage (#297, #299)
// ============================================================

describe('Provisional Distinguished Badge — ClubDetailPage', () => {
  afterEach(() => {
    cleanup()
  })

  function setClubOverrides(overrides: Record<string, unknown>) {
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: {
        districtId: '61',
        allClubs: [{ ...baseMockClub, ...overrides }],
      },
      isLoading: false,
      error: null,
      // `as unknown as` — UseQueryResult is a 23-field discriminated union
      // no hand-built mock satisfies; matches the existing cast at l.298 (#1368).
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  }

  it('names the first snapshot date as the basis when the club has no base (#2712)', () => {
    setClubOverrides({
      membershipBase: undefined,
      membershipTrend: [
        { date: '2025-07-23', count: 20 },
        { date: '2025-10-31', count: 25 },
      ],
    })
    renderWithRoute()

    expect(screen.getAllByText('Change since Jul 23').length).toBeGreaterThan(0)
    expect(screen.queryByText(/since the start of the program year/)).toBeNull()
  })

  it('puts the basis on the stat strip and the Change row of the chart (#2712)', () => {
    setClubOverrides({
      membershipBase: 46,
      membershipTrend: [
        { date: '2025-07-31', count: 46 },
        { date: '2025-10-31', count: 41 },
      ],
    })
    renderWithRoute()

    // Stat strip and the membership chart's Change row.
    expect(
      screen.getAllByText(/^Change since the start of the program year$/).length
    ).toBeGreaterThanOrEqual(2)
  })

  it('shows "Provisional" when Distinguished and pre-April with low renewals', () => {
    setClubOverrides({
      distinguishedLevel: 'Distinguished',
      aprilRenewals: 3,
      membershipBase: 15,
      membershipTrend: [{ date: '2026-03-15', count: 22 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 6 }],
    })
    renderWithRoute()

    // "Provisional" appears in header badge, DCP card, and gap table
    expect(screen.getAllByText(/Provisional/).length).toBeGreaterThanOrEqual(1)
  })

  it('does NOT show "Provisional" when Distinguished is confirmed', () => {
    setClubOverrides({
      distinguishedLevel: 'Select',
      aprilRenewals: 22,
      membershipBase: 15,
      membershipTrend: [{ date: '2026-03-15', count: 22 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 8 }],
    })
    renderWithRoute()

    // Badge shows "Select" in gap table and header
    expect(screen.getAllByText('Select').length).toBeGreaterThanOrEqual(1)
    expect(screen.queryAllByText(/Provisional/)).toHaveLength(0)
  })

  it('does NOT show "Provisional" for post-April data', () => {
    setClubOverrides({
      distinguishedLevel: 'Distinguished',
      aprilRenewals: 0,
      membershipBase: 15,
      membershipTrend: [{ date: '2026-05-15', count: 20 }],
      dcpGoalsTrend: [{ date: '2026-05-15', goalsAchieved: 6 }],
    })
    renderWithRoute()

    expect(screen.getAllByText('Distinguished').length).toBeGreaterThanOrEqual(
      1
    )
    expect(screen.queryAllByText(/Provisional/)).toHaveLength(0)
  })

  it('shows confirmed fallback level when provisional', () => {
    setClubOverrides({
      // Aspirational: President's (9 goals + 22 members)
      // Confirmed: Distinguished (renewals=19, base=15, netGrowth=4 >= 3)
      distinguishedLevel: 'President',
      aprilRenewals: 19,
      membershipBase: 15,
      membershipTrend: [{ date: '2026-03-15', count: 22 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 9 }],
    })
    renderWithRoute()

    expect(screen.getAllByText(/Provisional/).length).toBeGreaterThanOrEqual(1)
    expect(
      screen.getAllByText(/Confirmed.*Distinguished/).length
    ).toBeGreaterThanOrEqual(1)
  })
})

// ============================================================
// Close-to-Distinguished call-out banner — chrome refresh (#366)
// ============================================================

describe('Close-to-Distinguished call-out — ClubDetailPage', () => {
  afterEach(() => {
    cleanup()
  })

  function setClubOverrides(overrides: Record<string, unknown>) {
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: {
        districtId: '61',
        allClubs: [{ ...baseMockClub, ...overrides }],
      },
      isLoading: false,
      error: null,
      // `as unknown as` — UseQueryResult is a 23-field discriminated union
      // no hand-built mock satisfies; matches the existing cast at l.298 (#1368).
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  }

  it('renders the call-out with redesign chrome class when goals met but members short', () => {
    // 5 goals (gap=0) + 17 members + base 17 (no growth) → memberGap=3
    setClubOverrides({
      membershipBase: 17,
      membershipTrend: [{ date: '2026-03-15', count: 17 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 5 }],
      distinguishedLevel: 'NotDistinguished',
      aprilRenewals: 0,
    })
    renderWithRoute()

    const callout = screen.getByRole('region', {
      name: /close to distinguished/i,
    })
    expect(callout).toHaveClass('club-close-to-distinguished')
  })

  it('positions the call-out between the trend row and the DCP Goals panel (#620)', () => {
    // #620 moves the call-out from above the stats grid to its
    // club-reference.html home: directly below the 2/3 + 1/3 trend row and
    // above the DCP Goals Progress panel.
    setClubOverrides({
      membershipBase: 17,
      membershipTrend: [{ date: '2026-03-15', count: 17 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 5 }],
      distinguishedLevel: 'NotDistinguished',
      aprilRenewals: 0,
    })
    const { container } = renderWithRoute()

    const callout = screen.getByRole('region', {
      name: /close to distinguished/i,
    })
    const trendGrid = container.querySelector('.club-trend-grid') as HTMLElement
    const dcpPanel = screen
      .getByText('DCP Goals Progress')
      .closest('.club-panel') as HTMLElement

    // DOCUMENT_POSITION_FOLLOWING (4): the argument node comes after the
    // reference node in document order.
    // trendGrid → callout → dcpPanel.
    expect(trendGrid.compareDocumentPosition(callout)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    expect(callout.compareDocumentPosition(dcpPanel)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
  })

  it('does not render the call-out when neither goals nor members close', () => {
    setClubOverrides({
      membershipBase: 8,
      membershipTrend: [{ date: '2026-03-15', count: 10 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 1 }],
      distinguishedLevel: 'NotDistinguished',
      aprilRenewals: 0,
    })
    renderWithRoute()

    expect(
      screen.queryByRole('region', { name: /close to distinguished/i })
    ).not.toBeInTheDocument()
  })

  it('renders the call-out at the upper boundary — exactly 3 members short (#903)', () => {
    // #903 tightened the members gap from <=4 (old #433) to <=3 (the canonical
    // gapToDistinguished.members rule). 5 goals (gap=0). For memberGap=3:
    //   absoluteGap = 20 - currentMembers = 3 → currentMembers = 17
    //   growthGap   = 3  - netGrowth      ≥ 3 → netGrowth ≤ 0 → base ≥ 17
    setClubOverrides({
      membershipBase: 17,
      membershipTrend: [{ date: '2026-03-15', count: 17 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 5 }],
      distinguishedLevel: 'NotDistinguished',
      aprilRenewals: 0,
    })
    renderWithRoute()

    expect(
      screen.getByRole('region', { name: /close to distinguished/i })
    ).toBeInTheDocument()
  })

  it('does NOT render the call-out when 4 members short — just past the #903 threshold', () => {
    // #903: memberGap=4 no longer qualifies (was the old #433 boundary).
    // 5 goals (gap=0). currentMembers=16, base=17 → netGrowth=-1,
    // absoluteGap=4, growthGap=4, memberGap=4.
    setClubOverrides({
      membershipBase: 17,
      membershipTrend: [{ date: '2026-03-15', count: 16 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 5 }],
      distinguishedLevel: 'NotDistinguished',
      aprilRenewals: 0,
    })
    renderWithRoute()

    expect(
      screen.queryByRole('region', { name: /close to distinguished/i })
    ).not.toBeInTheDocument()
  })

  it('does NOT render the call-out when 12 members short — original bug case (#433)', () => {
    // 5 goals (gap=0). currentMembers=8, base=17 → netGrowth=-9,
    // absoluteGap=12, growthGap=12, memberGap=12. This is the screenshot.
    setClubOverrides({
      membershipBase: 17,
      membershipTrend: [{ date: '2026-03-15', count: 8 }],
      dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 5 }],
      distinguishedLevel: 'NotDistinguished',
      aprilRenewals: 0,
    })
    renderWithRoute()

    expect(
      screen.queryByRole('region', { name: /close to distinguished/i })
    ).not.toBeInTheDocument()
  })
})

// ── Sprint 2 (#619) — Membership Trend chart + DCP Status panel re-skin ──────
describe('Membership Trend + DCP Status re-skin (#619)', () => {
  // Earlier describes use persistent mockReturnValue; reset to the base club
  // so these assertions see the 4-point PY 2025–2026 trend.
  beforeEach(() => {
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: { districtId: '61', allClubs: [baseMockClub] },
      isLoading: false,
      error: null,
      // `as unknown as` — UseQueryResult is a 23-field discriminated union
      // no hand-built mock satisfies; matches the existing cast at l.298 (#1368).
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  })

  afterEach(() => {
    cleanup()
  })

  it('renders the 2/3 + 1/3 row inside .club-trend-grid', () => {
    renderWithRoute()
    const grid = screen
      .getByText('Membership Trend')
      .closest('.club-trend-grid')
    expect(grid).not.toBeNull()
    // both panels live in the same grid
    expect(within(grid as HTMLElement).getByText('DCP Status')).toBeTruthy()
  })

  it('renders the panel meta with an en-dashed program year and data-point count', () => {
    renderWithRoute()
    // baseMockClub has 4 trend points in PY 2025–2026
    expect(screen.getByText('PY 2025–26 · 4 data points')).toBeInTheDocument()
  })

  it('renders the chart-stats Change as a signed value + signed percent', () => {
    renderWithRoute()
    // base 46 → current 41 → change -5 → -5/46 = -10.9%
    expect(screen.getByText('\u22125 (\u221210.9%)')).toBeInTheDocument()
  })

  it('renders all four key-date verticals labeled Jul 1 / Oct 1 / Apr 1 / Jun 30', () => {
    renderWithRoute()
    expect(screen.getByText('Jul 1')).toBeInTheDocument()
    expect(screen.getByText('Oct 1')).toBeInTheDocument()
    expect(screen.getByText('Apr 1')).toBeInTheDocument()
    expect(screen.getByText('Jun 30')).toBeInTheDocument()
  })

  it('renders the membership chart svg with the .mem-chart class', () => {
    const { container } = renderWithRoute()
    expect(container.querySelector('svg.mem-chart')).not.toBeNull()
  })

  it('renders the Gap to Each Tier section with all four tiers', () => {
    renderWithRoute()
    const section = screen.getByText('Gap to Each Tier').closest('.gap-section')
    expect(section).not.toBeNull()
    const inSection = within(section as HTMLElement)
    expect(inSection.getByText('Distinguished')).toBeInTheDocument()
    expect(inSection.getByText('Select')).toBeInTheDocument()
    expect(inSection.getByText("President's")).toBeInTheDocument()
    expect(inSection.getByText('Smedley')).toBeInTheDocument()
  })
})

// ── #1843 — club page on the mobile primitives ─────────────────────────────
describe('club page primitives (#1843)', () => {
  const located = {
    ...baseMockClub,
    coordinates: { lat: 45.501, lng: -75.502 },
    address: { street: '99 Example Street', city: 'Ottawa', region: 'ON' },
  }
  const neighbour = {
    ...baseMockClub,
    clubId: '00001001',
    clubName: 'Kanata Toastmasters',
    coordinates: { lat: 45.503, lng: -75.504 },
  }
  const mockAnalytics = (clubs: unknown[]) =>
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: { districtId: '61', allClubs: clubs },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

  afterEach(() => cleanup())

  it('renders "Multi-year history" as a row link below the panels', () => {
    mockAnalytics([located, neighbour])
    renderWithRoute()
    const rows = screen.getByRole('list', { name: 'More about this club' })
    expect(
      within(rows).getByRole('link', { name: /Multi-year history/ })
    ).toHaveAttribute('href', '/district/61/club/00000912/history')
  })

  it('links to "This year and last year" below the panels (#3619)', () => {
    mockAnalytics([located, neighbour])
    renderWithRoute()
    const rows = screen.getByRole('list', { name: 'More about this club' })
    expect(
      within(rows).getByRole('link', { name: /This year and last year/ })
    ).toHaveAttribute(
      'href',
      `/district/61/club/${baseMockClub.clubId}/last-year`
    )
  })

  it("moves the club's website into the rows (the phone hero keeps Contact only)", () => {
    mockAnalytics([
      { ...located, website: 'https://stlawrence.example.org/' },
      neighbour,
    ])
    renderWithRoute()
    const rows = screen.getByRole('list', { name: 'More about this club' })
    expect(
      within(rows).getByRole('link', { name: /Club website/ })
    ).toHaveAttribute('href', 'https://stlawrence.example.org/')
  })

  it('renders the static mini-map linking to the club map with this club selected', () => {
    mockAnalytics([located, neighbour])
    const { container } = renderWithRoute()
    const link = screen.getByRole('link', {
      name: /St Lawrence Toastmasters on the District 61 club map/,
    })
    expect(link).toHaveAttribute('href', '/district/61/map?club=00000912')
    expect(container.querySelectorAll('.club-minimap__dot')).toHaveLength(1)
  })

  it('omits the mini-map when the club has no coordinates', () => {
    mockAnalytics([baseMockClub, neighbour])
    const { container } = renderWithRoute()
    expect(container.querySelector('.club-minimap')).toBeNull()
  })
})

// ── #1791 — multi-year membership context ──────────────────────────────────
describe('membership trend with prior program years (#1791)', () => {
  const historyRow = (startYear: number, base: number, end: number) => ({
    startYear,
    label: `${startYear}-${startYear + 1}`,
    yearEndDate: `${startYear + 1}-06-30`,
    hasData: true,
    dcpGoals: 5,
    tierCode: null,
    tierLabel: '—',
    membershipBase: base,
    membershipEnd: end,
    membershipNet: end - base,
    octoberRenewals: null,
    aprilRenewals: null,
    clubStatus: 'Active',
  })

  beforeEach(() => {
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: { districtId: '61', allClubs: [baseMockClub] },
      isLoading: false,
      error: null,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
    vi.mocked(useClubHistory).mockClear()
    vi.mocked(useClubHistory).mockReturnValue({
      // Newest first. The page's PY is 2025-2026 (baseMockClub's dates),
      // so 2025 is not a prior year and must not be drawn.
      rows: [
        historyRow(2025, 46, 41),
        historyRow(2024, 40, 46),
        historyRow(2023, 35, 40),
      ],
      gaps: [],
      clubName: 'St Lawrence Toastmasters',
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    })
  })

  afterEach(() => cleanup())

  it('marks the latest earlier year-end as one reference, not prior-year lines (#2504)', () => {
    const { container } = renderWithRoute()
    expect(container.querySelectorAll('polyline.line--prior')).toHaveLength(0)
    expect(container.querySelector('text.ref-text')).toHaveTextContent(
      '2024–25 year-end 46'
    )
    expect(vi.mocked(useClubHistory)).toHaveBeenCalledWith('61', '00000912')
  })

  it('keeps the stats on the current year only', () => {
    renderWithRoute()
    // base 46 → current 41, unchanged by the prior years.
    expect(screen.getByText('\u22125 (\u221210.9%)')).toBeInTheDocument()
  })
})
