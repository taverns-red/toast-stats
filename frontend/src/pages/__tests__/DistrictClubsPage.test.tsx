/**
 * District Clubs Page — Phase 2 of the District IA migration (#570).
 *
 * Verifies the new route `/district/:districtId/clubs` plus its URL-param
 * contract:
 *   - `?status=<thriving|vulnerable|intervention>` for the segmented chip
 *   - `?search=<q>` for the club-name text filter
 *   - `?sort=<field>&dir=<asc|desc>` for sort
 *   - `?page=<n>` for pagination
 * And the legacy redirect: `/district/:id?tab=clubs[&extra]` 301-equivalents
 * to `/district/:id/clubs[?extra]`, translating `f_status`/`f_name` into
 * the new clean parameter names.
 */

import React, { Suspense } from 'react'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  createMemoryRouter,
  RouterProvider,
  type RouteObject,
} from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom'
import {
  useDistrictAnalytics,
  type ClubTrend,
} from '../../hooks/useDistrictAnalytics'
import { useDistrictCachedDates } from '../../hooks/useDistrictData'
import { usePriorYearClubGoals } from '../../hooks/usePriorYearClubGoals'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import { DarkModeProvider } from '../../contexts/DarkModeContext'
import DistrictDetailPage from '../DistrictDetailPage'

const TEST_CLUBS: ClubTrend[] = [
  {
    clubId: '1001',
    clubName: 'Alpha Toastmasters',
    divisionId: 'A',
    divisionName: 'Division A',
    areaId: '11',
    areaName: 'Area 11',
    currentStatus: 'thriving',
    distinguishedLevel: 'Distinguished',
    riskFactors: [],
    membershipTrend: [{ date: '2025-07-01', count: 28 }],
    dcpGoalsTrend: [{ date: '2025-07-01', goalsAchieved: 7 }],
  },
  {
    clubId: '1002',
    clubName: 'Beta Speakers',
    divisionId: 'A',
    divisionName: 'Division A',
    areaId: '12',
    areaName: 'Area 12',
    currentStatus: 'vulnerable',
    distinguishedLevel: 'Select',
    riskFactors: ['DCP checkpoint not met'],
    membershipTrend: [{ date: '2025-07-01', count: 14 }],
    dcpGoalsTrend: [{ date: '2025-07-01', goalsAchieved: 4 }],
  },
  {
    clubId: '1003',
    clubName: 'Gamma Communicators',
    divisionId: 'B',
    divisionName: 'Division B',
    areaId: '21',
    areaName: 'Area 21',
    currentStatus: 'intervention-required',
    distinguishedLevel: 'NotDistinguished',
    riskFactors: ['Membership below 12'],
    membershipTrend: [{ date: '2025-07-01', count: 9 }],
    dcpGoalsTrend: [{ date: '2025-07-01', goalsAchieved: 1 }],
  },
  {
    clubId: '1004',
    clubName: 'Delta Orators',
    divisionId: 'B',
    divisionName: 'Division B',
    areaId: '22',
    areaName: 'Area 22',
    currentStatus: 'thriving',
    distinguishedLevel: 'Smedley',
    riskFactors: [],
    membershipTrend: [{ date: '2025-07-01', count: 31 }],
    dcpGoalsTrend: [{ date: '2025-07-01', goalsAchieved: 9 }],
  },
]

// Pin the DATA-DRIVEN default program year to 2025-2026 (this file's fixture
// PY) so the app doesn't append ?py=2025 to URLs. The default is now sourced
// from CDN snapshot dates (#1300, epic #1298); mocking the hook directly is the
// real semantics (replaces the earlier getCurrentProgramYear() clock-pin
// workaround). Without a matching default the release PR #1253 is blocked.
vi.mock('../../hooks/useDefaultProgramYear', () => ({
  useDefaultProgramYear: () => ({
    year: 2025,
    startDate: '2025-07-01',
    endDate: '2026-06-30',
    label: '2025-2026',
  }),
}))

vi.mock('../../hooks/useDistricts', () => ({
  useDistricts: vi.fn(() => ({
    data: {
      districts: [{ id: '61', name: 'District 61' }],
    },
    isLoading: false,
    error: null,
  })),
}))

