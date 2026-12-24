/**
 * #3645 — the print packs judge area and division recognition on the published
 * confirmed counts, as the Area and Division pages do, and show provisional
 * clubs separately.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, screen, within } from '@testing-library/react'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import AreaPrintPage from '../AreaPrintPage'
import DivisionPrintPage from '../DivisionPrintPage'

const published = vi.hoisted(() => ({
  counts: undefined as unknown,
  clubs: [] as unknown[],
}))

// Both clubs of Area 10 read Distinguished on the snapshot.
const CLUBS = ['123456', '234567'].map(id => ({
  Division: 'A',
  Area: '10',
  'Club Number': id,
  'Club Name': `Club ${id}`,
  'Club Status': 'Active',
  'Club Distinguished Status': 'Distinguished',
  'Division Club Base': '2',
  'Area Club Base': '2',
  'Nov Visit award': '1',
  'May Visit award': '0',
  CSP: 'Y',
}))

vi.mock('../../hooks/useDistrictData', () => ({
  useDistrictCachedDates: () => ({
    data: {
      districtId: '61',
      dates: ['2026-10-27'],
      count: 1,
      dateRange: { startDate: '2026-10-27', endDate: '2026-10-27' },
    },
  }),
}))
vi.mock('../../hooks/useUrlProgramYear', async () => {
  const { getProgramYear } = await import('../../utils/programYear')
  return {
    useUrlProgramYear: () => ({
      selectedProgramYear: getProgramYear(2026),
      setSelectedProgramYear: () => {},
      selectedDate: undefined,
      setSelectedDate: () => {},
    }),
  }
})
vi.mock('../../hooks/useLatestAsOfDate', () => ({
  useGlobalFreshness: () => ({ asOfDate: '2026-10-26', isLatest: true }),
}))
vi.mock('../../hooks/useMembershipData', () => ({
  useDistrictStatistics: () => ({
    data: { divisionPerformance: CLUBS, clubPerformance: CLUBS },
    isLoading: false,
    error: null,
  }),
}))
vi.mock('../../hooks/useDistrictAnalytics', () => ({
  useDistrictAnalytics: () => ({
    data: {
      allClubs: published.clubs,
      interventionRequiredClubs: [],
      distinguishedCountsByDivision: published.counts,
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}))

afterEach(() => {
  published.counts = undefined
  published.clubs = []
  cleanup()
})

function publish(confirmed: number, provisional: number) {
  const distinguishedCounts = { confirmed, provisional }
  published.counts = [
    {
      divisionId: 'A',
      distinguishedCounts,
      areas: [{ areaId: '10', distinguishedCounts }],
    },
  ]
}

/** An analytics club row on 2026-10-27, Success Plan filed. */
function analyticsClub(
  clubId: string,
  distinguishedLevel: string,
  goals: number,
  membershipBase: number,
  aprilRenewals: number
) {
  return {
    clubId,
    clubName: `Club ${clubId}`,
    divisionId: 'A',
    areaId: '10',
    membershipTrend: [{ date: '2026-10-27', count: 22 }],
    dcpGoalsTrend: [{ date: '2026-10-27', goalsAchieved: goals }],
    membershipBase,
    aprilRenewals,
    currentStatus: 'thriving',
    distinguishedLevel,
    cspSubmitted: true,
  }
}

function renderAt(path: string, routePath: string, el: React.ReactElement) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path={routePath} element={el} />
      </Routes>
    </MemoryRouter>
  )
}

const areaPack = () =>
  renderAt(
    '/district/61/division/A/area/10/print',
    '/district/:districtId/division/:divId/area/:areaId/print',
    <AreaPrintPage />
  )
const divisionPack = () =>
  renderAt(
    '/district/61/division/A/print',
    '/district/:districtId/division/:divId/print',
    <DivisionPrintPage />
  )

/** The value beside a Recognition fact's label. */
function fact(label: string) {
  return within(screen.getByTestId('council-pack')).getByText(label, {
    selector: 'dt',
  }).nextElementSibling
}

