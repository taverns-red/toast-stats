/**
 * #3445 — a Club Growth checkpoint is judged on the first file collected
 * after TI finished closing the checkpoint's month, not on the close itself.
 *
 * TI's September 30, 2026 recipients (31 districts) include charters it posted
 * when the dashboard rolled over to October. Our `snapshots/2026-09-30` file is
 * the last day of TI's September close (sourceCsvDate 2026-10-07), so it is
 * short: 109 and 201 have 2 charters (TI: 3) and 129 has 4 (TI: 5). The very
 * next file, `snapshots/2026-10-08` (sourceCsvDate 2026-10-08), reproduces
 * TI's list and tiers.
 *
 * The #1475 protection still holds: a later file is never read for a
 * checkpoint beyond the post-close window. By `snapshots/2026-10-31` October's
 * own charters have landed (213 reaches 3, 21 reaches 5, 130 reaches 11), and
 * judging September on that file would award milestones TI never gave.
 *
 * The rows below are the real `newCharteredClubs` values from the public CDN
 * files, trimmed to the districts that tell the story.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import React from 'react'
import { renderHook, waitFor, cleanup } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useClubGrowthRecipients } from '../useClubGrowthRecipients'
import {
  resolveCheckpointPlan,
  useClubGrowthMilestones,
} from '../useClubGrowthMilestones'
import {
  fetchCdnDates,
  fetchCdnRankings,
  fetchCdnRankingsForDate,
  fetchCdnRankingsForDateExact,
  fetchCdnSnapshotIndex,
  type CdnRankingsData,
} from '../../services/cdn'
import { getProgramYear } from '../../utils/programYear'
import { snap } from '../../test-utils/snapshotDate'
import { snapshotDatesFrom } from '../../types/snapshotDate'

vi.mock('../../services/cdn', () => ({
  fetchCdnDates: vi.fn(),
  fetchCdnSnapshotIndex: vi.fn(),
  fetchCdnRankingsForDateExact: vi.fn(),
  fetchCdnRankingsForDate: vi.fn(),
  fetchCdnRankings: vi.fn(),
}))

const mockedDates = vi.mocked(fetchCdnDates)
const mockedIndex = vi.mocked(fetchCdnSnapshotIndex)
const mockedExact = vi.mocked(fetchCdnRankingsForDateExact)
const mockedFalling = vi.mocked(fetchCdnRankingsForDate)
const mockedLatest = vi.mocked(fetchCdnRankings)

const PY_2026 = getProgramYear(2026)

type Row = CdnRankingsData['rankings'][number]

function row(districtId: string, newCharteredClubs: number): Row {
  return {
    districtId,
    districtName: `District ${districtId}`,
    region: '07',
    paidClubs: 100,
    paidClubBase: 98,
    clubGrowthPercent: 2,
    totalPayments: 3000,
    paymentBase: 2900,
    paymentGrowthPercent: 3,
    activeClubs: 100,
    distinguishedClubs: 30,
    selectDistinguished: 8,
    presidentsDistinguished: 4,
    distinguishedPercent: 30,
    clubsRank: 10,
    paymentsRank: 12,
    distinguishedRank: 14,
    aggregateScore: 400,
    overallRank: 11,
    newCharteredClubs,
  }
}

function file(
  date: string,
  asOfDate: string,
  counts: Record<string, number>
): CdnRankingsData {
  return {
    rankings: Object.entries(counts).map(([id, n]) => row(id, n)),
    snapshotDate: snap(date),
    asOfDate,
    generatedAt: `${asOfDate}T12:00:00Z`,
  }
}

/** The last day of TI's September close. */
const SEP_30 = file('2026-09-30', '2026-10-07', {
  '109': 2,
  '201': 2,
  '129': 4,
  '130': 6,
  '41': 3,
  '67': 3,
  '214': 3,
  '213': 2,
  '21': 4,
  '47': 2,
})

