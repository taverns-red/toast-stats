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
  resolvePostCloseDate,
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

/** Two days after the close (2026-10-07): the last day the window takes. */
const OCT_09 = file('2026-10-09', '2026-10-09', {
  '109': 3,
  '201': 3,
  '129': 5,
  '130': 8,
  '41': 4,
  '67': 4,
  '214': 4,
  '213': 2,
  '21': 4,
  '47': 2,
})

/** Three days after the close: outside the window. */
const OCT_10 = file('2026-10-10', '2026-10-10', {
  '109': 3,
  '201': 3,
  '129': 5,
  '130': 8,
  '41': 4,
  '67': 4,
  '214': 4,
  '213': 2,
  '21': 4,
  '47': 2,
})

/** Six days after the close: 47 has an October charter TI didn't credit. */
const OCT_13 = file('2026-10-13', '2026-10-13', {
  '109': 3,
  '201': 4,
  '129': 5,
  '130': 8,
  '41': 4,
  '67': 4,
  '214': 4,
  '213': 2,
  '21': 4,
  '47': 3,
})

/** March 2027 (synthetic): the close ran to 2027-04-07. */
const MAR_31 = file('2027-03-31', '2027-04-07', { '61': 4, '42': 9 })
const APR_08 = file('2027-04-08', '2027-04-08', { '61': 5, '42': 10 })

