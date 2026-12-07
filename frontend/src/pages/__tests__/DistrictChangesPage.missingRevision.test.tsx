import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter, Routes, Route } from 'react-router-dom'
import DistrictChangesPage from '../DistrictChangesPage'
import { useDistrictCachedDates } from '../../hooks/useDistrictData'
import { useRevisionPoints } from '../../hooks/useRevisionPoints'
import { useDistricts } from '../../hooks/useDistricts'
import { useTransferCounterparts } from '../../hooks/useTransferCounterparts'
import { useDistrictRanking } from '../../hooks/useDistrictRanking'
import { useDistinguishedCountsAt } from '../../hooks/useDistinguishedCountsAt'
import {
  fetchCdnDistrictSnapshot,
  fetchCdnRevisionDistrictSnapshot,
} from '../../services/cdn'
import { CdnFetchError } from '../../services/cdnFetchError'
import { buildSnapshotPoints } from '../../utils/snapshotPoints'
import { snap } from '../../test-utils/snapshotDate'
import type {
  PerDistrictData,
  ReconciliationRevisionIndex,
} from '@taverns-red/shared-contracts'

/* #3496 — one revision listed in revisions/index.json whose file 404s must not
   take down What Changed. The default pair skips it for the nearest earlier
   point that loads, and says so. A hand-picked missing revision shows "not
   available" for that comparison only. Any other failure (5xx, network, bad
   JSON) still shows the error state.

   The diff hook is real here; only the CDN fetchers are mocked, so the test
   covers the hook's error and the page's handling of it together. */

vi.mock('../../hooks/useDistrictData')
vi.mock('../../hooks/useDistricts')
vi.mock('../../hooks/useRevisionPoints', () => ({ useRevisionPoints: vi.fn() }))
vi.mock('../../hooks/useDistrictRanking', () => ({
  useDistrictRanking: vi.fn(),
}))
vi.mock('../../hooks/useDistinguishedCountsAt', () => ({
  useDistinguishedCountsAt: vi.fn(),
}))
vi.mock('../../hooks/useTransferCounterparts', () => ({
  useTransferCounterparts: vi.fn(),
}))
vi.mock('../../services/cdn', async () => {
  const actual =
    await vi.importActual<typeof import('../../services/cdn')>(
      '../../services/cdn'
    )
  return {
    ...actual,
    fetchCdnDistrictSnapshot: vi.fn(),
    fetchCdnRevisionDistrictSnapshot: vi.fn(),
  }
})

const mockedDated = vi.mocked(fetchCdnDistrictSnapshot)
const mockedRevision = vi.mocked(fetchCdnRevisionDistrictSnapshot)

const DATES = ['2026-10-29', '2026-10-30', '2026-10-31'].map(snap)

// Three closing revisions; the newest is the plain month end, so the default
// pair is Oct 31 revised Nov 3 → Oct 31 (revised Nov 4).
const INDEX: ReconciliationRevisionIndex = {
  schemaVersion: 1,
  monthEnd: '2026-10-31',
  dataMonth: '2026-10',
  revisions: ['2026-11-02', '2026-11-03', '2026-11-04'].map(asOf => ({
    asOf,
    collectedAt: `${asOf}T10:00:00.000Z`,
    closing: true,
    successfulDistricts: ['61'],
  })),
  final: null,
}

const MISSING = '2026-11-03'

function snapshot(): PerDistrictData {
  return {
    districtId: '61',
    districtName: 'District 61',
    collectedAt: '2026-11-04T00:00:00Z',
    status: 'success',
    data: {
      districtId: '61',
      snapshotDate: '2026-10-31',
      clubs: [
        {
          clubId: '001',
          clubName: 'Club 001',
          divisionId: 'A',
          areaId: '01',
          membershipCount: 20,
          paymentsCount: 20,
          dcpGoals: 0,
          status: 'Active',
          divisionName: 'Division A',
          areaName: 'Area 01',
          octoberRenewals: 0,
          aprilRenewals: 0,
          newMembers: 0,
          membershipBase: 20,
          clubStatus: 'Active',
        },
      ],
      divisions: [],
      areas: [],
      totals: {
        totalClubs: 1,
        totalMembership: 20,
        totalPayments: 20,
        distinguishedClubs: 0,
        selectDistinguishedClubs: 0,
        presidentDistinguishedClubs: 0,
      },
      divisionPerformance: [],
      clubPerformance: [
        { 'Club Number': '001', 'Club Distinguished Status': '' },
      ],
      districtPerformance: [],
    },
  }
}

