/**
 * "This year and last year" (#3619). The CDN is a made-up file map, so the
 * page's own reads are under test. In pages/__tests__ (R22).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { screen, render, cleanup, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import {
  onlineManager,
  QueryClientProvider,
  QueryClient,
} from '@tanstack/react-query'
import { ProgramYearProvider } from '../../contexts/ProgramYearContext'
import { DarkModeProvider } from '../../contexts/DarkModeContext'
import ClubLastYearPage from '../ClubLastYearPage'
import type * as Cdn from '../../services/cdn'
import { goalRow } from '../../utils/__tests__/clubLastYear.fixtures'

/* The manifest is cached for the life of the module, so a failure is faked. */
const manifest = vi.hoisted(() => ({ down: false }))
vi.mock('../../services/cdn', async importOriginal => {
  const actual = await importOriginal<object & typeof Cdn>()
  return {
    ...actual,
    fetchCdnManifest: () =>
      manifest.down
        ? Promise.reject(new Error('manifest down'))
        : actual.fetchCdnManifest(),
  }
})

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

const CLUB = '9000001'
const SHARER = '9000002'

interface Row {
  members: number
  newMembers: number
  oct: number
  april?: number
  goals: number
  status?: string
}

function districtFile(row: Row | null) {
  const club = row && {
    clubId: CLUB,
    clubName: 'Maple Test Speakers',
    membershipCount: row.members,
    membershipBase: 15,
    newMembers: row.newMembers,
    octoberRenewals: row.oct,
    aprilRenewals: row.april ?? 0,
    dcpGoals: row.goals,
    clubStatus: row.status ?? 'Active',
    cspSubmitted: true,
    distinguishedStatus: '',
  }
  return {
    districtId: '221',
    status: 'success',
    data: {
      clubs: club ? [club] : [],
      clubPerformance: row
        ? [
            {
              ...goalRow({ level1: 3 }),
              'Club Number': CLUB,
              'Active Members': String(row.members),
              'Goals Met': String(row.goals),
              'Mem. Base': '15',
            },
          ]
        : [],
      districtPerformance: row
        ? [
            {
              Club: CLUB,
              New: String(row.newMembers),
              'Oct. Ren.': String(row.oct),
              'Apr. Ren.': String(row.april ?? 0),
            },
          ]
        : [],
    },
  }
}

const historyClub = (name: string) => ({
  name,
  formerNames: [],
  firstSeen: '2024-07-31',
  lastSeen: '2026-12-20',
  spans: [
    { districtId: '38', from: '2024-07-31', to: '2026-06-30' },
    { districtId: '221', from: '2026-07-31', to: null },
  ],
  byProgramYear: {
    '2024-2025': '38',
    '2025-2026': '38',
    '2026-2027': '221',
  },
})

const shard = (key: string, id: string, name: string) => ({
  _format: { version: '1.1.0', type: 'club-district-history-shard' },
  shard: key,
  asOf: '2026-12-20',
  clubs: { [id]: historyClub(name) },
})

let files: Record<string, unknown>

const thisDecember = {
  members: 12,
  newMembers: 0,
  oct: 12,
  april: 10,
  goals: 2,
}
const lastDecember = {
  members: 14,
  newMembers: 2,
  oct: 13,
  april: 3,
  goals: 2,
}

beforeEach(() => {
  files = {
    'v1/latest.json': { latestSnapshotDate: '2026-12-20' },
    'config/district-snapshot-index.json': {
      districts: {
        '38': ['2024-12-31', '2025-06-30', '2025-12-31', '2026-06-30'],
        '221': ['2026-07-31', '2026-12-20'],
      },
    },
    'config/club-district-history/01.json': shard(
      '01',
      CLUB,
      'Maple Test Speakers'
    ),
    'config/club-district-history/02.json': shard(
      '02',
      SHARER,
      'Harbour Test Club'
    ),
    'snapshots/2026-12-20/district_221.json': districtFile(thisDecember),
    'snapshots/2025-12-31/district_38.json': districtFile(lastDecember),
    'snapshots/2026-06-30/district_38.json': districtFile({
      members: 17,
      newMembers: 5,
      oct: 13,
      april: 23,
      goals: 5,
    }),
    'snapshots/2024-12-31/district_38.json': districtFile({
      members: 16,
      newMembers: 1,
      oct: 14,
      goals: 1,
    }),
    'snapshots/2025-06-30/district_38.json': districtFile(lastDecember),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL) => {
      const url = String(input)
      const key = Object.keys(files).find(k => url.endsWith(k))
      const body = key ? files[key] : null
      return new Response(JSON.stringify(body), {
        status: body ? 200 : 404,
      })
    })
  )
})

