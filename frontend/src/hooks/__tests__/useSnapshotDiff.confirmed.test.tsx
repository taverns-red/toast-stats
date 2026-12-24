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

/* #3645 — What Changed judges area and division recognition on the published
   confirmed counts, as AreaPage does. One division with one area: base 4,
   four paid clubs, both visit rounds met, so two Distinguished clubs earn it. */

const FROM = '2026-03-10'
const TO = '2026-03-20'

function snapshot(date: string, distinguished: number) {
  const clubs = [1, 2, 3, 4].map(n => ({
    'Club Number': String(n),
    'Club Status': 'Active',
    'Club Distinguished Status': n <= distinguished ? 'Distinguished' : '',
    Division: 'A',
    Area: '11',
    'Division Club Base': '4',
    'Area Club Base': '4',
    'Nov Visit award': '1',
    'May Visit award': '1',
  }))
  return {
    districtId: '61',
    data: {
      districtId: '61',
      snapshotDate: date,
      clubs: [],
      divisions: [],
      areas: [],
      totals: {},
      divisionPerformance: clubs,
      clubPerformance: clubs,
      districtPerformance: [],
    },
  }
}

function analytics(confirmed: number, provisional: number) {
  const distinguishedCounts = { confirmed, provisional }
  return {
    data: {
      allClubs: [],
      distinguishedCountsByDivision: [
        {
          divisionId: 'A',
          distinguishedCounts,
          areas: [{ areaId: '11', distinguishedCounts }],
        },
      ],
    },
  }
}

/** Raw Distinguished clubs per date, and the analytics file per date. */
function publish(
  raw: Record<string, number>,
  files: Record<string, unknown>
): void {
  mockedDated.mockImplementation(
    async date => snapshot(date, raw[date]!) as never
  )
  mockedFile.mockImplementation(async url => {
    const file = files[url.replace('analytics/', '')]
    if (!file) throw new Error('404')
    return file as never
  })
}

async function recognitionLabels(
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
  return result.current
    .data!.events.filter(
      e => e.category === 'area-status' || e.category === 'division-status'
    )
    .map(e => e.label)
}

describe('useSnapshotDiff — recognition on confirmed counts (#3645)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('says nothing when only provisional clubs take an area to Distinguished', async () => {
    publish(
      { [FROM]: 1, [TO]: 2 },
      { [FROM]: analytics(1, 0), [TO]: analytics(1, 1) }
    )
    expect(await recognitionLabels()).toEqual([])
  })

  it('still reports a transition the confirmed counts make', async () => {
    publish(
      { [FROM]: 2, [TO]: 2 },
      { [FROM]: analytics(1, 1), [TO]: analytics(2, 0) }
    )
    expect(await recognitionLabels()).toEqual([
      'Area 11 became Confirmed Distinguished',
      'Division A became Distinguished',
    ])
  })

  it('compares both dates on the snapshot counts when one has no published counts', async () => {
    publish(
      { [FROM]: 2, [TO]: 2 },
      { [FROM]: { data: { allClubs: [] } }, [TO]: analytics(1, 1) }
    )
    expect(await recognitionLabels()).toEqual([])
  })

  it('still returns the diff, on the snapshot counts, when an analytics file fails', async () => {
    publish({ [FROM]: 1, [TO]: 2 }, { [TO]: analytics(1, 1) })
    expect(await recognitionLabels()).toEqual([
      'Area 11 became Confirmed Distinguished',
      'Division A became Distinguished',
    ])
  })

  it('never borrows the month end analytics for a revision of it', async () => {
    mockedRevision.mockResolvedValue(snapshot(TO, 2) as never)
    publish({ [TO]: 2 }, { [TO]: analytics(1, 1) })
    expect(
      await recognitionLabels({ date: snap(TO), asOf: '2026-03-22' })
    ).toEqual([])
    expect(mockedFile).not.toHaveBeenCalled()
  })
})