const areaCells = () =>
  within(screen.getByTestId('council-pack-areas'))
    .getByRole('row', { name: /^10\b/ })
    .querySelectorAll('td')

describe('print packs on confirmed counts (#3645)', () => {
  it('area pack: confirmed headline and status, provisional beside it', () => {
    publish(0, 2)
    areaPack()
    expect(fact('Distinguished clubs')).toHaveTextContent(
      '0 +2 provisional (Distinguished needs 1)'
    )
    expect(fact('Status')?.textContent).toBe('Not Distinguished')
  })

  /* Counting the provisional clubs too would read "-" (achieved). */
  it.each([
    ['area', areaPack, '+1 / +2 / +2'],
    ['division', divisionPack, '+1 / +1 / +2'],
  ])('%s pack: the gap is worked from confirmed clubs only', (_, pack, gap) => {
    publish(0, 2)
    pack()
    expect(fact('Gap to D / S / P')?.textContent).toBe(gap)
  })

  it('division pack: the division and each area row', () => {
    publish(0, 2)
    divisionPack()
    expect(fact('Distinguished clubs')).toHaveTextContent(
      '0 +2 provisional (Distinguished needs 1)'
    )
    expect(fact('Status')?.textContent).not.toMatch(/^(?!Not ).*Distinguished/)
    expect(areaCells()[0]?.textContent).toBe('Not Distinguished')
    expect(areaCells()[2]?.textContent).toBe('0/1 +2 provisional')
  })

  it('keeps the snapshot counts when none are published', () => {
    divisionPack()
    expect(fact('Distinguished clubs')).toHaveTextContent(
      /^2 \(Distinguished needs 1\)$/
    )
    expect(areaCells()[2]?.textContent).toBe('2/1')
  })
})

describe('provisional clubs in the printed roster (#3645)', () => {
  const tier = (name: string) =>
    within(screen.getByTestId('council-pack-roster'))
      .getByRole('row', { name: new RegExp(`^${name}`) })
      .querySelectorAll('td')[3]?.textContent

  it('marks a provisional tier, only above the confirmed level', () => {
    published.clubs = [
      // No level held on renewals alone.
      analyticsClub('123456', 'Distinguished', 5, 18, 10),
      // Renewals hold Distinguished (net growth 3), not Select (needs 5).
      analyticsClub('234567', 'Select', 7, 10, 13),
      // Confirmed.
      analyticsClub('345678', 'Distinguished', 5, 18, 21),
    ]
    areaPack()
    expect(tier('Club 123456')).toBe('Distinguished (provisional)')
    expect(tier('Club 234567')).toBe('Distinguished, Select (provisional)')
    expect(tier('Club 345678')).toBe('Distinguished')
  })
})

/* Paper has no tooltip: the pack that prints "provisional" says what it means. */
describe('the printed key to "provisional" (#3645)', () => {
  const CLUB_KEY =
    'A provisional club is not fully Distinguished yet. It meets every requirement except the April renewals.'
  const AREA_KEY =
    'A provisional area is not confirmed, because a round of club visits is not finished yet.'
  const keys = () => screen.queryByTestId('council-pack-key')?.textContent ?? ''

  it('explains provisional clubs when the counts show them', () => {
    publish(0, 2)
    areaPack()
    expect(keys()).toBe(CLUB_KEY)
  })

  it('explains provisional clubs when only the roster shows one', () => {
    published.clubs = [analyticsClub('123456', 'Distinguished', 5, 18, 10)]
    publish(0, 0)
    areaPack()
    expect(keys()).toBe(CLUB_KEY)
  })

  it.each([
    ['area', areaPack],
    ['division', divisionPack],
  ])('explains a provisional area status on the %s pack', (_, pack) => {
    publish(2, 0)
    pack()
    expect(screen.getByTestId('council-pack').textContent).toContain(
      '(Provisional)'
    )
    expect(keys()).toBe(AREA_KEY)
  })

  it('prints no key when the word is not on the pack', () => {
    publish(0, 0)
    areaPack()
    expect(screen.queryByTestId('council-pack-key')).toBeNull()
  })
})