vi.mock('../../hooks/useDistrictAnalytics', () => ({
  useDistrictAnalytics: vi.fn(() => ({
    data: {
      allClubs: TEST_CLUBS,
      interventionRequiredClubs: [],
      vulnerableClubs: [],
      distinguishedClubs: { total: 1 },
      distinguishedProjection: null,
      thrivingClubs: [],
      divisionRankings: [],
      topPerformingAreas: [],
      membershipTrend: [],
      topGrowthClubs: [],
      totalMembership: 100,
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  })),
}))

vi.mock('../../hooks/useAggregatedAnalytics', () => ({
  useAggregatedAnalytics: vi.fn(() => ({
    data: null,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  })),
}))

vi.mock('../../hooks/useMembershipData', () => ({
  useDistrictStatistics: vi.fn(() => ({ data: null, isLoading: false })),
}))

vi.mock('../../hooks/usePerformanceTargets', () => ({
  usePerformanceTargets: vi.fn(() => ({ data: null, isLoading: false })),
}))

vi.mock('../../hooks/usePaymentsTrend', () => ({
  usePaymentsTrend: vi.fn(() => ({ data: null, isLoading: false })),
}))

vi.mock('../../hooks/useTimeSeries', () => ({
  useTimeSeries: vi.fn(() => ({ data: null, isLoading: false })),
}))

vi.mock('../../hooks/useDistrictData', () => ({
  useDistrictCachedDates: vi.fn(() => ({
    data: {
      dates: ['2025-07-15', '2025-07-01'],
      dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
    },
    isLoading: false,
  })),
}))

// #2432 — last year's DCP goals for the since-last-year preset. Settled with
// no data; the comparison itself is covered in ClubsTable.sinceLastYear.
vi.mock('../../hooks/usePriorYearClubGoals', () => ({
  usePriorYearClubGoals: vi.fn(() => ({
    data: undefined,
    isLoading: false,
    isError: false,
  })),
}))

vi.mock('../../hooks/useCompetitiveAwards', () => ({
  useCompetitiveAwards: vi.fn(() => ({ data: null, isLoading: false })),
}))

// #2405 — the "since the previous date" diff reads two dated district
// snapshots. Settled with no diff (the page then renders no Changes group,
// which nothing here asserts); `previousRecordedDate` stays real.
vi.mock('../../hooks/useSnapshotDiff', async importOriginal => ({
  ...(await importOriginal<typeof import('../../hooks/useSnapshotDiff')>()),
  useSnapshotDiff: vi.fn(() => ({ data: undefined, isLoading: false })),
}))

// #2405 — the page chrome's latest manifest and rankings reads get fixtures;
// nothing reaches the live CDN. Rankings carry no rows: nothing this file
// asserts is read from them.
vi.mock('../../services/cdn', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/cdn')>()),
  fetchCdnManifest: vi.fn().mockResolvedValue({
    latestSnapshotDate: '2025-07-15',
    generatedAt: '2025-07-16T00:00:00Z',
  }),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2025-07-15'),
  fetchCdnRankings: vi.fn().mockResolvedValue({
    rankings: [],
    asOfDate: '2025-07-15',
    generatedAt: '2025-07-16T00:00:00Z',
  }),
}))

vi.mock('../../components/LazyCharts', () => ({
  LazyMembershipTrendChart: () => null,
  LazyMembershipPaymentsChart: () => null,
  LazyYearOverYearComparison: () => null,
}))

vi.mock('../../components/GlobalRankingsTab', () => ({
  default: () => null,
}))

const DistrictClubsPage = React.lazy(() => import('../DistrictClubsPage'))

// Compile the page's module graph (and its on-demand chunks) once, up front:
// otherwise the first test's 1 s findBy window measures Vite's cold
// transform of the whole graph, not the page; on a slow CI runner that alone
// overruns the window (#2248; same pattern as DistrictMapPage.test.tsx).
beforeAll(async () => {
  await import('../DistrictClubsPage')
})

const renderAt = (initialUrl: string) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })

  const routes: RouteObject[] = [
    { path: '/district/:districtId', element: <DistrictDetailPage /> },
    {
      path: '/district/:districtId/clubs',
      element: (
        <Suspense fallback={<div>Loading…</div>}>
          <DistrictClubsPage />
        </Suspense>
      ),
    },
    // Stub club-detail route so row-click navigation resolves and we can
    // assert the navigation state (filter round-trip, #577).
    {
      path: '/district/:districtId/club/:clubId',
      element: <div>club detail stub</div>,
    },
  ]

  const router = createMemoryRouter(routes, { initialEntries: [initialUrl] })

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <ProgramYearProvider>
        <DarkModeProvider>
          <RouterProvider router={router} />
        </DarkModeProvider>
      </ProgramYearProvider>
    </QueryClientProvider>
  )
  return { ...utils, router }
}

