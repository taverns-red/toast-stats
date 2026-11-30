/**
 * District Action List Page (#1231, epic #1228 Sprint 3).
 *
 * Verifies the `/district/:districtId/action-list` route renders the three
 * action sections from existing predicates/visit data, that scope filtering is
 * URL-synced, that links resolve to canonical club/area pages, and that each
 * section has an empty state.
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
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { axe, toHaveNoViolations } from 'jest-axe'
import {
  createMemoryRouter,
  RouterProvider,
  type RouteObject,
} from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import { DarkModeProvider } from '../../contexts/DarkModeContext'
import {
  useDistrictAnalytics,
  type ClubTrend,
} from '../../hooks/useDistrictAnalytics'
import type {
  AreaPerformance,
  DivisionPerformance,
} from '../../utils/divisionStatus'
import { useDistrictCachedDates } from '../../hooks/useDistrictData'
import { useDistrictStatistics } from '../../hooks/useMembershipData'
import { downloadCSV } from '../../utils/csvExport'
import { storageKey } from '../../utils/localStorageStore'
import { ACTION_LIST_COLLAPSE_STORAGE_NAME } from '../../utils/actionListData'

function makeClub(overrides: Partial<ClubTrend> = {}): ClubTrend {
  return {
    clubId: 'c1',
    clubName: 'Club One',
    divisionId: 'A',
    areaId: 'A1',
    areaName: 'Area A1',
    membershipTrend: [
      { date: '2025-07-01', count: 18 },
      { date: '2025-07-15', count: 18 },
    ],
    dcpGoalsTrend: [
      { date: '2025-07-01', goalsAchieved: 0 },
      { date: '2025-07-15', goalsAchieved: 4 },
    ],
    membershipBase: 18,
    aprilRenewals: null,
    cspSubmitted: true,
    currentStatus: 'thriving',
    distinguishedLevel: 'NotDistinguished',
    ...overrides,
  } as ClubTrend
}

// A club the predicate flags (members gap 2, goals 4, CSP submitted).
const closeClub = makeClub({
  clubId: 'close-1',
  clubName: 'Rising Club',
  divisionId: 'A',
  areaId: 'A1',
})

const interventionClub = makeClub({
  clubId: 'int-1',
  clubName: 'Struggling Club',
  divisionId: 'B',
  areaId: 'B2',
  currentStatus: 'intervention-required',
  // Only 1 DCP goal, so it is NOT also close-to-Distinguished — it must appear
  // solely in the intervention section.
  dcpGoalsTrend: [{ date: '2025-07-15', goalsAchieved: 1 }],
})

// #1555: an active club without a Club Success Plan (1 goal, so it is not
// also close-to-Distinguished) and a suspended one that must be footnoted,
// not listed.
const noCspClub = makeClub({
  clubId: 'csp-1',
  clubName: 'Unplanned Club',
  divisionId: 'A',
  areaId: 'A1',
  cspSubmitted: false,
  currentStatus: 'vulnerable',
  dcpGoalsTrend: [{ date: '2025-07-15', goalsAchieved: 1 }],
})
const noCspSuspendedClub = makeClub({
  clubId: 'csp-2',
  clubName: 'Dormant Club',
  divisionId: 'B',
  areaId: 'B2',
  cspSubmitted: false,
  clubStatus: 'Suspended',
  dcpGoalsTrend: [{ date: '2025-07-15', goalsAchieved: 1 }],
})
// #1565: chartered after 1 April of PY 2025-26 — automatic credit for its
// Club Success Plan, so it is footnoted, never listed, whatever its CSP cell.
const springCharterClub = makeClub({
  clubId: 'csp-3',
  clubName: 'Spring Charter Club',
  divisionId: 'B',
  areaId: 'B2',
  cspSubmitted: false,
  charterDate: '2026-04-15',
  currentStatus: 'vulnerable',
  dcpGoalsTrend: [{ date: '2025-07-15', goalsAchieved: 1 }],
})

function makeArea(overrides: Partial<AreaPerformance>): AreaPerformance {
  return {
    areaId: 'A1',
    currentRound: 1,
    clubsMissingCurrentRoundVisit: [],
    clubsMissingCurrentRoundVisitIneligible: [],
    // #2428: the area workbook reads the plan lists too.
    cspTracked: true,
    cspSubmittedCount: 0,
    clubsMissingCsp: [],
    clubsMissingCspIneligible: [],
    recognitionState: {
      level: 'distinguished',
      status: 'provisional',
      pendingRounds: [{ round: 1, deadline: '2025-11-30' }],
      failureReason: null,
    },
    ...overrides,
  } as AreaPerformance
}

const divisionPerf: DivisionPerformance[] = [
  {
    divisionId: 'A',
    areas: [
      makeArea({
        areaId: 'A1',
        currentRound: 1,
        clubsMissingCurrentRoundVisit: [
          { clubNumber: '900', clubName: 'Unvisited Club' },
        ],
      }),
    ],
  } as DivisionPerformance,
  {
    divisionId: 'B',
    areas: [makeArea({ areaId: 'B2', clubsMissingCurrentRoundVisit: [] })],
  } as DivisionPerformance,
]

vi.mock('../../hooks/useDistricts', () => ({
  useDistricts: vi.fn(() => ({
    data: { districts: [{ id: '61', name: 'District 61' }] },
    isLoading: false,
    error: null,
  })),
}))

const analyticsData = {
  allClubs: [closeClub, interventionClub, noCspClub, noCspSuspendedClub],
  interventionRequiredClubs: [interventionClub],
}

vi.mock('../../hooks/useDistrictAnalytics', () => ({
  useDistrictAnalytics: vi.fn(() => ({
    data: analyticsData,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  })),
}))

// PY 2025-26 by default (the first year a Club Success Plan was required);
// the #1555 year-gate test swaps in a PY 2024-25 date set.
const DATES_2025_26 = {
  data: {
    dates: ['2025-07-15', '2025-07-01'],
    dateRange: { startDate: '2025-07-01', endDate: '2025-07-15' },
  },
  isLoading: false,
}
const DATES_2024_25 = {
  data: {
    dates: ['2025-05-15', '2025-05-01'],
    dateRange: { startDate: '2025-05-01', endDate: '2025-05-15' },
  },
  isLoading: false,
}
// #1565: the same program year, pinned after the 30 September deadline and
// after the April charter above, so both rules are live on one snapshot.
const DATES_2025_26_MAY = {
  data: {
    dates: ['2026-05-15', '2026-05-01'],
    dateRange: { startDate: '2026-05-01', endDate: '2026-05-15' },
  },
  isLoading: false,
}

vi.mock('../../hooks/useDistrictData', () => ({
  useDistrictCachedDates: vi.fn(() => DATES_2025_26),
}))

// #2405 — the page chrome's CDN reads (program-year dates, the latest
// manifest, the latest rankings) get fixtures; nothing reaches the live CDN.
// Rankings carry no rows: nothing on this page is read from them.
vi.mock('../../services/cdn', async importOriginal => ({
  ...(await importOriginal<typeof import('../../services/cdn')>()),
  fetchCdnDates: vi.fn().mockResolvedValue({
    dates: ['2025-07-01', '2025-07-15'],
    count: 2,
    generatedAt: '2025-07-16T00:00:00Z',
  }),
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

vi.mock('../../utils/csvExport', async () => {
  const actual = await vi.importActual<typeof import('../../utils/csvExport')>(
    '../../utils/csvExport'
  )
  return { ...actual, downloadCSV: vi.fn() }
})

vi.mock('../../hooks/useMembershipData', () => ({
  useDistrictStatistics: vi.fn(() => ({
    data: { asOfDate: '2025-07-15' },
    isLoading: false,
  })),
}))

// Partial mock: only the extractor is stubbed. `isIneligibleStatus` (the
// predicate `summarizeCspCompletion` shares with the raw path, #1555) must
// stay real.
vi.mock('../../utils/extractDivisionPerformance', async () => {
  const actual = await vi.importActual<
    typeof import('../../utils/extractDivisionPerformance')
  >('../../utils/extractDivisionPerformance')
  return { ...actual, extractDivisionPerformance: vi.fn(() => divisionPerf) }
})

expect.extend(toHaveNoViolations)

const DistrictActionListPage = React.lazy(
  () => import('../DistrictActionListPage')
)

// Compile the page's module graph once, up front (#2211, the DistrictMapPage
// idiom): otherwise the FIRST test's 1 s findBy window pays Vite's cold
// transform of the whole graph and, under CI contention, times out on the
// lazy route's `Loading…` fallback. A cold-start cost, not a slow render.
beforeAll(async () => {
  await import('../DistrictActionListPage')
}, 30_000)

const renderAt = (initialUrl: string) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const routes: RouteObject[] = [
    {
      path: '/district/:districtId/action-list',
      element: (
        <Suspense fallback={<div>Loading…</div>}>
          <DistrictActionListPage />
        </Suspense>
      ),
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

/** The rendered section order, top to bottom (#1569). */
const renderedOrder = () =>
  Array.from(document.querySelectorAll('.action-list-section')).map(s =>
    s.getAttribute('data-testid')
  )

