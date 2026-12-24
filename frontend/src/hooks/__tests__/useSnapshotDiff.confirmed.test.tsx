import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useSnapshotDiff } from '../useSnapshotDiff'
import {
  fetchCdnDistrictSnapshot,
  fetchCdnRevisionDistrictSnapshot,
  fetchFromCdn,
} from '../../services/cdn'
import type { SnapshotPoint } from '../../utils/snapshotPoints'
import { snap } from '../../test-utils/snapshotDate'

vi.mock('../../services/cdn', () => ({
  fetchCdnDistrictSnapshot: vi.fn(),
  fetchCdnRevisionDistrictSnapshot: vi.fn(),
  fetchFromCdn: vi.fn(),
  cdnAnalyticsUrl: (date: string) => `analytics/${date}`,
}))
const mockedDated = vi.mocked(fetchCdnDistrictSnapshot)
const mockedRevision = vi.mocked(fetchCdnRevisionDistrictSnapshot)
const mockedFile = vi.mocked(fetchFromCdn)

/* #3645 — What Changed judges area and division recognition on confirmed
   counts, computed from the two snapshots it compares. One division with one
   area: base 4, four paid clubs, both visit rounds met, so two Distinguished
   clubs earn it. */

const FROM = '2026-03-10'
const TO = '2026-03-20'

/** How many of the four clubs qualify, and how many April renewals confirm. */
interface Mix {
  provisional?: number
  confirmed?: number
  /** False: the club rows carry no April renewal figure. */
  renewals?: boolean
}

function snapshot(
  date: string,
  { provisional = 0, confirmed = 0, renewals = true }: Mix
) {
  const numbers = [1, 2, 3, 4]
  const qualifies = (n: number) => n <= confirmed + provisional
  const rows = numbers.map(n => ({
    'Club Number': String(n),
    'Club Status': 'Active',
    'Club Distinguished Status': '',
    'Goals Met': qualifies(n) ? '5' : '0',
    'Active Members': '20',
    'Mem. Base': '18',
    Division: 'A',
    Area: '11',
    'Division Club Base': '4',
    'Area Club Base': '4',
    'Nov Visit award': '1',
    'May Visit award': '1',
  }))
  const clubs = numbers.map(n => ({
    clubId: String(n),
    clubName: `Club ${n}`,
    divisionId: 'A',
    areaId: '11',
    dcpGoals: qualifies(n) ? 5 : 0,
    membershipCount: 20,
    membershipBase: 18,
    paymentsCount: 20,
    cspSubmitted: true,
    clubStatus: 'Active',
    ...(renewals && { aprilRenewals: n <= confirmed ? 20 : 0 }),
  }))
  return {
    districtId: '61',
    data: {
      districtId: '61',
      snapshotDate: date,
      clubs,
      divisions: [],
      areas: [],
      totals: {},
      divisionPerformance: rows,
      clubPerformance: rows,
      districtPerformance: [],
    },
  }
}

function publish(mixes: Record<string, Mix>): void {
  mockedDated.mockImplementation(
    async date => snapshot(date, mixes[date]!) as never
  )
}

async function diff(
  from: SnapshotPoint | ReturnType<typeof snap> = snap(FROM),
  to = snap(TO)
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(() => useSnapshotDiff('61', from, to), {
    wrapper,
  })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  const data = result.current.data!
  return {
    labels: data.events
      .filter(
        e => e.category === 'area-status' || e.category === 'division-status'
      )
      .map(e => e.label),
    unavailable: data.recognitionUnavailable === true,
  }
}

const BECAME = [
  'Area 11 became Confirmed Distinguished',
  'Division A became Distinguished',
]

describe('useSnapshotDiff — recognition on confirmed counts (#3645)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockedFile.mockRejectedValue(new Error('not published'))
  })

  it('says nothing from the program year start when the gain is provisional', async () => {
    publish({ '2026-07-26': {}, '2026-12-22': { provisional: 2 } })
    expect(await diff(snap('2026-07-26'), snap('2026-12-22'))).toEqual({
      labels: [],
      unavailable: false,
    })
  })

  it('reports a transition the confirmed counts make', async () => {
    publish({ [FROM]: { provisional: 2 }, [TO]: { confirmed: 2 } })
    expect((await diff()).labels).toEqual(BECAME)
  })

  it('computes a month-end revision from its own snapshot', async () => {
    mockedRevision.mockResolvedValue(snapshot(TO, { provisional: 2 }) as never)
    publish({ [TO]: { confirmed: 2 } })
    expect((await diff({ date: snap(TO), asOf: '2026-03-22' })).labels).toEqual(
      BECAME
    )
  })

  it.each([
    ['earlier', FROM],
    ['later', TO],
  ])(
    'lists no recognition change when the %s date cannot be computed',
    async (_side, date) => {
      publish({
        [FROM]: {},
        [TO]: { confirmed: 2 },
        ...{ [date]: { confirmed: date === TO ? 2 : 0, renewals: false } },
      })
      expect(await diff()).toEqual({ labels: [], unavailable: true })
    }
  )

  it('reads no analytics file', async () => {
    publish({ [FROM]: {}, [TO]: { confirmed: 2 } })
    await diff()
    expect(mockedFile).not.toHaveBeenCalled()
  })
})