// Later describes set a lasting `mockReturnValue`/`mockImplementation` on
// these hooks, which `vi.clearAllMocks()` keeps. Under a shuffled order
// (`--sequence.shuffle`) they leaked into the #570 tests. Reset both to their
// factory defaults before every test; a describe's own beforeEach runs after
// this one and still applies (#2405).
beforeEach(() => {
  vi.mocked(useDistrictAnalytics).mockReset()
  vi.mocked(useDistrictCachedDates).mockReset()
})

describe('DistrictClubsPage (#570 — Phase 2)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders the ClubsTable at /district/:districtId/clubs', async () => {
    renderAt('/district/61/clubs')

    expect(await screen.findByText(/alpha toastmasters/i)).toBeInTheDocument()
    expect(screen.getByText(/beta speakers/i)).toBeInTheDocument()
  })

  it('self-titles the document per route (#780)', async () => {
    renderAt('/district/61/clubs')
    await waitFor(() =>
      expect(document.title).toBe('District 61 clubs — Toast Stats')
    )
  })

  it('has no breadcrumb under the title: the Overview tab is the way back (#577, #2646)', async () => {
    renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)

    // #2646 (HUB-07): the 48px "District 61" crumb under an h1 that already
    // says it moved the section bar by 81px between tabs. Overview, first in
    // the bar, is the way up.
    expect(screen.queryByTestId('subpage-breadcrumb')).toBeNull()
    const subnav = screen.getByRole('navigation', { name: 'District sections' })
    expect(
      within(subnav).getByRole('link', { name: 'Overview' })
    ).toHaveAttribute('href', '/district/61')

    // The ad-hoc "← Back to District 61" button stays gone (#577).
    expect(
      screen.queryByRole('button', { name: /Back to District 61/i })
    ).not.toBeInTheDocument()
  })

  it('renders the District section subnav with Clubs active (#678)', async () => {
    renderAt('/district/61/clubs')
    await screen.findByText(/alpha toastmasters/i)

    const subnav = screen.getByRole('navigation', { name: 'District sections' })
    expect(within(subnav).getByRole('link', { name: 'Clubs' })).toHaveAttribute(
      'aria-current',
      'page'
    )
  })

  it('round-trips the current filter into club navigation state (#577)', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs?status=vulnerable')

    // Only Beta Speakers is vulnerable; click its row.
    const beta = await screen.findByText(/beta speakers/i)
    await user.click(beta)

    expect(router.state.location.pathname).toBe('/district/61/club/1002')
    expect(
      (router.state.location.state as { fromClubsSearch?: string } | null)
        ?.fromClubsSearch
    ).toBe('?status=vulnerable')
  })

  it('URL-syncs a non-status column filter: ?division=B filters to Division B on load (#817)', async () => {
    renderAt('/district/61/clubs?division=B')

    // Division B clubs survive; Division A clubs are excluded.
    expect(await screen.findByText(/gamma communicators/i)).toBeInTheDocument()
    expect(screen.getByText(/delta orators/i)).toBeInTheDocument()
    expect(screen.queryByText(/alpha toastmasters/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/beta speakers/i)).not.toBeInTheDocument()
  })

  it('writes ?distinguished= when a Tier column-filter is applied via the drawer (#817, #902)', async () => {
    // #902 removed the quick-filter chip row; the drawer is now the single UI
    // entry point for column filters. The page-level filter→URL write glue is
    // field-agnostic — exercising it through the surviving drawer keeps the
    // contract covered (the President's-tier preset chip is gone).
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs')
    await screen.findByText(/alpha toastmasters/i)

    await user.click(screen.getByRole('button', { name: /^filters/i }))
    const dialog = screen.getByRole('dialog')
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'President' })
    )

    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('distinguished')).toBe('President')
    })
  })

  it('applies ?status=vulnerable to filter clubs on load', async () => {
    renderAt('/district/61/clubs?status=vulnerable')

    await screen.findByText(/beta speakers/i)
    expect(screen.queryByText(/alpha toastmasters/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/gamma communicators/i)).not.toBeInTheDocument()
  })

  it('maps the "intervention" URL param to the intervention-required filter value', async () => {
    renderAt('/district/61/clubs?status=intervention')

    await screen.findByText(/gamma communicators/i)
    expect(screen.queryByText(/alpha toastmasters/i)).not.toBeInTheDocument()
  })

  it('honors ?preset=close-to-distinguished on load — the toggle is pressed (#979)', async () => {
    renderAt('/district/61/clubs?preset=close-to-distinguished')

    const toggle = await screen.findByRole('button', {
      name: /close to distinguished/i,
    })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
  })

  it('writes ?preset=close-to-distinguished when the preset is toggled on (#979)', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)
    const toggle = screen.getByRole('button', {
      name: /close to distinguished/i,
    })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')

    await user.click(toggle)

    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('preset')).toBe('close-to-distinguished')
    })
  })

  it('clears ?preset= from the URL when the preset is toggled back off (#979)', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(
      '/district/61/clubs?preset=close-to-distinguished'
    )

    const toggle = await screen.findByRole('button', {
      name: /close to distinguished/i,
    })
    expect(toggle).toHaveAttribute('aria-pressed', 'true')

    await user.click(toggle)

    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.has('preset')).toBe(false)
    })
  })

  it('honors ?since=climbed on load and asks for last year at the shown date (#2432)', async () => {
    renderAt('/district/61/clubs?since=climbed')

    const select = await screen.findByRole('combobox', {
      name: /dcp goals since last year/i,
    })
    expect(select).toHaveValue('climbed')
    expect(vi.mocked(usePriorYearClubGoals)).toHaveBeenLastCalledWith(
      '61',
      '2025-07-15',
      expect.arrayContaining(['2025-07-01', '2025-07-15']),
      true
    )
  })

  it('does not ask for last year while the since-last-year preset is off (#2432)', async () => {
    renderAt('/district/61/clubs')
    await screen.findByText(/alpha toastmasters/i)
    expect(vi.mocked(usePriorYearClubGoals)).toHaveBeenLastCalledWith(
      '61',
      '2025-07-15',
      expect.any(Array),
      false
    )
  })

  it('writes and clears ?since= from the preset select (#2432)', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(
      '/district/61/clubs?preset=close-to-distinguished'
    )

    const select = await screen.findByRole('combobox', {
      name: /dcp goals since last year/i,
    })
    await user.selectOptions(select, 'slipped')
    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('since')).toBe('slipped')
      // The other preset keeps its own key.
      expect(params.get('preset')).toBe('close-to-distinguished')
    })

    await user.selectOptions(select, '')
    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.has('since')).toBe(false)
    })
  })

  it('writes ?status= to the URL when the Status filter is applied via the drawer (#902)', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)

    // #902: health-band selection now lives in the Filters drawer (the chip
    // row was removed). Same `status` field, same filter→URL write path.
    await user.click(screen.getByRole('button', { name: /^filters/i }))
    const dialog = screen.getByRole('dialog')
    await user.click(
      within(dialog).getByRole('checkbox', { name: 'vulnerable' })
    )

    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('status')).toBe('vulnerable')
    })
  })

  it('clears ?status= from the URL when the Status filter is unchecked in the drawer (#902)', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs?status=vulnerable')

    await screen.findByText(/beta speakers/i)

    await user.click(screen.getByRole('button', { name: /^filters/i }))
    const dialog = screen.getByRole('dialog')
    const vulnerable = within(dialog).getByRole('checkbox', {
      name: 'vulnerable',
    })
    // Loaded from the URL, so it starts checked; unchecking the only selected
    // value clears the filter and the param.
    expect(vulnerable).toBeChecked()
    await user.click(vulnerable)

    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('status')).toBeNull()
    })
  })

  it('honors ?sort=membership&dir=desc on load', async () => {
    renderAt('/district/61/clubs?sort=membership&dir=desc')

    const rows = await screen.findAllByRole('row')
    // First data row should be Delta (31), then Alpha (28).
    const dataRows = rows.filter(
      r =>
        r.textContent?.includes('Toastmasters') ||
        r.textContent?.includes('Speakers') ||
        r.textContent?.includes('Communicators') ||
        r.textContent?.includes('Orators')
    )
    expect(dataRows[0]?.textContent).toMatch(/delta orators/i)
  })

  it('ignores a legacy ?page= param and renders all clubs — #667', async () => {
    // #667 (epic #665) — pagination removed. A stale ?page= in the URL
    // (e.g. a bookmarked link) must not break the page; all clubs render.
    renderAt('/district/61/clubs?page=2')
    await screen.findByText(/alpha toastmasters/i)
    expect(screen.getByText(/beta speakers/i)).toBeInTheDocument()
  })

  it('redirects /district/:id?tab=clubs to /district/:id/clubs', async () => {
    const { router } = renderAt('/district/61?tab=clubs')

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/district/61/clubs')
    })
  })

  it('translates legacy ?tab=clubs&f_status=vulnerable to ?status=vulnerable', async () => {
    const { router } = renderAt('/district/61?tab=clubs&f_status=vulnerable')

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/district/61/clubs')
      // Order of query params is not contractual; assert presence.
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('status')).toBe('vulnerable')
    })
  })

  it('translates legacy ?tab=clubs&f_name=alpha to ?search=alpha', async () => {
    const { router } = renderAt('/district/61?tab=clubs&f_name=alpha')

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/district/61/clubs')
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('search')).toBe('alpha')
    })
  })

  it('preserves sort/dir but strips legacy page during redirect — #667', async () => {
    // #667 (epic #665) — pagination removed; the legacy redirect drops
    // the obsolete ?page= param while keeping sort/dir.
    const { router } = renderAt(
      '/district/61?tab=clubs&sort=membership&dir=desc&page=2'
    )

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/district/61/clubs')
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('sort')).toBe('membership')
      expect(params.get('dir')).toBe('desc')
      expect(params.get('page')).toBeNull()
    })
  })

  // #1104 — a fetch reject must surface a retryable error state, not silently
  // render an empty ClubsTable (the old `allClubs = analytics?.allClubs || []`
  // collapsed to `[]` on error).
  it('surfaces a retryable error state when the analytics fetch rejects', async () => {
    const refetch = vi.fn()
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    renderAt('/district/61/clubs')

    const retry = await screen.findByRole('button', {
      name: /retry loading data/i,
    })
    expect(screen.queryByText(/alpha toastmasters/i)).not.toBeInTheDocument()
    fireEvent.click(retry)
    expect(refetch).toHaveBeenCalledTimes(1)
  })
})