/** Revision files load, except `asOf === MISSING`, which fails with `err`. */
function revisionsFailWith(err: Error) {
  mockedRevision.mockImplementation(async (_date, asOf) => {
    if (asOf === MISSING) throw err
    return snapshot() as never
  })
}

const notFound = () =>
  new CdnFetchError(
    404,
    `https://cdn.example/snapshots/2026-10-31/revisions/${MISSING}/district_61.json`
  )

function renderPage(entry = '/district/61/changes') {
  // retryDelay 0: the hook's own retry count still applies, but a retried
  // failure settles at once instead of after the default back-off.
  const qc = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0 } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="/district/:districtId/changes"
            element={<DistrictChangesPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(useTransferCounterparts).mockReturnValue({
    counterparts: new Map(),
    deferred: new Set(),
    loadMore: vi.fn(),
  })
  vi.mocked(useDistrictRanking).mockReturnValue({
    ranking: null,
    isLoading: false,
  })
  vi.mocked(useDistinguishedCountsAt).mockReturnValue({
    counts: null,
    isLoading: false,
  })
  vi.mocked(useDistricts).mockReturnValue({
    data: { districts: [{ id: '61', name: '61' }] },
  } as unknown as ReturnType<typeof useDistricts>)
  vi.mocked(useDistrictCachedDates).mockReturnValue({
    data: { dates: DATES },
    isLoading: false,
  } as unknown as ReturnType<typeof useDistrictCachedDates>)
  vi.mocked(useRevisionPoints).mockReturnValue({
    ...buildSnapshotPoints(DATES, INDEX, '61'),
    isLoading: false,
  })
  mockedDated.mockResolvedValue(snapshot() as never)
})

describe('DistrictChangesPage — a listed revision file is missing (#3496)', () => {
  it('the default pair skips the missing revision for the nearest earlier one, with a note', async () => {
    revisionsFailWith(notFound())
    renderPage()
    const headline = await screen.findByTestId('changes-headline')
    expect(headline).toHaveTextContent('Oct 31, 2026 · revised Nov 2')
    expect(mockedRevision).toHaveBeenCalledWith(
      '2026-10-31',
      '2026-11-02',
      '61'
    )
    expect(screen.getByTestId('changes-skipped-revision')).toHaveTextContent(
      'Oct 31, 2026 · revised Nov 3'
    )
    expect(screen.queryByTestId('changes-error')).toBeNull()
  })

  it('a hand-picked missing revision says it is not available, and the picker still works', async () => {
    revisionsFailWith(notFound())
    renderPage(`/district/61/changes?from=2026-10-31@${MISSING}`)
    const message = await screen.findByTestId('changes-unavailable')
    expect(message).toHaveTextContent('Oct 31, 2026 · revised Nov 3')
    expect(screen.queryByTestId('changes-error')).toBeNull()
    expect(screen.getByTestId('changes-from-chip-select')).toHaveValue(
      `2026-10-31@${MISSING}`
    )
  })

  it('a server error on a revision still shows the error state', async () => {
    revisionsFailWith(
      new CdnFetchError(503, 'https://cdn.example/revisions/x.json')
    )
    renderPage()
    expect(await screen.findByTestId('changes-error')).toBeInTheDocument()
    expect(screen.queryByTestId('changes-skipped-revision')).toBeNull()
    expect(screen.queryByTestId('changes-unavailable')).toBeNull()
  })

  it('a network failure still shows the error state', async () => {
    revisionsFailWith(new TypeError('Failed to fetch'))
    renderPage()
    expect(await screen.findByTestId('changes-error')).toBeInTheDocument()
    expect(screen.queryByTestId('changes-skipped-revision')).toBeNull()
  })

  it('a bad JSON body still shows the error state', async () => {
    revisionsFailWith(new SyntaxError('Unexpected token < in JSON'))
    renderPage()
    expect(await screen.findByTestId('changes-error')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByTestId('changes-unavailable')).toBeNull()
    )
  })
})