/** A section's disclosure header button (#1569). A collapsed first section
 *  also holds its peek's "Show all" button (#3290), so take the heading's. */
const headingToggle = (section: HTMLElement): HTMLElement =>
  within(section.querySelector('h3')!).getByRole('button')

const toggleOf = (testId: string) => headingToggle(screen.getByTestId(testId))

/* #1577 — the section bodies are real tables now, so the helpers below read
   structure back OUT of the DOM (`<th>` elements, `<tr>` counts, cell order)
   rather than asserting the column spec that went in. A renderer that
   reordered or flattened the columns would still have been handed the same
   spec, so only the rendered shape is evidence. */

/** A section's visible column headers, left to right. */
const headersOf = (testId: string): string[] =>
  Array.from(screen.getByTestId(testId).querySelectorAll('thead th')).map(th =>
    (th.textContent ?? '').trim()
  )

/** A section's body rows, each as its cells' text, left to right. */
const cellsOf = (testId: string): string[][] =>
  Array.from(screen.getByTestId(testId).querySelectorAll('tbody tr')).map(tr =>
    Array.from(tr.querySelectorAll('th, td')).map(td =>
      (td.textContent ?? '').trim()
    )
  )

/** Expand a section if it is collapsed — since #1569 only the FIRST section
 *  is open on load, so any test reading another section's rows opens it the
 *  way a user would. */
async function openSection(testId: string): Promise<HTMLElement> {
  const section = await screen.findByTestId(testId)
  const toggle = headingToggle(section)
  if (toggle.getAttribute('aria-expanded') === 'false') {
    await userEvent.click(toggle)
  }
  return section
}

describe('DistrictActionListPage (#1231)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
  })
  afterEach(() => cleanup())

  it('renders the three action sections at /district/:id/action-list', async () => {
    renderAt('/district/61/action-list')
    expect(await screen.findByTestId('action-list-page')).toBeInTheDocument()
    expect(screen.getByTestId('section-close')).toBeInTheDocument()
    expect(screen.getByTestId('section-visits')).toBeInTheDocument()
    expect(screen.getByTestId('section-intervention')).toBeInTheDocument()
  })

  it('shows the close-to-Distinguished club with its concrete gap, linking to the club page', async () => {
    renderAt('/district/61/action-list')
    await openSection('section-close')
    const link = screen.getByRole('link', { name: 'Rising Club' })
    expect(link).toHaveAttribute('href', '/district/61/club/close-1')
    // gap reused from the projection: members gap 2, goals gap 1. Since #1577
    // it is its own "Needs" column, so the cell drops the sentence's "needs"
    // lead-in — the header carries it.
    expect(screen.getByText('2 members + 1 DCP goal')).toBeInTheDocument()
  })

  it('lists the area missing club visits with round + deadline, linking to the area page', async () => {
    renderAt('/district/61/action-list')
    await openSection('section-visits')
    const link = screen.getByRole('link', { name: 'Area A1' })
    expect(link).toHaveAttribute('href', '/district/61/division/A/area/A1')
    // #1577 — one column each: Area · Unvisited · Round · Due.
    expect(cellsOf('section-visits')[0]).toEqual([
      'Area A1',
      '1',
      '1',
      '2025-11-30',
    ])
  })

  it('lists intervention-required clubs linking to the club page', async () => {
    renderAt('/district/61/action-list')
    await openSection('section-intervention')
    const link = screen.getByRole('link', { name: 'Struggling Club' })
    expect(link).toHaveAttribute('href', '/district/61/club/int-1')
  })

  it('URL-syncs scope: ?division=B drops the division-A items', async () => {
    renderAt('/district/61/action-list?division=B')
    await screen.findByTestId('action-list-page')
    // Every section open, so the absences below are the scope filter's doing
    // and not the #1569 default collapse.
    await openSection('section-close')
    await openSection('section-visits')
    await openSection('section-intervention')
    // Division A close club + visit gap are filtered out; B intervention stays.
    expect(
      screen.queryByRole('link', { name: 'Rising Club' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('link', { name: 'Area A1' })
    ).not.toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Struggling Club' })
    ).toBeInTheDocument()
  })

  it('renders empty states for every section when the scope matches nothing', async () => {
    renderAt('/district/61/action-list?division=ZZ')
    await screen.findByTestId('action-list-page')
    expect(
      screen.getByText(/No clubs are within reach of Distinguished/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Every area has completed the current round/)
    ).toBeInTheDocument()
    expect(
      screen.getByText(/No clubs are flagged intervention-required/)
    ).toBeInTheDocument()
  })

  it('marks the Action List subnav item active and self-titles the document', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    expect(
      screen.getByRole('link', { name: 'Action List', current: 'page' })
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(document.title).toBe('District 61 Action List — Toast Stats')
    )
  })
})