/** The first day after the close: TI has posted September's late charters. */
const OCT_08 = file('2026-10-08', '2026-10-08', {
  '109': 3,
  '201': 3,
  '129': 5,
  '130': 7,
  '41': 4,
  '67': 3,
  '214': 4,
  '213': 2,
  '21': 4,
  '47': 2,
})

/** October's month end: October's own charters have landed. */
const OCT_31 = file('2026-10-31', '2026-11-04', {
  '109': 3,
  '201': 4,
  '129': 5,
  '130': 11,
  '41': 4,
  '67': 4,
  '214': 4,
  '213': 3,
  '21': 5,
  '47': 3,
})

const FILES: Record<string, CdnRankingsData> = {
  '2026-09-30': SEP_30,
  '2026-10-08': OCT_08,
  '2026-10-31': OCT_31,
}

const ARCHIVE = ['2026-09-29', '2026-09-30', '2026-10-08', '2026-10-31']

let client: QueryClient
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
)

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  mockedDates.mockResolvedValue({ dates: ARCHIVE } as never)
  mockedIndex.mockResolvedValue({ '129': ARCHIVE, '109': ARCHIVE })
  mockedExact.mockImplementation(async date => FILES[date] ?? null)
  mockedFalling.mockResolvedValue(OCT_31)
  mockedLatest.mockResolvedValue(OCT_31)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('resolveCheckpointPlan — the post-close file (#3445)', () => {
  it('reads the first file after the checkpoint when it falls in the post-close window', () => {
    const plan = resolveCheckpointPlan(
      '2026-09-30',
      snapshotDatesFrom({ dates: ARCHIVE })
    )
    expect(plan).toEqual({ settled: true, snapshotDate: '2026-10-08' })
  })

  it("falls back to the checkpoint's own file when the only later file is the next month end", () => {
    // A completed program year is pruned to month ends, so 2026-10-08 can
    // disappear. October's month end must never stand in for September.
    const plan = resolveCheckpointPlan(
      '2026-09-30',
      snapshotDatesFrom({ dates: ['2026-09-30', '2026-10-31'] })
    )
    expect(plan).toEqual({ settled: true, snapshotDate: '2026-09-30' })
  })
})

describe('September 30, 2026 recipients match TI (#3445)', () => {
  it('lists 109, 201 and 129 at the tiers TI gave, and nothing October added', async () => {
    const { result } = renderHook(
      () => useClubGrowthRecipients(PY_2026, '2026-11-30'),
      { wrapper }
    )
    await waitFor(() => {
      if (!result.current.applicable) throw new Error('not applicable')
      expect(result.current.isLoading).toBe(false)
    })
    if (!result.current.applicable) throw new Error('not applicable')
    const sep = result.current.checkpoints.find(c => c.id === 'september')
    if (sep?.status !== 'resolved') throw new Error(`status ${sep?.status}`)

    expect(
      sep.recipients.map(r => [r.districtId, r.count, r.milestone])
    ).toEqual([
      ['130', 7, 5],
      ['129', 5, 5],
      ['21', 4, 3],
      ['41', 4, 3],
      ['214', 4, 3],
      ['67', 3, 3],
      ['109', 3, 3],
      ['201', 3, 3],
    ])
    expect(sep.resolvedFromDate).toBe('2026-10-08')
    expect(sep.asOfDate).toBe('2026-10-08')
    expect(mockedExact).not.toHaveBeenCalledWith('2026-10-31')
    expect(mockedFalling).not.toHaveBeenCalled()
    expect(mockedLatest).not.toHaveBeenCalled()
  })

  it("gives district 129's card the 5 charters TI counted", async () => {
    const { result } = renderHook(
      () => useClubGrowthMilestones('129', PY_2026),
      { wrapper }
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const sep = result.current.checkpoints.find(c => c.id === 'september')
    expect(sep?.status).toBe('resolved')
    expect(sep?.newCharteredClubs).toBe(5)
    expect(sep?.resolvedFromDate).toBe('2026-10-08')
  })
})