// #1833: below 768 the clubs list is grouped by division, collapsed. The open
// set is page-owned URL state (`?open=`), so it survives the round-trip to a
// club page and back, and a shared link opens the same divisions.
describe('DistrictClubsPage phone rows — open divisions in the URL (#1833)', () => {
  beforeEach(() => {
    // The #1104 error test above pins a rejecting return value with
    // mockReturnValue; reset to the factory's healthy implementation.
    vi.mocked(useDistrictAnalytics).mockReset()
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('opens the divisions named in ?open= and writes toggles back to it', async () => {
    const { router } = renderAt('/district/61/clubs?open=A')
    const a = await screen.findByRole('button', { name: /Division A/ })
    expect(a).toHaveAttribute('aria-expanded', 'true')
    const b = screen.getByRole('button', { name: /Division B/ })
    expect(b).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(b)
    await waitFor(() =>
      expect(router.state.location.search).toContain('open=A%2CB')
    )
    expect(screen.getByRole('button', { name: /Division B/ })).toHaveAttribute(
      'aria-expanded',
      'true'
    )
  })
})

// #1999: while the snapshot-dates index is still pending, the analytics query
// is disabled — it reports `isLoading: false` with no data, so `allClubs`
// collapsed to `[]` and ClubsTable painted its "No club data is available"
// empty state. Lighthouse then measured LCP on that false empty state. The
// loading skeleton must hold the slot until the data settles; the empty state
// only shows once loading has finished with zero clubs.
describe('DistrictClubsPage loading vs empty state (#1999)', () => {
  const disabledAnalytics = {
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useDistrictAnalytics>

  beforeEach(() => {
    vi.mocked(useDistrictAnalytics).mockReset()
    vi.mocked(useDistrictCachedDates).mockReset()
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictAnalytics).mockReset()
    vi.mocked(useDistrictCachedDates).mockReset()
  })

  it('shows the loading skeleton, not the empty state, while dates are pending', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: undefined,
      isPending: true,
      isLoading: true,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictAnalytics).mockReturnValue(disabledAnalytics)

    renderAt('/district/61/clubs')

    expect(
      await screen.findByRole('status', { name: /loading table/i })
    ).toBeInTheDocument()
    expect(screen.queryByText(/no clubs recorded/i)).toBeNull()
  })

  // #3288: the freshness pill lands with the dates. Without a reserved slot
  // it widened the header's controls at 1024px, the intro beside them
  // narrowed, its eyebrow wrapped to a second line and the table moved down
  // (CLS 0.144 in district-subpages-cls.smoke.ts).
  it('reserves the freshness pill slot while dates are pending', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: undefined,
      isPending: true,
      isLoading: true,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictAnalytics).mockReturnValue(disabledAnalytics)

    renderAt('/district/61/clubs')

    await screen.findByRole('status', { name: /loading table/i })
    expect(screen.getByTestId('freshness-pill-skeleton')).toBeInTheDocument()
    expect(screen.queryByTestId('freshness-pill')).toBeNull()
  })

  // #2636 — a failed date-index fetch used to fall through to "No Clubs
  // Found… no data has been cached yet", blaming the data for a network error.
  it('shows a retryable error, not the empty state, when the dates query fails', async () => {
    const refetchDates = vi.fn()
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: undefined,
      isPending: false,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch: refetchDates,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictAnalytics).mockReturnValue(disabledAnalytics)

    renderAt('/district/61/clubs')

    const retry = await screen.findByRole('button', { name: /try again/i })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.queryByText(/no clubs found/i)).toBeNull()
    expect(screen.queryByText(/cached/i)).toBeNull()
    fireEvent.click(retry)
    expect(refetchDates).toHaveBeenCalledTimes(1)
  })

  it('shows the loading skeleton while dates are known but analytics has no data yet', async () => {
    vi.mocked(useDistrictAnalytics).mockReturnValue(disabledAnalytics)

    renderAt('/district/61/clubs')

    expect(
      await screen.findByRole('status', { name: /loading table/i })
    ).toBeInTheDocument()
    expect(screen.queryByText(/no clubs recorded/i)).toBeNull()
  })

  it('shows the empty state once loading has finished with zero clubs', async () => {
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      ...disabledAnalytics,
      data: { allClubs: [], prospectiveClubs: [] },
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    renderAt('/district/61/clubs')

    // Spec §7 (#2676): "No clubs recorded for District 61 on <date>."
    expect(
      await screen.findByText(/no clubs recorded for district 61/i)
    ).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: /loading table/i })).toBeNull()
  })

  it('shows the empty state when the district has no snapshot dates at all', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: { dates: [] },
      isPending: false,
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictAnalytics).mockReturnValue(disabledAnalytics)

    renderAt('/district/61/clubs')

    expect(
      await screen.findByText(/no clubs recorded for district 61/i)
    ).toBeInTheDocument()
  })
})