/**
 * Fourth section: clubs without a Club Success Plan (#1555, spec §6.4).
 * Present only for a program year in which a plan was required — the page
 * passes its own `effectiveProgramYear` to `buildActionList` (R3).
 */
describe('DistrictActionListPage — Clubs without a Club Success Plan (#1555)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
  })
  afterEach(() => {
    cleanup()
    // The May-snapshot tests below add the spring-charter club; put the
    // default roster back so the other tests keep their badge counts.
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: analyticsData,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  })

  it('renders the section first while actionable, with a count badge, club link and meta', async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-csp')
    expect(section).toHaveAttribute('aria-labelledby', 'action-csp')
    expect(section).toHaveTextContent('Clubs without a Club Success Plan')
    // Suspended club is footnoted, not counted — badge is 1.
    expect(
      section.querySelector('.action-list-section__count')
    ).toHaveTextContent('1')
    const link = screen.getByRole('link', { name: 'Unplanned Club' })
    expect(link).toHaveAttribute('href', '/district/61/club/csp-1')
    // #1565: pinned 2025-07-15, an existing club → due 30 September 2025.
    // #1577 — one column each: Club · Area · Due · Health.
    expect(cellsOf('section-csp')[0]).toEqual([
      'Unplanned Club',
      'A/A1',
      '30 September 2025',
      'Vulnerable',
    ])
    // #1569 — pinned 2025-07-15, before the 30 September deadline, so the CSP
    // section leads: csp → close → visits → intervention.
    expect(renderedOrder()).toEqual([
      'section-csp',
      'section-close',
      'section-visits',
      'section-intervention',
    ])
  })

  it('footnotes suspended/ineligible clubs without a plan instead of listing them', async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-csp')
    expect(
      screen.queryByRole('link', { name: 'Dormant Club' })
    ).not.toBeInTheDocument()
    expect(section).toHaveTextContent(
      '1 suspended/ineligible club without a plan is not listed.'
    )
  })

  it('keeps the footnote under its peek when the leading section is collapsed (#3290)', async () => {
    const key = storageKey(ACTION_LIST_COLLAPSE_STORAGE_NAME)
    window.localStorage.setItem(key, JSON.stringify({ 'action-csp': false }))
    try {
      renderAt('/district/61/action-list')
      const section = await screen.findByTestId('section-csp')
      expect(headingToggle(section)).toHaveAttribute('aria-expanded', 'false')
      expect(within(section).getByTestId('section-csp-peek')).toHaveTextContent(
        '1 suspended/ineligible club without a plan is not listed.'
      )
    } finally {
      window.localStorage.removeItem(key)
    }
  })

  it('mentions Club Success Plans in the intro paragraph', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    // #1569 — the clause order tracks the rendered order, and before the
    // deadline the Club Success Plan leads.
    expect(
      screen.getByText(
        /clubs without a Club Success Plan, clubs within reach of Distinguished/
      )
    ).toBeInTheDocument()
  })

  it('scopes to ?area= like the other sections, with the empty state when nothing matches', async () => {
    renderAt('/district/61/action-list?area=B2')
    const section = await screen.findByTestId('section-csp')
    // B2 holds only the suspended club: nothing listed, but it is footnoted.
    expect(
      screen.queryByRole('link', { name: 'Unplanned Club' })
    ).not.toBeInTheDocument()
    expect(section).toHaveTextContent(
      'Every active club in this scope has submitted its Club Success Plan.'
    )
    expect(section).toHaveTextContent(
      '1 suspended/ineligible club without a plan is not listed.'
    )
  })

  it('exports one "Club Success Plan not submitted" CSV row per listed club', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    screen.getByRole('button', { name: 'Export CSV' }).click()
    await waitFor(() => expect(downloadCSV).toHaveBeenCalledTimes(1))
    const csv = vi.mocked(downloadCSV).mock.calls[0]![0]
    expect(csv).toContain(
      'Club Success Plan not submitted,A,A1,Unplanned Club,CSP due 30 September 2025 · Vulnerable'
    )
    // The footnoted suspended club is not exported.
    expect(csv).not.toContain('Dormant Club')
  })

  it('after the due date the row states the lost eligibility — judged by the pinned date (#1565)', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26_MAY as ReturnType<typeof useDistrictCachedDates>
    )
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-csp')
    // #1577 — the per-row sentence became a marked Due cell plus ONE footnote
    // for the section, so the consequence is stated once rather than 107
    // times. The CSV below still carries the full sentence per row.
    expect(cellsOf('section-csp')[0]).toEqual([
      'Unplanned Club',
      'A/A1',
      '30 September 2025 · overdue',
      'Vulnerable',
    ])
    expect(section).toHaveTextContent(
      'Clubs marked overdue cannot be Distinguished this program year.'
    )
    expect(section).not.toHaveTextContent(/until/)
    // The CSV carries the same terminal wording.
    screen.getByRole('button', { name: 'Export CSV' }).click()
    await waitFor(() => expect(downloadCSV).toHaveBeenCalledTimes(1))
    expect(vi.mocked(downloadCSV).mock.calls[0]![0]).toContain(
      'Club Success Plan not submitted,A,A1,Unplanned Club,CSP not filed by 30 September 2025 — cannot be Distinguished this program year · Vulnerable'
    )
  })

  it('footnotes a club chartered after 1 April as automatic credit instead of listing it (#1565)', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26_MAY as ReturnType<typeof useDistrictCachedDates>
    )
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: {
        ...analyticsData,
        allClubs: [...analyticsData.allClubs, springCharterClub],
      },
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
    renderAt('/district/61/action-list?area=B2')
    const section = await screen.findByTestId('section-csp')
    expect(
      screen.queryByRole('link', { name: 'Spring Charter Club' })
    ).not.toBeInTheDocument()
    expect(
      section.querySelector('.action-list-section__count')
    ).toHaveTextContent('0')
    expect(section).toHaveTextContent(
      '1 suspended/ineligible club without a plan is not listed. ' +
        '1 club chartered after 1 April has automatic credit and is not listed.'
    )
  })

  it('renders no CSP section and no intro clause for a pre-2025-26 program year', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2024_25 as ReturnType<typeof useDistrictCachedDates>
    )
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    expect(screen.getByTestId('section-intervention')).toBeInTheDocument()
    expect(screen.queryByTestId('section-csp')).not.toBeInTheDocument()
    expect(screen.queryByText(/Club Success Plan/)).not.toBeInTheDocument()
  })
})

