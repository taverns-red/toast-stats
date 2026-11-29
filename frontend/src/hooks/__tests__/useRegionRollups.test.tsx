/**
 * #3308: a page that holds its rows until the rollups answer must not drop
 * back to its loading shell when its date resolves from "latest" to a real
 * snapshot date. With `keepPrevious`, the last answer stays only while the
 * same date loads, or while "latest" is asked for. A different date starts
 * from empty, so the page never shows another date's counts (R3).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useRegionRollups } from '../useRegionRollups'
import { fetchCdnRegionRollups } from '../../services/cdn'
import { toSnapshotDate, type SnapshotDate } from '../../types/snapshotDate'

vi.mock('../../services/cdn', () => ({
  fetchCdnRegionRollups: vi.fn(),
  fetchLatestSnapshotDate: vi.fn().mockResolvedValue('2025-11-22'),
}))

type Rollups = Awaited<ReturnType<typeof fetchCdnRegionRollups>>
const first = { regions: null, districts: {} } as unknown as Rollups
const noDate: { date: SnapshotDate | undefined } = { date: undefined }

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider
    client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
  >
    {children}
  </QueryClientProvider>
)

describe('useRegionRollups', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('keepPrevious holds "latest" while the same date resolves', async () => {
    vi.mocked(fetchCdnRegionRollups)
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(new Promise<Rollups>(() => {}))
    const { result, rerender } = renderHook(
      ({ date }: { date: SnapshotDate | undefined }) =>
        useRegionRollups(date, { keepPrevious: true }),
      { wrapper, initialProps: noDate }
    )
    await waitFor(() => expect(result.current.rollups).toBe(first))

    rerender({ date: toSnapshotDate('2025-11-22') })
    await waitFor(() => expect(fetchCdnRegionRollups).toHaveBeenCalledTimes(2))
    expect(result.current.isLoading).toBe(false)
    expect(result.current.rollups).toBe(first)
  })

  it('keepPrevious never shows another date’s answer (R3)', async () => {
    vi.mocked(fetchCdnRegionRollups)
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(new Promise<Rollups>(() => {}))
    const nov: { date: SnapshotDate | undefined } = {
      date: toSnapshotDate('2025-11-22'),
    }
    const { result, rerender } = renderHook(
      ({ date }: { date: SnapshotDate | undefined }) =>
        useRegionRollups(date, { keepPrevious: true }),
      { wrapper, initialProps: nov }
    )
    await waitFor(() => expect(result.current.rollups).toBe(first))

    rerender({ date: toSnapshotDate('2025-12-15') })
    await waitFor(() => expect(fetchCdnRegionRollups).toHaveBeenCalledTimes(2))
    expect(result.current.isLoading).toBe(true)
    expect(result.current.rollups).toBeNull()
    expect(result.current.snapshotDate).toBeNull()
  })

  it('without keepPrevious a new date loads from empty', async () => {
    vi.mocked(fetchCdnRegionRollups)
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(new Promise<Rollups>(() => {}))
    const { result, rerender } = renderHook(
      ({ date }: { date: SnapshotDate | undefined }) => useRegionRollups(date),
      { wrapper, initialProps: noDate }
    )
    await waitFor(() => expect(result.current.rollups).toBe(first))

    rerender({ date: toSnapshotDate('2025-11-22') })
    await waitFor(() => expect(result.current.isLoading).toBe(true))
    expect(result.current.rollups).toBeNull()
  })
})