// #2370: a snapshot-date change re-keys the analytics query, so — like the real
// useQuery (no placeholderData) — data is undefined until the new date's fetch
// lands. The page shows its skeleton in that window, which unmounts ClubsTable;
// the remount must seed from the CURRENT URL, or the UI drops filters the URL
// still carries.
describe('DistrictClubsPage keeps filters across a snapshot-date change (#2370)', () => {
  const loadedAnalytics = {
    data: {
      allClubs: TEST_CLUBS,
      prospectiveClubs: [],
    },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }
  const pendingAnalytics = {
    data: undefined,
    isLoading: true,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }

  beforeEach(() => {
    // Re-keyed-query semantics: the date the data is for lags the requested
    // date by one effect tick, during which there is no data.
    vi.mocked(useDistrictAnalytics).mockImplementation(((
      _districtId: string | null,
      _startDate?: string,
      endDate?: string
    ) => {
      const [settledFor, setSettledFor] = React.useState(endDate)
      React.useEffect(() => {
        if (settledFor === endDate) return
        const t = setTimeout(() => setSettledFor(endDate), 0)
        return () => clearTimeout(t)
      }, [endDate, settledFor])
      return settledFor === endDate ? loadedAnalytics : pendingAnalytics
    }) as unknown as typeof useDistrictAnalytics)
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictAnalytics).mockReset()
  })

  const changeDate = async (date: string) => {
    const [select] = screen.getAllByTestId('date-chip-select')
    fireEvent.change(select!, { target: { value: date } })
    // The re-keyed query passes through its pending window…
    await screen.findByRole('status', { name: /loading table/i })
    // …and the table comes back once the new date's data lands. (Wait on the
    // skeleton, not a row: which rows show depends on the filters under test.)
    await waitFor(() =>
      expect(
        screen.queryByRole('status', { name: /loading table/i })
      ).toBeNull()
    )
  }

  it('keeps the Close to Distinguished preset in the UI when the URL keeps it', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)
    await user.click(
      screen.getByRole('button', { name: /close to distinguished/i })
    )
    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('preset')).toBe('close-to-distinguished')
    })

    await changeDate('2025-07-01')

    const params = new URLSearchParams(router.state.location.search)
    expect(params.get('date')).toBe('2025-07-01')
    expect(params.get('preset')).toBe('close-to-distinguished')
    expect(
      screen.getByRole('button', { name: /close to distinguished/i })
    ).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps a column filter applied after load in the UI when the URL keeps it', async () => {
    const user = userEvent.setup()
    const { router } = renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)
    await user.click(screen.getByRole('button', { name: /^filters/i }))
    await user.click(
      within(screen.getByRole('dialog')).getByRole('checkbox', {
        name: 'vulnerable',
      })
    )
    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('status')).toBe('vulnerable')
    })
    await user.keyboard('{Escape}')

    await changeDate('2025-07-01')
    expect(screen.getByText(/beta speakers/i)).toBeInTheDocument()

    const params = new URLSearchParams(router.state.location.search)
    expect(params.get('date')).toBe('2025-07-01')
    expect(params.get('status')).toBe('vulnerable')
    // The UI agrees with the URL: only the vulnerable club is listed.
    expect(screen.queryByText(/alpha toastmasters/i)).toBeNull()
  })
})