/**
 * Collapsible sections (#1569).
 *
 * Three operator decisions, each proven here:
 *   1. the FIRST section is expanded on load and the rest collapsed (stated
 *      that way so it survives the seasonal reorder below);
 *   2. the collapse state is remembered per browser in localStorage, and a
 *      blocked/throwing store falls back to the default in silence;
 *   3. the Club Success Plan section leads while its deadline can still earn
 *      credit and trails once it has passed — decided by the program year and
 *      pinned date the page already owns (R3), so both windows below are
 *      pinned dates, never a mocked clock.
 */
describe('DistrictActionListPage — collapsible sections (#1569)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
  })
  afterEach(() => cleanup())

  it('expands only the first section on load and leaves the rest collapsed', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    expect(renderedOrder()).toEqual([
      'section-csp',
      'section-close',
      'section-visits',
      'section-intervention',
    ])
    expect(toggleOf('section-csp')).toHaveAttribute('aria-expanded', 'true')
    for (const id of [
      'section-close',
      'section-visits',
      'section-intervention',
    ])
      expect(toggleOf(id)).toHaveAttribute('aria-expanded', 'false')
  })

  it('gives each section real disclosure semantics, count badge included in the name', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    const toggle = toggleOf('section-csp')
    expect(toggle.tagName).toBe('BUTTON')
    expect(toggle).toHaveAccessibleName(/Clubs without a Club Success Plan\s+1/)
    expect(toggle).toHaveAttribute('aria-controls', 'action-csp-panel')
    expect(document.getElementById('action-csp-panel')).toBeInTheDocument()
  })

  it('keeps the count badge visible when collapsed, with only the rows hidden', async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-intervention')
    expect(toggleOf('section-intervention')).toHaveAttribute(
      'aria-expanded',
      'false'
    )
    expect(
      section.querySelector('.action-list-section__count')
    ).toHaveTextContent('1')
    expect(
      screen.queryByRole('link', { name: 'Struggling Club' })
    ).not.toBeInTheDocument()
  })

  it('toggles a section open and closed from its header button', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-close')
    await userEvent.click(toggleOf('section-close'))
    expect(toggleOf('section-close')).toHaveAttribute('aria-expanded', 'true')
    expect(
      screen.getByRole('link', { name: 'Rising Club' })
    ).toBeInTheDocument()
    await userEvent.click(toggleOf('section-close'))
    expect(toggleOf('section-close')).toHaveAttribute('aria-expanded', 'false')
    expect(
      screen.queryByRole('link', { name: 'Rising Club' })
    ).not.toBeInTheDocument()
  })

  it('remembers the collapse state for the next visit in this browser', async () => {
    const first = renderAt('/district/61/action-list')
    await screen.findByTestId('section-close')
    await userEvent.click(toggleOf('section-close')) // open a collapsed one
    await userEvent.click(toggleOf('section-csp')) // close the default-open one
    first.unmount()

    renderAt('/district/61/action-list')
    await screen.findByTestId('section-close')
    expect(toggleOf('section-close')).toHaveAttribute('aria-expanded', 'true')
    expect(toggleOf('section-csp')).toHaveAttribute('aria-expanded', 'false')
  })

  it('falls back to the default silently when localStorage throws', async () => {
    // Fault-inject on THIS page's key only: other stored preferences
    // (ProgramYearContext) are not what #1569 hardened, and blanking them
    // would be testing somebody else's code.
    const elsewhere = new Map<string, string>()
    const blocked = (key: string) => {
      if (key.includes('action-list-sections'))
        throw new Error('localStorage is disabled')
    }
    const getItem = vi
      .spyOn(window.localStorage, 'getItem')
      .mockImplementation(key => {
        blocked(key)
        return elsewhere.get(key) ?? null
      })
    const setItem = vi
      .spyOn(window.localStorage, 'setItem')
      .mockImplementation((key, value) => {
        blocked(key)
        elsewhere.set(key, value)
      })
    try {
      renderAt('/district/61/action-list')
      await screen.findByTestId('section-csp')
      expect(toggleOf('section-csp')).toHaveAttribute('aria-expanded', 'true')
      expect(toggleOf('section-close')).toHaveAttribute(
        'aria-expanded',
        'false'
      )
      // Still usable in-session — the write failure is swallowed.
      await userEvent.click(toggleOf('section-close'))
      expect(toggleOf('section-close')).toHaveAttribute('aria-expanded', 'true')
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })

  it('follows #action-csp into the section even when a stored preference collapsed it', async () => {
    window.localStorage.setItem(
      'toast-stats:v1:action-list-sections',
      JSON.stringify({ 'action-csp': false })
    )
    const scrollIntoView = vi.fn()
    // jsdom has no layout, so the method does not exist at all.
    ;(
      Element.prototype as unknown as { scrollIntoView: unknown }
    ).scrollIntoView = scrollIntoView
    try {
      renderAt('/district/61/action-list#action-csp')
      await screen.findByTestId('section-csp')
      await waitFor(() =>
        expect(toggleOf('section-csp')).toHaveAttribute('aria-expanded', 'true')
      )
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
    } finally {
      delete (Element.prototype as unknown as { scrollIntoView?: unknown })
        .scrollIntoView
    }
  })

  it('leads with the Club Success Plan section, and says so, while it can still earn credit', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    expect(renderedOrder()[0]).toBe('section-csp')
    expect(
      screen.getByText(
        /clubs without a Club Success Plan, clubs within reach of Distinguished, areas with outstanding club visits, and clubs that need intervention\./
      )
    ).toBeInTheDocument()
  })

  it('moves it last — and reorders the intro copy — once the deadline has passed', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26_MAY as ReturnType<typeof useDistrictCachedDates>
    )
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    expect(renderedOrder()).toEqual([
      'section-close',
      'section-visits',
      'section-intervention',
      'section-csp',
    ])
    // The default is still "first expanded", which is now close-to-Distinguished.
    expect(toggleOf('section-close')).toHaveAttribute('aria-expanded', 'true')
    expect(toggleOf('section-csp')).toHaveAttribute('aria-expanded', 'false')
    expect(
      screen.getByText(
        /clubs within reach of Distinguished, areas with outstanding club visits, clubs that need intervention, and clubs without a Club Success Plan\./
      )
    ).toBeInTheDocument()
  })

  it('exports every row of every section regardless of collapse state, in display order', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    // Only the first section is expanded — collapsing is a view concern.
    screen.getByRole('button', { name: 'Export CSV' }).click()
    await waitFor(() => expect(downloadCSV).toHaveBeenCalledTimes(1))
    const csv = vi.mocked(downloadCSV).mock.calls[0]![0]
    for (const row of [
      'Unplanned Club',
      'Rising Club',
      'Area A1',
      'Struggling Club',
    ])
      expect(csv).toContain(row)
    const at = (section: string) => csv.indexOf(section)
    expect(at('Club Success Plan not submitted')).toBeLessThan(
      at('Close to Distinguished')
    )
    expect(at('Close to Distinguished')).toBeLessThan(at('Missing club visits'))
    expect(at('Missing club visits')).toBeLessThan(at('Intervention required'))
  })

  it('renders three correctly ordered sections for a pre-2025-26 program year', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2024_25 as ReturnType<typeof useDistrictCachedDates>
    )
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-close')
    expect(renderedOrder()).toEqual([
      'section-close',
      'section-visits',
      'section-intervention',
    ])
    expect(toggleOf('section-close')).toHaveAttribute('aria-expanded', 'true')
    expect(toggleOf('section-visits')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/Club Success Plan/)).not.toBeInTheDocument()
  })

  /* Structural WCAG scan of the disclosures. It lives in this file rather than
     src/__tests__/accessibility/ so it reuses the page's existing hook mocks
     instead of forking a second copy of them (lessons 61/76); src/pages/
     __tests__/ is already in the integration project, where axe scans belong.

     JSDOM has no layout engine, so axe auto-disables `color-contrast`
     (lesson 075) — a green scan here proves structure, not contrast. Contrast
     and the focus ring are verified live on the PR preview. */
  it('is axe-clean with sections collapsed and after expanding one', async () => {
    const { container } = renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    expect(await axe(container)).toHaveNoViolations()
    await userEvent.click(toggleOf('section-close'))
    expect(await axe(container)).toHaveNoViolations()
  })
})