const FILES: Record<string, CdnRankingsData> = {
  '2026-09-30': SEP_30,
  '2026-10-08': OCT_08,
  '2026-10-09': OCT_09,
  '2026-10-10': OCT_10,
  '2026-10-13': OCT_13,
  '2026-10-31': OCT_31,
  '2027-03-31': MAR_31,
  '2027-04-08': APR_08,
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
  it('names the first file after the close as the post-close file', () => {
    // The plan finds the checkpoint's own file; its as-of (2026-10-07) is
    // the day TI's September close ended.
    const dates = snapshotDatesFrom({ dates: ARCHIVE })
    expect(resolveCheckpointPlan('2026-09-30', dates)).toEqual({
      settled: true,
      snapshotDate: '2026-09-30',
    })
    expect(resolvePostCloseDate('2026-09-30', '2026-10-07', dates)).toBe(
      '2026-10-08'
    )
  })

  it("falls back to the checkpoint's own file when the only later file is the next month end", () => {
    // A completed program year is pruned to month ends, so 2026-10-08 can
    // disappear. October's month end must never stand in for September.
    const dates = snapshotDatesFrom({ dates: ['2026-09-30', '2026-10-31'] })
    expect(resolveCheckpointPlan('2026-09-30', dates)).toEqual({
      settled: true,
      snapshotDate: '2026-09-30',
    })
    expect(resolvePostCloseDate('2026-09-30', '2026-10-07', dates)).toBeNull()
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

/** Resolve one checkpoint of the recipients hook against a dates list. */
async function readCheckpoint(
  dates: string[],
  id: 'september' | 'march',
  pinnedAsOf = '2027-05-31'
) {
  mockedDates.mockResolvedValue({ dates } as never)
  const { result } = renderHook(
    () => useClubGrowthRecipients(PY_2026, pinnedAsOf),
    { wrapper }
  )
  await waitFor(() => {
    if (!result.current.applicable) throw new Error('not applicable')
    expect(result.current.isLoading).toBe(false)
  })
  if (!result.current.applicable) throw new Error('not applicable')
  const checkpoint = result.current.checkpoints.find(c => c.id === id)
  if (checkpoint?.status !== 'resolved') {
    throw new Error(`status ${checkpoint?.status}`)
  }
  return checkpoint
}

describe('the post-close window is anchored to the close (#3445)', () => {
  it('does not read 2026-10-13 when the runs from 10-08 to 10-12 are missing', async () => {
    // TI closed September on 2026-10-07. By 10-13, district 47 has an October
    // charter TI did not credit to September.
    const sep = await readCheckpoint(
      ['2026-09-30', '2026-10-13', '2026-10-31'],
      'september'
    )
    expect(sep.resolvedFromDate).toBe('2026-09-30')
    expect(sep.recipients.map(r => r.districtId)).not.toContain('47')
    expect(mockedExact).not.toHaveBeenCalledWith('2026-10-13')
  })

  it('takes a file dated two days after the close', async () => {
    const sep = await readCheckpoint(
      ['2026-09-30', '2026-10-09', '2026-10-31'],
      'september'
    )
    expect(sep.resolvedFromDate).toBe('2026-10-09')
  })

  it('does not take a file dated three days after the close', async () => {
    const sep = await readCheckpoint(
      ['2026-09-30', '2026-10-10', '2026-10-31'],
      'september'
    )
    expect(sep.resolvedFromDate).toBe('2026-09-30')
    expect(mockedExact).not.toHaveBeenCalledWith('2026-10-10')
  })

  it('answers from the checkpoint’s own file when the post-close file is gone', async () => {
    mockedExact.mockImplementation(async date =>
      date === '2026-10-08' ? null : (FILES[date] ?? null)
    )
    const sep = await readCheckpoint(ARCHIVE, 'september')
    expect(sep.resolvedFromDate).toBe('2026-09-30')
    expect(sep.asOfDate).toBe('2026-10-07')
    expect(sep.recipients.map(r => r.districtId)).not.toContain('109')
  })

  it('answers from the checkpoint’s own file when the post-close file has no charter counts', async () => {
    const { newCharteredClubs: _omit, ...bare } = row('109', 0)
    void _omit
    mockedExact.mockImplementation(async date =>
      date === '2026-10-08'
        ? { ...OCT_08, rankings: [bare] }
        : (FILES[date] ?? null)
    )
    const sep = await readCheckpoint(ARCHIVE, 'september')
    expect(sep.resolvedFromDate).toBe('2026-09-30')
    expect(sep.recipients.map(r => r.districtId)).toContain('129')
  })

  it('answers from the checkpoint’s own file when the post-close counts were never collected', async () => {
    // A census-sized file with every count at zero: rebuilt without raw CSVs.
    const zeroed = {
      ...OCT_08,
      rankings: Array.from({ length: 60 }, (_, i) => row(String(i + 1), 0)),
    }
    mockedExact.mockImplementation(async date =>
      date === '2026-10-08' ? zeroed : (FILES[date] ?? null)
    )
    const sep = await readCheckpoint(ARCHIVE, 'september')
    expect(sep.resolvedFromDate).toBe('2026-09-30')
    expect(sep.recipients.map(r => r.districtId)).toContain('129')
  })

  it("gives the district card the checkpoint's own count when the post-close file is gone", async () => {
    mockedExact.mockImplementation(async date =>
      date === '2026-10-08' ? null : (FILES[date] ?? null)
    )
    const { result } = renderHook(
      () => useClubGrowthMilestones('129', PY_2026),
      { wrapper }
    )
    await waitFor(() => expect(result.current.isLoading).toBe(false))
    const sep = result.current.checkpoints.find(c => c.id === 'september')
    expect(sep?.status).toBe('resolved')
    expect(sep?.newCharteredClubs).toBe(4)
    expect(sep?.resolvedFromDate).toBe('2026-09-30')
  })

  it('reads March 31 from the first file after the March close', async () => {
    const mar = await readCheckpoint(
      ['2026-09-30', '2026-10-08', '2027-03-31', '2027-04-08', '2027-04-30'],
      'march'
    )
    expect(mar.resolvedFromDate).toBe('2027-04-08')
    expect(
      mar.recipients.map(r => [r.districtId, r.count, r.milestone])
    ).toEqual([
      ['42', 10, 10],
      ['61', 5, 5],
    ])
  })
})