// #2676 (spec §7): the states the page owns. A pending load keeps the panel
// (so the toolbar does not appear later) with a table-shaped skeleton; a failed
// background refresh never wipes the rows already on screen; and the table says
// which date its data is from.
describe('DistrictClubsPage states (#2676)', () => {
  const loaded = {
    data: { allClubs: TEST_CLUBS, prospectiveClubs: [] },
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as unknown as ReturnType<typeof useDistrictAnalytics>

  beforeEach(() => {
    vi.mocked(useDistrictAnalytics).mockReset()
    vi.mocked(useDistrictCachedDates).mockReset()
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictAnalytics).mockReset()
    vi.mocked(useDistrictCachedDates).mockReset()
  })

  it('holds the panel and a column-sized skeleton while the analytics load', async () => {
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)

    renderAt('/district/61/clubs')

    expect(await screen.findByTestId('clubs-table-skeleton')).toBeVisible()
    // The toolbar is already there, so it does not arrive later and push the
    // table down (CLS).
    expect(screen.getByRole('heading', { name: 'All clubs' })).toBeVisible()
    expect(screen.getByRole('searchbox')).toBeVisible()
  })

  it('keeps the rows and offers a retry when a refresh of the date index fails', async () => {
    const refetchDates = vi.fn()
    vi.mocked(useDistrictAnalytics).mockReturnValue(loaded)
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: {
        dates: ['2025-07-15', '2025-07-01'],
        dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
      },
      isPending: false,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch: refetchDates,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    const user = userEvent.setup()

    renderAt('/district/61/clubs')

    expect(await screen.findByText(/alpha toastmasters/i)).toBeVisible()
    expect(screen.queryByRole('alert')).toBeNull()
    const note = screen.getByRole('status', { name: /couldn.t refresh/i })
    await user.click(within(note).getByRole('button', { name: /retry/i }))
    expect(refetchDates).toHaveBeenCalledTimes(1)
    await user.click(within(note).getByRole('button', { name: /dismiss/i }))
    expect(
      screen.queryByRole('status', { name: /couldn.t refresh/i })
    ).toBeNull()
    expect(screen.getByText(/alpha toastmasters/i)).toBeVisible()
  })

  // #3020: the spec's error title, for either failed query.
  it.each(['dates', 'analytics'] as const)(
    'titles the error panel "Couldn\'t load clubs" when the %s query fails',
    async failed => {
      vi.mocked(useDistrictAnalytics).mockReturnValue({
        data: undefined,
        isLoading: false,
        isError: failed === 'analytics',
        error: failed === 'analytics' ? new Error('Failed to fetch') : null,
        refetch: vi.fn(),
      } as unknown as ReturnType<typeof useDistrictAnalytics>)
      vi.mocked(useDistrictCachedDates).mockReturnValue(
        (failed === 'dates'
          ? {
              data: undefined,
              isPending: false,
              isLoading: false,
              isError: true,
              error: new Error('Failed to fetch'),
              refetch: vi.fn(),
            }
          : {
              data: {
                dates: ['2025-07-15', '2025-07-01'],
                dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
              },
              isPending: false,
              isLoading: false,
              refetch: vi.fn(),
            }) as unknown as ReturnType<typeof useDistrictCachedDates>
      )

      renderAt('/district/61/clubs')

      expect(await screen.findByText("Couldn't load clubs")).toBeVisible()
      expect(screen.queryByText(/failed to load clubs/i)).toBeNull()
    }
  )

  // #3020: Retry retries whatever failed, not only one of the two queries.
  it('retries both queries from the error panel when both failed', async () => {
    const refetch = vi.fn()
    const refetchDates = vi.fn()
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: undefined,
      isPending: false,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch: refetchDates,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)

    renderAt('/district/61/clubs')

    fireEvent.click(await screen.findByRole('button', { name: /try again/i }))
    expect(refetchDates).toHaveBeenCalledTimes(1)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('retries both queries from the refresh note when both failed', async () => {
    const refetch = vi.fn()
    const refetchDates = vi.fn()
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      ...loaded,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: {
        dates: ['2025-07-15', '2025-07-01'],
        dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
      },
      isPending: false,
      isLoading: false,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch: refetchDates,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    const user = userEvent.setup()

    renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)
    const note = screen.getByRole('status', { name: /couldn.t refresh/i })
    await user.click(within(note).getByRole('button', { name: /retry/i }))
    expect(refetchDates).toHaveBeenCalledTimes(1)
    expect(refetch).toHaveBeenCalledTimes(1)
  })

  it('retries only the analytics when only the analytics refresh failed', async () => {
    const refetch = vi.fn()
    const refetchDates = vi.fn()
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      ...loaded,
      isError: true,
      error: new Error('Failed to fetch'),
      refetch,
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: {
        dates: ['2025-07-15', '2025-07-01'],
        dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
      },
      isPending: false,
      isLoading: false,
      refetch: refetchDates,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    const user = userEvent.setup()

    renderAt('/district/61/clubs')

    await screen.findByText(/alpha toastmasters/i)
    const note = screen.getByRole('status', { name: /couldn.t refresh/i })
    await user.click(within(note).getByRole('button', { name: /retry/i }))
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(refetchDates).not.toHaveBeenCalled()
  })

  it('names the date the data is from, not the date asked for', async () => {
    vi.mocked(useDistrictAnalytics).mockReturnValue(loaded)
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: {
        dates: ['2025-07-15', '2025-07-01'],
        dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
      },
      isPending: false,
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)

    // 2025-07-10 has no snapshot, so the page shows the nearest earlier one
    // (resolveRequestedDate, #2635): Jul 1, not the later Jul 15.
    renderAt('/district/61/clubs?date=2025-07-10')

    await screen.findByText(/alpha toastmasters/i)
    const line = screen.getByText(/^Clubs as of /)
    expect(line.textContent).toBe('Clubs as of Jul 1, 2025')
  })
})