/**
 * Compact aligned tables (#1577).
 *
 * The four sections carry different payloads, so each gets its own column
 * schema — asserted here by reading the rendered `<th>` elements back out of
 * the document, never the column spec that produced them (a renderer that
 * reordered or flattened its output would have been handed the same spec).
 * The density itself (~28px per row) is a CSS fact jsdom cannot measure; it
 * is measured on the PR preview.
 */
describe('DistrictActionListPage — compact tables (#1577)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
  })
  afterEach(() => cleanup())

  it('gives each section its own column schema, as real <th scope="col">', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    expect(headersOf('section-csp')).toEqual(['Club', 'Area', 'Due', 'Health'])
    expect(headersOf('section-close')).toEqual(['Club', 'Area', 'Needs'])
    expect(headersOf('section-visits')).toEqual([
      'Area',
      'Unvisited',
      'Round',
      'Due',
    ])
    expect(headersOf('section-intervention')).toEqual([
      'Club',
      'Area',
      'Status',
    ])
    for (const testId of [
      'section-csp',
      'section-close',
      'section-visits',
      'section-intervention',
    ]) {
      const ths = screen.getByTestId(testId).querySelectorAll('thead th')
      expect(ths.length).toBeGreaterThan(0)
      for (const th of ths) expect(th).toHaveAttribute('scope', 'col')
    }
  })

  it('captions every table and labels every cell for the mobile card rows', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    for (const [testId, caption] of [
      ['section-csp', 'Clubs without a Club Success Plan'],
      ['section-close', 'Clubs close to Distinguished'],
      ['section-visits', 'Areas missing club visits'],
      ['section-intervention', 'Clubs needing intervention'],
    ] as const) {
      const section = screen.getByTestId(testId)
      expect(section.querySelector('caption')).toHaveTextContent(caption)
      const headers = headersOf(testId)
      for (const tr of section.querySelectorAll('tbody tr')) {
        expect(
          Array.from(tr.querySelectorAll('th, td')).map(td =>
            td.getAttribute('data-label')
          )
        ).toEqual(headers)
      }
    }
  })

  it('renders one body row per listed item, with the club name as the first cell link', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    expect(cellsOf('section-csp')).toHaveLength(1)
    expect(cellsOf('section-close')).toHaveLength(1)
    expect(cellsOf('section-intervention')).toHaveLength(1)
    const firstCell = screen
      .getByTestId('section-csp')
      .querySelector('tbody tr th') as HTMLElement
    const link = within(firstCell).getByRole('link')
    expect(link).toHaveAttribute('href', '/district/61/club/csp-1')
    expect(link).toHaveTextContent('Unplanned Club')
  })

  it('leads the areas section with an AREA link, never a club link', async () => {
    renderAt('/district/61/action-list')
    await openSection('section-visits')
    const firstCell = screen
      .getByTestId('section-visits')
      .querySelector('tbody tr th') as HTMLElement
    const link = within(firstCell).getByRole('link')
    expect(link).toHaveTextContent('Area A1')
    expect(link).toHaveAttribute('href', '/district/61/division/A/area/A1')
    expect(link.getAttribute('href')).not.toContain('/club/')
  })

  it('splits the close-to-Distinguished and intervention rows into their columns', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-close')
    expect(cellsOf('section-close')[0]).toEqual([
      'Rising Club',
      'A/A1',
      '2 members + 1 DCP goal',
    ])
    expect(cellsOf('section-intervention')[0]).toEqual([
      'Struggling Club',
      'B/B2',
      'Intervention required',
    ])
  })

  it('renders no table for an empty section, only its empty state', async () => {
    renderAt('/district/61/action-list?division=ZZ')
    await screen.findByTestId('action-list-page')
    const section = screen.getByTestId('section-close')
    expect(section.querySelector('table')).toBeNull()
    expect(section).toHaveTextContent(
      'No clubs are within reach of Distinguished'
    )
  })

  it('exports byte-identical CSV — the columns are a display split, not a data change', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-csp')
    screen.getByRole('button', { name: 'Export CSV' }).click()
    await waitFor(() => expect(downloadCSV).toHaveBeenCalledTimes(1))
    const csv = vi.mocked(downloadCSV).mock.calls[0]![0]
    expect(csv.split('\n')).toEqual([
      'Section,Division,Area,Item,Detail',
      'Club Success Plan not submitted,A,A1,Unplanned Club,CSP due 30 September 2025 · Vulnerable',
      'Close to Distinguished,A,A1,Rising Club,needs 2 members + 1 DCP goal',
      'Missing club visits,A,A1,Area A1,"1 club unvisited · Round 1, due 2025-11-30"',
      'Intervention required,B,B2,Struggling Club,Club health: intervention required',
    ])
  })
})

