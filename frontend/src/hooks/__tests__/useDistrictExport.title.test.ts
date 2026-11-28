/**
 * The analytics CSV's first line names the district once, in the site's
 * spelling (#3136). The collector stores `districtName` as "District 09",
 * so printing the id and the stored name side by side doubled it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { useDistrictExport } from '../useDistrictExport'
import { downloadCSV } from '../../utils/csvExport'
import { fetchCdnDistrictSnapshot } from '../../services/cdn'
import { toSnapshotDate } from '../../types/snapshotDate'

vi.mock('../../services/cdn', () => ({
  fetchLatestSnapshotDate: vi.fn(async () => '2026-06-30'),
  fetchCdnDistrictSnapshot: vi.fn(),
}))

vi.mock('../../utils/csvExport', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/csvExport')>()),
  downloadCSV: vi.fn(),
}))

const snapshot = (districtName: string) => ({
  districtId: '09',
  districtName,
  membershipPayments: {},
  clubPerformance: [],
  metadata: { sourceCsvDate: '2026-06-30' },
})

async function firstLine(districtName: string): Promise<string> {
  vi.mocked(fetchCdnDistrictSnapshot).mockResolvedValue(snapshot(districtName))
  const { result } = renderHook(() => useDistrictExport('09'))
  await act(() => result.current.exportToCSV(toSnapshotDate('2026-06-30')))
  const download = vi.mocked(downloadCSV)
  expect(download).toHaveBeenCalledTimes(1)
  return download.mock.calls[0]![0].split('\n')[0]!
}

describe('useDistrictExport title line', () => {
  beforeEach(() => {
    vi.mocked(downloadCSV).mockClear()
  })

  it('names a padded district once, as "District 9"', async () => {
    expect(await firstLine('District 09')).toBe('District 9 - Analytics')
  })

  it('names the district from its id when the snapshot has no name', async () => {
    expect(await firstLine('')).toBe('District 9 - Analytics')
  })
})