// #3272 review: Clear all with a hidden sort must clear both in ONE URL write.
// Two setSearchParams calls in one click race (lesson 070): the second is
// built from the render-time params and brings the cleared filter back.
describe('DistrictClubsPage Clear all with a hidden sort (#3272)', () => {
  beforeEach(() => {
    vi.mocked(useDistrictAnalytics).mockReset()
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: true,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }))
    )
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('leaves neither the filter nor the sort in the URL', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(
      '/district/61/clubs?sort=newMembers&dir=desc&membersNeeded=1..'
    )
    await user.click(await screen.findByRole('button', { name: 'Clear all' }))
    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('sort')).toBeNull()
      expect(params.get('dir')).toBeNull()
    })
    const params = new URLSearchParams(router.state.location.search)
    expect(params.get('membersNeeded')).toBeNull()
  })
})

// #3383: "Clear all filters" under an empty table clears the filters, the
// Close to Distinguished preset and since-last-year. Three writes in one click
// race (lesson 070): each is built from the render-time params, so the last
// one puts back what the others cleared.
describe('DistrictClubsPage Clear all filters on an empty table (#3383)', () => {
  afterEach(() => {
    cleanup()
  })

  it('leaves no filter, preset or since in the URL', async () => {
    const user = userEvent.setup()
    const { router } = renderAt(
      '/district/61/clubs?search=zzz-no-club&preset=close-to-distinguished&since=climbed&sort=membership&dir=desc'
    )
    await user.click(
      await screen.findByRole('button', { name: 'Clear all filters' })
    )
    await waitFor(() => {
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('since')).toBeNull()
    })
    const params = new URLSearchParams(router.state.location.search)
    expect(params.get('search')).toBeNull()
    expect(params.get('preset')).toBeNull()
    // Clearing the narrowing leaves the sort alone.
    expect(params.get('sort')).toBe('membership')
    expect(params.get('dir')).toBe('desc')
    // Every club is back.
    expect(await screen.findByText(/alpha toastmasters/i)).toBeInTheDocument()
  })

  // The phone Filter & sort sheet's Clear all has the same three writes, and
  // keeps the search.
  describe('on a phone', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'matchMedia',
        vi.fn().mockImplementation((query: string) => ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          addListener: vi.fn(),
          removeListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }))
      )
    })
    afterEach(() => {
      vi.unstubAllGlobals()
    })

    it('the sheet Clear all leaves only the search in the URL', async () => {
      const user = userEvent.setup()
      const { router } = renderAt(
        '/district/61/clubs?search=alpha&status=thriving&preset=close-to-distinguished&since=climbed'
      )
      await user.click(
        await screen.findByRole('button', { name: /filter & sort/i })
      )
      const sheet = await screen.findByRole('dialog', {
        name: 'Filter & sort',
      })
      await user.click(within(sheet).getByRole('button', { name: 'Clear all' }))
      await waitFor(() => {
        const params = new URLSearchParams(router.state.location.search)
        expect(params.get('since')).toBeNull()
      })
      const params = new URLSearchParams(router.state.location.search)
      expect(params.get('status')).toBeNull()
      expect(params.get('preset')).toBeNull()
      expect(params.get('search')).toBe('alpha')
    })
  })
})