// #1833: below 768 every section renders MobileRowList compact rows — the whole
// row links to the club (or area) page, and the row carries the section's key
// facts on line 2.
describe('DistrictActionListPage — phone rows (#1833)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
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

  it('renders each section as row links with its key facts', async () => {
    renderAt('/district/61/action-list')
    const close = await openSection('section-close')
    const closeRow = within(close).getByTestId('mobile-row')
    expect(closeRow).toHaveAttribute('href', '/district/61/club/close-1')
    expect(closeRow).toHaveTextContent('Rising Club')
    // The gap is the point of the row, so it leads line 2 after a short
    // "A/01" area tag — the preview cut "Area A/04 · Needs 2 members + 2 …".
    expect(closeRow.querySelector('.mobile-row__meta')).toHaveTextContent(
      /^A\/\w+ · 2 members \+ 1 DCP goal$/
    )

    const visits = await openSection('section-visits')
    const visitRow = within(visits).getByTestId('mobile-row')
    expect(visitRow).toHaveAttribute('href', '/district/61/division/A/area/A1')
    expect(visitRow).toHaveTextContent('Area A1')
    expect(visitRow).toHaveTextContent('1 unvisited')

    const intervention = await openSection('section-intervention')
    const intRow = within(intervention).getByTestId('mobile-row')
    expect(intRow).toHaveAttribute('href', '/district/61/club/int-1')
    expect(intRow).toHaveTextContent('✗ Intervention')
    expect(within(intervention).queryByRole('table')).toBeNull()
  })
})

/* #1837 — the page's data queries are disabled until the per-district date
 * index resolves, and a disabled query reports `isLoading: false`. The page
 * used to render four empty, collapsed sections for that whole window, and
 * the loaded first section then expanded over them (CLS 0.23 at 375px). */
describe('DistrictActionListPage — date index in flight (#1837)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: undefined,
      isLoading: true,
      isPending: true,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: undefined,
      isLoading: false,
      isPending: true,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: analyticsData,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  })

  it('reserves the sections slot with the loading skeleton, not empty sections', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    expect(
      screen.getByRole('status', { name: 'Loading table' })
    ).toBeInTheDocument()
    expect(screen.queryByTestId('section-close')).toBeNull()
  })

  /* #2511 — the intro sentence names the sections in render order, and that
   * order is not final until the program year and pinned date resolve: it
   * started as four clauses (two lines at 1280px, 63px), then gained the
   * officer-training clause (three lines, 84px) and shoved the controls row
   * and every section down 21px. CLS 0.142 on /district/61/action-list. While
   * the date index is in flight the paragraph must already hold the longest
   * possible sentence — hidden from sight and from assistive tech, so no
   * clause is claimed that may not apply. */
  it('reserves the intro at its longest while the section order is unresolved', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    const intro = document.querySelector('.action-list-page__subtitle')
    expect(intro).not.toBeNull()
    for (const clause of [
      'clubs short of officer training this round',
      'clubs within reach of Distinguished',
      'areas with outstanding club visits',
      'clubs that need intervention',
      'clubs without a Club Success Plan',
    ]) {
      expect(intro).toHaveTextContent(clause)
    }
    expect(intro).toHaveAttribute('aria-hidden', 'true')
  })
})

/* #2524 — the reserve above holds every clause, but the pinned date and the
 * program year are known before the statistics snapshot lands, and they alone
 * decide two clauses: officer training exists only while a round is open, and
 * the Club Success Plan only in a year that tracks it. Reserving a clause that
 * cannot apply leaves a line the final sentence does not fill, and the page
 * moves up ~21px (CLS ~0.01) when the skeleton drops. Reserve only the clauses
 * that can apply. */
describe('DistrictActionListPage — intro reserve once the date is known (#2524)', () => {
  const datesAt = (date: string) =>
    ({
      data: { dates: [date], dateRange: { startDate: date, endDate: date } },
      isLoading: false,
    }) as unknown as ReturnType<typeof useDistrictCachedDates>
  const TRAINING = 'clubs short of officer training this round'
  const CSP = 'clubs without a Club Success Plan'
  const CORE = [
    'clubs within reach of Distinguished',
    'areas with outstanding club visits',
    'clubs that need intervention',
  ]
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: undefined,
      isLoading: true,
      isPending: true,
      isError: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: { asOfDate: '2025-07-15' },
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
  })

  const introAt = async (date: string) => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(datesAt(date))
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    const intro = document.querySelector('.action-list-page__subtitle')
    expect(intro).toHaveAttribute('aria-hidden', 'true')
    return intro
  }

  it('leaves out the officer-training clause between rounds (Oct 15)', async () => {
    const intro = await introAt('2025-10-15')
    expect(intro).not.toHaveTextContent(TRAINING)
    for (const clause of [...CORE, CSP]) expect(intro).toHaveTextContent(clause)
  })

  it('keeps the officer-training clause while a round is open (Nov 15)', async () => {
    const intro = await introAt('2025-11-15')
    for (const clause of [TRAINING, ...CORE, CSP]) {
      expect(intro).toHaveTextContent(clause)
    }
  })

  it('leaves out the Club Success Plan clause in a year that does not track it', async () => {
    const intro = await introAt('2024-10-15')
    expect(intro).not.toHaveTextContent(CSP)
    expect(intro).not.toHaveTextContent(TRAINING)
    for (const clause of CORE) expect(intro).toHaveTextContent(clause)
  })
})

/* #2830 — on a cold load the date index is still in flight, so the page has no
 * resolved date yet. The pinned date is already in the URL, though, and it
 * alone decides the reserve (#2524). Falling back to the longest sentence here
 * holds a line the final sentence leaves empty off-season, and the page moves
 * up ~21px when the skeleton drops. */