afterEach(() => {
  onlineManager.setOnline(true)
  manifest.down = false
  cleanup()
  vi.unstubAllGlobals()
})

function renderAt(url = `/district/221/club/${CLUB}/last-year`) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ProgramYearProvider>
        <DarkModeProvider>
          <MemoryRouter initialEntries={[url]}>
            <Routes>
              <Route
                path="/district/:districtId/club/:clubId/last-year"
                element={<ClubLastYearPage />}
              />
            </Routes>
          </MemoryRouter>
        </DarkModeProvider>
      </ProgramYearProvider>
    </QueryClientProvider>
  )
}

const measure = (name: RegExp) => screen.findByRole('button', { name })
const WAIT = { timeout: 4000 }

describe('ClubLastYearPage (#3619)', () => {
  it('follows a moved club and gives one next step', async () => {
    renderAt()
    expect(
      await screen.findByText(
        '2 new members would match last December.',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
    expect(
      screen.getByText('District 221 (District 38 last year)')
    ).toBeInTheDocument()
    expect(await measure(/^Members/)).toHaveTextContent(
      'Last year 14This year 122 to match last December'
    )
    expect(
      screen.getByRole('heading', { name: 'December 2026 vs December 2025' })
    ).toBeInTheDocument()
    expect(screen.getByText('How last year finished')).toBeInTheDocument()
    // Education has no figure here, so it is not in the total.
    const line = await screen.findByText(
      'Ahead on 1 of 5 measures, level on 1',
      undefined,
      WAIT
    )
    expect(line.previousElementSibling).toHaveTextContent(
      'December 2026 vs December 2025'
    )
  })

  it('shows April renewals as paid so far, with last year’s final', async () => {
    renderAt()
    const april = await measure(/^April renewals/)
    expect(april).toHaveTextContent('paid so far')
    expect(april).toHaveTextContent('7 ahead of last December')
    expect(screen.getByText(/mostly show who paid early/)).toHaveTextContent(
      'Last year’s final count was 23.'
    )
  })

  it('drops “paid so far” once April is in', async () => {
    renderAt(`/district/221/club/${CLUB}/last-year?py=2025&date=2026-06-30`)
    const april = await measure(/^April renewals/)
    expect(april).not.toHaveTextContent('paid so far')
    expect(screen.queryByText(/mostly show who paid early/)).toBeNull()
  })

  it('shows another measure month by month', async () => {
    renderAt()
    const button = await measure(/^New members/)
    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-pressed', 'true')
    const table = await screen.findByRole(
      'table',
      { name: 'New members by month' },
      WAIT
    )
    const december = within(table).getByRole('row', { name: /Dec/ })
    expect(december).toHaveTextContent('Dec20')
  })

  it('shows this year only when there is nothing to compare', async () => {
    files['snapshots/2025-12-31/district_38.json'] = districtFile(null)
    renderAt()
    expect(
      await screen.findByText(
        /We have no figures for your club for December 2025/,
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
    expect(await measure(/^Members/)).not.toHaveTextContent('Last year')
    expect(
      screen.getByRole('heading', { name: 'December 2026' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/^Ahead on/)).toBeNull()
  })

  it('points a club with no members to the district', async () => {
    files['snapshots/2026-12-20/district_221.json'] = districtFile({
      members: 0,
      newMembers: 0,
      oct: 0,
      goals: 0,
      status: 'Ineligible',
    })
    renderAt()
    expect(
      await screen.findByText(
        'Ask your district whether this club can be restarted.',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
  })

  it('compares a past date with the month a year before it', async () => {
    renderAt(`/district/221/club/${CLUB}/last-year?py=2025&date=2025-12-31`)
    expect(await measure(/^Members/)).toHaveTextContent(
      'Last year 16This year 142 to match last December'
    )
    expect(
      screen.getByRole('heading', { name: 'December 2025 vs December 2024' })
    ).toBeInTheDocument()
    expect(screen.queryByText(/isn’t over/)).not.toBeInTheDocument()
  })

  it('reports a failed read, not missing figures', async () => {
    delete files['snapshots/2025-12-31/district_38.json']
    renderAt()
    expect(
      await screen.findByText('Could not load this comparison', undefined, {
        timeout: 8000,
      })
    ).toBeInTheDocument()
    expect(screen.queryByText(/no figures for your club/)).toBeNull()
  })

  it('gives no next step while last year’s file is loading', async () => {
    const real = fetch
    const slow = vi.fn((input: string | URL) =>
      String(input).endsWith('2025-12-31/district_38.json')
        ? new Promise<Response>(() => {})
        : real(input)
    )
    vi.stubGlobal('fetch', slow)
    renderAt()
    await screen.findByRole('heading', { name: 'Maple Test Speakers' }, WAIT)
    await vi.waitFor(() =>
      expect(slow).toHaveBeenCalledWith(
        expect.stringContaining('2025-12-31/district_38.json')
      )
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(screen.queryByText('Next step')).toBeNull()
    expect(
      screen.getByRole('status', { name: 'Loading the comparison' })
    ).toBeInTheDocument()
  })

  it('gives no next step after last year’s file fails', async () => {
    delete files['snapshots/2025-12-31/district_38.json']
    renderAt()
    await screen.findByText('Could not load this comparison', undefined, {
      timeout: 8000,
    })
    expect(screen.queryByText('Next step')).toBeNull()
  })

  it('says it is offline instead of loading forever', async () => {
    onlineManager.setOnline(false)
    renderAt()
    expect(
      await screen.findByText(/You’re offline/, undefined, WAIT)
    ).toBeInTheDocument()
    expect(screen.queryByText('Next step')).toBeNull()
    expect(
      screen.queryByRole('status', { name: 'Loading the comparison' })
    ).toBeNull()
  })

  it('reports a failed club history, not missing figures', async () => {
    delete files['config/club-district-history/01.json']
    renderAt()
    expect(
      await screen.findByText('Could not load this comparison', undefined, {
        timeout: 8000,
      })
    ).toBeInTheDocument()
    expect(screen.queryByText(/no figures/)).toBeNull()
    expect(screen.queryByText('Next step')).toBeNull()
  })

  it('gives no next step for a finished program year', async () => {
    renderAt(`/district/221/club/${CLUB}/last-year?py=2025&date=2026-06-30`)
    expect(
      await screen.findByText(
        'This program year has finished.',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
    expect(screen.queryByText('Next step')).toBeNull()
    expect(await measure(/^Members/)).toHaveTextContent('Last year')
  })

  it('gives no next step mid-year in a finished program year', async () => {
    renderAt(`/district/221/club/${CLUB}/last-year?py=2025&date=2025-12-31`)
    expect(
      await screen.findByText(
        'This program year has finished.',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
    expect(screen.queryByText('Next step')).toBeNull()
  })

  it('hides the step when the newest date can’t be read', async () => {
    manifest.down = true
    renderAt()
    expect(await measure(/^Members/)).toHaveTextContent('Last year')
    expect(screen.queryByText('Next step')).toBeNull()
    expect(screen.queryByText('This program year has finished.')).toBeNull()
  })

  it('says the month chart is offline, not missing figures', async () => {
    renderAt()
    const button = await measure(/^New members/)
    onlineManager.setOnline(false)
    await userEvent.click(button)
    expect(
      await screen.findByText(/You’re offline/, undefined, WAIT)
    ).toBeInTheDocument()
    expect(
      screen.queryByRole('table', { name: 'New members by month' })
    ).toBeNull()
  })

  it('invites the reader to share it with members', async () => {
    renderAt()
    expect(
      await screen.findByText(
        'Bring it to your next club meeting, or share it with your members.',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
  })

  it('names the sharing club from our data', async () => {
    renderAt(`/district/221/club/${CLUB}/last-year?from=${SHARER}`)
    expect(
      await screen.findByText(
        'Shared with you by Harbour Test Club',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
  })

  it.each(['1234567', '9000002x', '%3Cb%3Ehi%3C%2Fb%3E'])(
    'shows nothing for ?from=%s',
    async from => {
      renderAt(`/district/221/club/${CLUB}/last-year?from=${from}`)
      await measure(/^Members/)
      expect(screen.queryByText(/Shared with you/)).toBeNull()
    }
  )
})

/* Education awards, the sixth measure (#3619). */
const REPORT = 'snapshots/2026-12-20/district_221_reports.json'
const ARCHIVE = 'derived/club-education/2025-2026/district_38.json'

const reports = (asOf: string, awards: number) => ({
  districtId: '221',
  programYear: '2026-2027',
  generatedAt: '2026-12-21T09:00:00Z',
  sections: {
    educationAchievements: {
      sources: [{ reportType: 'education-achievements', tableId: 't', asOf }],
      records: [
        {
          club: CLUB,
          award: 'PM1Presentation Mastery Level 1',
          achievementCount: awards,
          division: 'A',
          area: '1',
          name: 'Maple Test Speakers',
          location: '',
        },
      ],
    },
    educationMembers: {
      sources: [],
      records: [{ club: CLUB, membersWithAward: 2 }],
    },
  },
})

const archive = (clubs: object, status = 'ok') => ({
  schemaVersion: '1.0.0',
  districtId: '38',
  programYear: '2025-2026',
  generatedAt: '2026-12-23T22:00:00Z',
  status,
  clubs,
})

const LAST_YEAR = { [CLUB]: { '2025-07': 1, '2025-12': 2, '2026-01': 4 } }

describe('ClubLastYearPage education awards (#3619)', () => {
  beforeEach(() => {
    files[REPORT] = reports('December 21, 2026', 4)
    files[ARCHIVE] = archive(LAST_YEAR)
  })

  it('compares awards with the old district’s file', async () => {
    renderAt()
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent('awards, not people')
    expect(row).toHaveTextContent(
      'Last year 3This year 41 ahead of last December'
    )
    const note = screen.getByText(/count awards, not people/)
    expect(note).toHaveTextContent('report of December 21, 2026')
    expect(note).toHaveTextContent(
      'Members with a Pathways level or DTM this year: 2.'
    )
  })

  const UNLISTED = archive({ '123': { '2025-07': 1 } })

  it('shows 0 for a club on the roster that the file doesn’t list', async () => {
    files[ARCHIVE] = UNLISTED
    renderAt()
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent(
      'Last year 0This year 44 ahead of last December'
    )
    await userEvent.click(row)
    const table = await screen.findByRole(
      'table',
      { name: 'Education awards by month' },
      WAIT
    )
    await vi.waitFor(() => {
      expect(within(table).getByRole('row', { name: /Dec/ })).toHaveTextContent(
        'Dec04'
      )
    })
    expect(within(table).getByRole('row', { name: /Jul/ })).toHaveTextContent(
      'Jul0No figure'
    )
  })

  it.each([
    ['the file is missing', undefined],
    ['the district has no data', archive({}, 'no-data')],
    ['the file has another status', archive({}, 'failed')],
  ])('shows no last-year figure when %s', async (_name, file) => {
    if (file) files[ARCHIVE] = file
    else delete files[ARCHIVE]
    renderAt()
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent('Last year —no figureThis year 4')
    expect(row).not.toHaveTextContent('ahead of')
  })

  it.each([
    ['doesn’t list the club', districtFile(null)],
    ['can’t be read', { status: 'failed' }],
  ])('claims no 0 when last year’s roster %s', async (_name, roster) => {
    files[ARCHIVE] = UNLISTED
    files['snapshots/2025-12-31/district_38.json'] = roster
    renderAt()
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent('This year 4')
    expect(row).not.toHaveTextContent('Last year')
  })

  it('shows 0 this year for a club the report doesn’t list', async () => {
    const other = reports('December 21, 2026', 4)
    other.sections.educationAchievements.records[0]!.club = '123'
    files[REPORT] = other
    renderAt()
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent(
      'Last year 3This year 03 to match last December'
    )
  })

  it.each([
    ['is missing', undefined],
    ['can’t be read', { sections: 'broken' }],
  ])('shows no figure this year when the report %s', async (_name, file) => {
    if (file) files[REPORT] = file
    else delete files[REPORT]
    renderAt()
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent('Last year 3This year —no figure')
  })

  it('counts a closed month from a report inside that month', async () => {
    files['config/district-snapshot-index.json'] = {
      districts: {
        '38': ['2025-11-30', '2025-12-31', '2026-06-30'],
        '221': ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-20'],
      },
    }
    files['snapshots/2026-11-30/district_221.json'] = districtFile(thisDecember)
    files['snapshots/2025-11-30/district_38.json'] = districtFile(lastDecember)
    files['snapshots/2026-11-30/district_221_reports.json'] = reports(
      'December 08, 2026',
      8
    )
    files['snapshots/2026-11-28/district_221_reports.json'] = reports(
      'November 29, 2026',
      2
    )
    files['snapshots/2026-11-29/district_221_reports.json'] = reports(
      'November 30, 2026',
      5
    )
    renderAt(`/district/221/club/${CLUB}/last-year?py=2026&date=2026-11-30`)
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent(
      'Last year 1This year 54 ahead of last November'
    )
    expect(screen.getByText(/count awards, not people/)).toHaveTextContent(
      'report of November 30, 2026'
    )
  })

  it('reads each closed month from inside it for the chart', async () => {
    files['config/district-snapshot-index.json'] = {
      districts: {
        '38': ['2025-11-30', '2025-12-31', '2026-06-30'],
        '221': ['2026-11-29', '2026-11-30', '2026-12-20'],
      },
    }
    files['snapshots/2026-11-30/district_221_reports.json'] = reports(
      'December 08, 2026',
      8
    )
    files['snapshots/2026-11-29/district_221_reports.json'] = reports(
      'November 30, 2026',
      5
    )
    renderAt()
    await userEvent.click(await measure(/^Education awards/))
    const table = await screen.findByRole(
      'table',
      { name: 'Education awards by month' },
      WAIT
    )
    await vi.waitFor(() => {
      expect(within(table).getByRole('row', { name: /Nov/ })).toHaveTextContent(
        'Nov15'
      )
    })
  })

  it('shows awards month by month', async () => {
    renderAt()
    await userEvent.click(await measure(/^Education awards/))
    const table = await screen.findByRole(
      'table',
      { name: 'Education awards by month' },
      WAIT
    )
    await vi.waitFor(() => {
      expect(within(table).getByRole('row', { name: /Dec/ })).toHaveTextContent(
        'Dec34'
      )
    })
    expect(within(table).getByRole('row', { name: /Jan/ })).toHaveTextContent(
      'Jan7No figure'
    )
  })

  it('counts the measures only once the education figures are in', async () => {
    const real = fetch
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    const slow = vi.fn(async (input: string | URL) => {
      if (String(input).endsWith(ARCHIVE)) await held
      return real(input)
    })
    vi.stubGlobal('fetch', slow)
    renderAt()
    await vi.waitFor(
      () => expect(slow).toHaveBeenCalledWith(expect.stringContaining(ARCHIVE)),
      WAIT
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(screen.queryByText(/^Ahead on/)).toBeNull()
    release()
    expect(
      await screen.findByText(
        'Ahead on 2 of 6 measures, level on 1',
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
  })

  it('claims every measure is ahead only when awards are too', async () => {
    files['snapshots/2026-12-20/district_221.json'] = districtFile({
      members: 20,
      newMembers: 6,
      oct: 18,
      april: 10,
      goals: 5,
    })
    renderAt()
    expect(
      await screen.findByText(
        /ahead of last December on every/,
        undefined,
        WAIT
      )
    ).toBeInTheDocument()
    expect(screen.getByText('Ahead on 6 of 6 measures')).toBeInTheDocument()
    cleanup()
    files[REPORT] = reports('December 21, 2026', 2)
    renderAt()
    expect(
      await screen.findByText('Ahead on 5 of 6 measures', undefined, WAIT)
    ).toBeInTheDocument()
    expect(screen.queryByText(/on every measure/)).toBeNull()
  })
})

/* The awards reads are extra: they never hold up or break the page (#3619). */
describe('ClubLastYearPage while awards are not in (#3619)', () => {
  const EVERY = /on every measure/
  const AHEAD = { members: 20, newMembers: 6, oct: 18, april: 10, goals: 5 }

  beforeEach(() => {
    files[REPORT] = reports('December 21, 2026', 4)
    files[ARCHIVE] = archive(LAST_YEAR)
    files['snapshots/2026-12-20/district_221.json'] = districtFile(AHEAD)
  })

  /** Every request for `path` gets `reply` instead of the file. */
  function answer(path: string, reply: () => Promise<Response>) {
    const real = fetch
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) =>
        String(input).endsWith(path) ? reply() : real(input)
      )
    )
    return () => vi.stubGlobal('fetch', real)
  }

  it.each([
    ['archive', ARCHIVE, 'Last year …loadingThis year 4'],
    ['daily report', REPORT, 'Last year 3This year …loading'],
  ])('shows the page while the %s loads', async (_name, path, cells) => {
    answer(path, () => new Promise<Response>(() => {}))
    renderAt()
    expect(await measure(/^Members/)).toHaveTextContent('Last year 14')
    expect(screen.getByText('Next step')).toBeInTheDocument()
    expect(screen.queryByText(EVERY)).toBeNull()
    const row = await measure(/^Education awards/)
    await vi.waitFor(() => expect(row).toHaveTextContent(cells))
    expect(row).toHaveTextContent('Loading awards')
  })

  const underHeading = (name = 'December 2026 vs December 2025') =>
    screen.getByRole('heading', { name }).nextElementSibling!

  /* One line is held for the count, so the rows below don't move. */
  const expectHeldLine = () => {
    expect(underHeading()).toHaveAttribute('aria-hidden', 'true')
    expect(underHeading().textContent).toBe('\u00a0')
  }

  it('holds no line while loading when nothing compares', async () => {
    files['snapshots/2025-12-31/district_38.json'] = districtFile(null)
    answer(REPORT, () => new Promise<Response>(() => {}))
    renderAt()
    const row = await measure(/^Education awards/)
    await vi.waitFor(() => expect(row).toHaveTextContent('Loading awards'))
    expect(underHeading('December 2026')).toHaveClass('club-last-year__sub')
  })

  it.each([
    ['archive', ARCHIVE],
    ['daily report', REPORT],
  ])('counts the measures once, after a late %s', async (_name, path) => {
    const real = fetch
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    answer(path, async () => {
      await held
      return real(path)
    })
    const seen = new Set<string | null>()
    const watch = new MutationObserver(() =>
      screen
        .queryAllByText(/^Ahead on/)
        .forEach(line => seen.add(line.textContent))
    )
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    })
    renderAt()
    const row = await measure(/^Education awards/)
    await vi.waitFor(() => expect(row).toHaveTextContent('Loading awards'))
    expect(screen.getByText('Next step')).toBeInTheDocument()
    expect(screen.queryByText(/^Ahead on/)).toBeNull()
    expectHeldLine()
    release()
    expect(
      await screen.findByText('Ahead on 6 of 6 measures', undefined, WAIT)
    ).toBe(underHeading())
    watch.disconnect()
    expect([...seen]).toEqual(['Ahead on 6 of 6 measures'])
  })

  it.each([
    [
      'the archive answers 500',
      ARCHIVE,
      'Last year —not loadedThis year 4',
      () => Promise.resolve(new Response('', { status: 500 })),
    ],
    [
      'the report request fails',
      REPORT,
      'Last year 3This year —not loaded',
      () => Promise.reject(new TypeError('Failed to fetch')),
    ],
  ] as const)('offers a retry when %s', async (_name, path, cells, reply) => {
    const restore = answer(path, reply)
    renderAt()
    const retry = await screen.findByRole(
      'button',
      { name: 'Retry loading data' },
      WAIT
    )
    const row = await measure(/^Education awards/)
    expect(row).toHaveTextContent(cells)
    // The sentence is ErrorDisplay's: sharedErrorPanelGuard.test.ts.
    expect(row).not.toHaveTextContent(/could not load|no figure/i)
    expect(screen.getByText(/education awards\./)).toBeInTheDocument()
    expect(await measure(/^Members/)).toHaveTextContent('Last year 14')
    expect(screen.queryByText('Could not load this comparison')).toBeNull()
    expect(screen.queryByText(EVERY)).toBeNull()
    expect(screen.getByText('Ahead on 5 of 5 measures')).toBeInTheDocument()
    restore()
    const real = fetch
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    answer(path, async () => {
      await held
      return real(path)
    })
    await userEvent.click(retry)
    await vi.waitFor(() => expect(row).toHaveTextContent('Loading awards'))
    expect(screen.queryByText(/^Ahead on/)).toBeNull()
    expectHeldLine()
    release()
    await vi.waitFor(() =>
      expect(row).toHaveTextContent('Last year 3This year 4')
    )
    expect(
      screen.queryByRole('button', { name: 'Retry loading data' })
    ).toBeNull()
    expect(
      await screen.findByText('Ahead on 6 of 6 measures', undefined, WAIT)
    ).toBeInTheDocument()
  })

  it.each([
    ['is loading', () => new Promise<Response>(() => {})],
    ['fails', () => Promise.resolve(new Response('', { status: 500 }))],
  ])(
    'ignores last year’s awards when nothing compares and the read %s',
    async (_name, reply) => {
      files['snapshots/2025-12-31/district_38.json'] = districtFile(null)
      answer(ARCHIVE, reply)
      renderAt()
      const row = await measure(/^Education awards/)
      await vi.waitFor(() => expect(row).toHaveTextContent('This year 4'))
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(row).not.toHaveTextContent('Loading awards')
      expect(
        screen.queryByRole('button', { name: 'Retry loading data' })
      ).toBeNull()
    }
  )

  it('keeps the other months on the chart when one awards read fails', async () => {
    files['config/district-snapshot-index.json'] = {
      districts: {
        '38': ['2025-12-31', '2026-06-30'],
        '221': ['2026-11-30', '2026-12-20'],
      },
    }
    answer('snapshots/2026-11-30/district_221_reports.json', () =>
      Promise.resolve(new Response('', { status: 500 }))
    )
    renderAt()
    await userEvent.click(await measure(/^Education awards/))
    const chart = screen.getByRole('region', {
      name: 'Education awards by month',
    })
    const retry = await within(chart).findByRole(
      'button',
      { name: 'Retry loading data' },
      WAIT
    )
    const table = within(chart).getByRole('table', {
      name: 'Education awards by month',
    })
    expect(within(table).getByRole('row', { name: /Dec/ })).toHaveTextContent(
      'Dec34'
    )
    expect(within(table).getByRole('row', { name: /Nov/ })).toHaveTextContent(
      'No figure'
    )
    expect(
      table.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('names the year-end report, not a date, for June', async () => {
    files['config/district-snapshot-index.json'] = {
      districts: {
        '38': ['2025-12-31', '2026-06-30'],
        '221': ['2026-07-31', '2026-12-20', '2027-06-30'],
      },
    }
    files['snapshots/2027-06-30/district_221.json'] = districtFile(AHEAD)
    const yearEnd = reports('', 9)
    yearEnd.sections.educationAchievements.sources[0]!.reportType =
      'education-archive'
    files['snapshots/2027-06-30/district_221_reports.json'] = yearEnd
    renderAt(`/district/221/club/${CLUB}/last-year?py=2026&date=2027-06-30`)
    const note = await screen.findByText(
      /count awards, not people/,
      undefined,
      WAIT
    )
    await vi.waitFor(() =>
      expect(note).toHaveTextContent('from Toastmasters’ year-end report.')
    )
    expect(note).not.toHaveTextContent('June 30')
  })
})