describe('DistrictActionListPage — intro reserve on a cold load (#2830)', () => {
  const TRAINING = 'clubs short of officer training this round'
  const CSP = 'clubs without a Club Success Plan'
  const CORE = [
    'clubs within reach of Distinguished',
    'areas with outstanding club visits',
    'clubs that need intervention',
  ]
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: undefined,
      isLoading: true,
      isPending: true,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: undefined,
      isLoading: false,
      isPending: true,
      isError: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
    vi.mocked(useDistrictAnalytics).mockReturnValue({
      data: analyticsData,
      isLoading: false,
      error: null,
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useDistrictAnalytics>)
  })

  // `py` is the program year the URL selects. The page settles on the pinned
  // date only when it falls inside that year, so the reserve may use the date
  // only then.
  const coldIntroAt = async (date: string, py?: number) => {
    renderAt(`/district/61/action-list?date=${date}${py ? `&py=${py}` : ''}`)
    await screen.findByTestId('action-list-page')
    const intro = document.querySelector('.action-list-page__subtitle')
    expect(intro).toHaveAttribute('aria-hidden', 'true')
    return intro
  }
  const expectLongest = (intro: Element | null) => {
    for (const clause of [TRAINING, CSP, ...CORE]) {
      expect(intro).toHaveTextContent(clause)
    }
  }

  it('leaves out the officer-training clause for an off-season date in the URL', async () => {
    const intro = await coldIntroAt('2025-10-15', 2025)
    expect(intro).not.toHaveTextContent(TRAINING)
    for (const clause of [...CORE, CSP]) expect(intro).toHaveTextContent(clause)
  })

  it('keeps the officer-training clause for a round-open date in the URL', async () => {
    const intro = await coldIntroAt('2025-11-15', 2025)
    for (const clause of [TRAINING, ...CORE, CSP]) {
      expect(intro).toHaveTextContent(clause)
    }
  })

  it('leaves out the Club Success Plan clause for a year that does not track it', async () => {
    const intro = await coldIntroAt('2024-10-15', 2024)
    expect(intro).not.toHaveTextContent(CSP)
    expect(intro).not.toHaveTextContent(TRAINING)
  })

  /* The page settles on the pinned date only when it is inside the selected
   * program year (?py=, else the context default). Outside it, the page falls
   * back to that year's latest snapshot, so the date says nothing about the
   * final sentence and the reserve must stay at its longest. */
  it('holds the longest sentence when the date is outside the default program year', async () => {
    expectLongest(await coldIntroAt('2024-10-15'))
  })

  it('holds the longest sentence when the date is outside the program year in ?py=', async () => {
    expectLongest(await coldIntroAt('2026-10-24', 2024))
  })

  it('holds the longest sentence when the URL names no date', async () => {
    renderAt('/district/61/action-list')
    await screen.findByTestId('action-list-page')
    const intro = document.querySelector('.action-list-page__subtitle')
    for (const clause of [TRAINING, CSP, ...CORE]) {
      expect(intro).toHaveTextContent(clause)
    }
  })
})

describe('DistrictActionListPage — officer training (#2296)', () => {
  const datesAt = (date: string) =>
    ({
      data: { dates: [date], dateRange: { startDate: date, endDate: date } },
      isLoading: false,
    }) as unknown as ReturnType<typeof useDistrictCachedDates>
  const row = (
    number: string,
    name: string,
    division: string,
    area: string,
    round1: string,
    round2: string
  ) => ({
    'Club Number': number,
    'Club Name': name,
    Division: division,
    Area: area,
    'Off. Trained Round 1': round1,
    'Off. Trained Round 2': round2,
  })
  const snapshot = {
    data: {
      clubPerformance: [
        row('00001001', 'Short By One', 'A', '01', '4', '3'),
        row('00001002', 'None Trained', 'B', '02', '7', '0'),
        row('00001003', 'All Seven', 'A', '01', '7', '7'),
        {
          ...row('00001004', 'Ineligible Club', 'A', '01', '0', '0'),
          'Club Status': 'Ineligible',
        },
      ],
    },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: snapshot,
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: { asOfDate: '2025-07-15' },
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
  })

  it('while Round 2 is open: lists clubs short of 4 with officers needed', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(datesAt('2025-11-15'))
    renderAt('/district/61/action-list')
    const section = await openSection('section-training')
    expect(
      within(section).getByRole('button', {
        name: /Clubs short of 4\+ officers trained · Round 2/,
      })
    ).toBeInTheDocument()
    expect(cellsOf('section-training')).toEqual([
      ['Short By One', 'A/01', '3', '1 more officer'],
      ['None Trained', 'B/02', '0', '4 more officers'],
    ])
    expect(section).toHaveTextContent('106 days left in the round')
    // Review S3: like the Club Success Plan section, a suspended/ineligible
    // club is footnoted, not listed as a to-do.
    expect(section).not.toHaveTextContent('Ineligible Club')
    expect(section).toHaveTextContent(
      '1 suspended/ineligible club short of the threshold is not listed.'
    )
    expect(
      within(section).getByRole('link', { name: /Training page/ })
    ).toHaveAttribute('href', '/district/61/training')
  })

  it('uses ?threshold= from the URL (7 = all seven officers)', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(datesAt('2025-11-15'))
    renderAt('/district/61/action-list?threshold=7')
    const section = await openSection('section-training')
    expect(section).toHaveTextContent('all seven officers trained · Round 2')
    expect(cellsOf('section-training').map(r => r[0])).toEqual([
      'Short By One',
      'None Trained',
    ])
  })

  it('is absent between rounds (Oct 15)', async () => {
    vi.mocked(useDistrictCachedDates).mockReturnValue(datesAt('2025-10-15'))
    renderAt('/district/61/action-list')
    await screen.findByTestId('section-close')
    expect(screen.queryByTestId('section-training')).toBeNull()
  })
})

describe('DistrictActionListPage — officer training list size (#2296, N10)', () => {
  const twelve = {
    data: {
      clubPerformance: Array.from({ length: 12 }, (_, i) => ({
        'Club Number': String(2000 + i),
        'Club Name': `Club ${String(i).padStart(2, '0')}`,
        Division: 'A',
        Area: '01',
        'Off. Trained Round 1': '7',
        // Clubs 00-01 need 1, the rest need 4: the fewest-needed lead.
        'Off. Trained Round 2': i < 2 ? '3' : '0',
      })),
    },
  }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue({
      data: {
        dates: ['2026-11-15'],
        dateRange: { startDate: '2026-11-15', endDate: '2026-11-15' },
      },
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictCachedDates>)
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: twelve,
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
  })
  afterEach(() => {
    cleanup()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: { asOfDate: '2025-07-15' },
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
  })

  it('is collapsed by default, even when it leads the page', async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-training')
    expect(within(section).getAllByRole('button')[0]).toHaveAttribute(
      'aria-expanded',
      'false'
    )
  })

  it('shows its top three rows while it leads collapsed (#3290)', async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-training')
    const peek = within(section).getByTestId('section-training-peek')
    expect(
      within(peek)
        .getAllByRole('rowheader')
        .map(c => c.textContent)
    ).toEqual(['Club 00', 'Club 01', 'Club 02'])
    expect(
      within(peek).getByRole('button', { name: /^Show all 12,/ })
    ).toBeInTheDocument()
    // Only the leading section peeks: a later collapsed one shows no rows.
    const visits = await screen.findByTestId('section-visits')
    expect(headingToggle(visits)).toHaveAttribute('aria-expanded', 'false')
    expect(within(visits).queryByTestId('section-visits-peek')).toBeNull()
    await userEvent.click(headingToggle(section))
    expect(within(section).queryByTestId('section-training-peek')).toBeNull()
  })

  it('"Show all 12" opens the section on the full list, not 10 rows (#3290)', async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-training')
    await userEvent.click(
      within(section).getByRole('button', { name: /^Show all 12,/ })
    )
    const toggle = headingToggle(section)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(cellsOf('section-training')).toHaveLength(12)
    expect(within(section).queryByRole('button', { name: /Show all/ })).toBe(
      null
    )
    // The clicked button is gone, so focus lands on the heading's control.
    expect(toggle).toHaveFocus()
  })

  it('labels the peek button "Open this section" when it already shows every row (#3290)', async () => {
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: {
        data: {
          clubPerformance: twelve.data.clubPerformance.map((row, i) => ({
            ...row,
            'Off. Trained Round 2': i < 2 ? '3' : '7',
          })),
        },
      },
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-training')
    const peek = within(section).getByTestId('section-training-peek')
    expect(within(peek).getAllByRole('rowheader')).toHaveLength(2)
    expect(within(peek).queryByRole('button', { name: /Show all/ })).toBe(null)
    await userEvent.click(
      within(peek).getByRole('button', { name: /^Open this section,/ })
    )
    expect(headingToggle(section)).toHaveAttribute('aria-expanded', 'true')
    expect(cellsOf('section-training')).toHaveLength(2)
  })

  /* #3385: a screen reader listing the page's buttons heard several bare
     "Show all 12". Each button's name now carries its section's heading;
     the visible label stays the same. */
  const sectionHeadingOf = (section: HTMLElement): string =>
    (
      section.querySelector('.action-list-section__heading-text')
        ?.textContent ?? ''
    ).trim()
  const visibleTextOf = (el: HTMLElement): string => {
    const copy = el.cloneNode(true) as HTMLElement
    copy.querySelectorAll('.sr-only').forEach(n => n.remove())
    return (copy.textContent ?? '').trim()
  }

  it("names the peek's Show all button after its section (#3385)", async () => {
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-training')
    const heading = sectionHeadingOf(section)
    expect(heading).toMatch(/^Clubs short of/)
    const peek = within(section).getByTestId('section-training-peek')
    const button = within(peek).getByRole('button', { name: /^Show all 12/ })
    expect(button).toHaveAccessibleName(`Show all 12, ${heading}`)
    expect(visibleTextOf(button)).toBe('Show all 12')
  })

  it('names the peek\'s "Open this section" button after its section (#3385)', async () => {
    vi.mocked(useDistrictStatistics).mockReturnValue({
      data: {
        data: {
          clubPerformance: twelve.data.clubPerformance.map((row, i) => ({
            ...row,
            'Off. Trained Round 2': i < 2 ? '3' : '7',
          })),
        },
      },
      isLoading: false,
    } as unknown as ReturnType<typeof useDistrictStatistics>)
    renderAt('/district/61/action-list')
    const section = await screen.findByTestId('section-training')
    const heading = sectionHeadingOf(section)
    const peek = within(section).getByTestId('section-training-peek')
    const button = within(peek).getByRole('button', {
      name: /^Open this section/,
    })
    expect(button).toHaveAccessibleName(`Open this section, ${heading}`)
    expect(visibleTextOf(button)).toBe('Open this section')
  })

  it("names the open training list's Show all button after its section (#3385)", async () => {
    renderAt('/district/61/action-list')
    const section = await openSection('section-training')
    const heading = sectionHeadingOf(section)
    const button = within(section).getByRole('button', {
      name: /^Show all 12/,
    })
    expect(button).toHaveAccessibleName(`Show all 12, ${heading}`)
    expect(visibleTextOf(button)).toBe('Show all 12')
  })

  it('shows the 10 clubs needing the fewest officers, then "Show all 12"', async () => {
    renderAt('/district/61/action-list')
    const section = await openSection('section-training')
    expect(cellsOf('section-training')).toHaveLength(10)
    expect(
      cellsOf('section-training')
        .slice(0, 2)
        .map(r => r[3])
    ).toEqual(['1 more officer', '1 more officer'])
    await userEvent.click(
      within(section).getByRole('button', { name: /^Show all 12,/ })
    )
    expect(cellsOf('section-training')).toHaveLength(12)
    // The count badge and the CSV always carry all 12.
    expect(within(section).getAllByRole('button')[0]).toHaveTextContent('12')
  })
})

/* #2428 — the area workbook: one CSV row per club, offered once the scope
   names a single area (the division may be implied by the area). */
describe('DistrictActionListPage — area workbook (#2428)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useDistrictCachedDates).mockReturnValue(
      DATES_2025_26 as ReturnType<typeof useDistrictCachedDates>
    )
  })
  afterEach(() => cleanup())

  it('is not offered until the scope is one area', async () => {
    renderAt('/district/61/action-list?division=A')
    await screen.findByTestId('action-list-page')
    expect(
      screen.queryByRole('button', { name: 'Download area workbook' })
    ).not.toBeInTheDocument()
  })

  it('downloads one row per club in the area, named for the district, area and date', async () => {
    renderAt('/district/61/action-list?area=A1')
    await screen.findByTestId('action-list-page')
    await userEvent.click(
      screen.getByRole('button', { name: 'Download area workbook' })
    )
    await waitFor(() => expect(downloadCSV).toHaveBeenCalledTimes(1))
    const [csv, filename] = vi.mocked(downloadCSV).mock.calls[0]!
    expect(filename).toBe('area_workbook_district_61_area_AA1_2025-07-15.csv')
    const lines = csv.split('\n')
    expect(lines[0]).toMatch(/^Club Number,Club Name,Division,Area,/)
    // Area A1 holds Rising Club and Unplanned Club; nothing from B2.
    expect(lines.slice(1).map(l => l.split(',')[1])).toEqual([
      'Rising Club',
      'Unplanned Club',
    ])
  })
})
