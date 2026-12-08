/**
 * Pruning a program year must keep the first file after each Club Growth
 * checkpoint (#3452).
 *
 * Since #3445 the September 30 and March 31 checkpoints are judged on the
 * first snapshot after TI's close (`resolvePostCloseDate` in
 * frontend/src/hooks/useClubGrowthMilestones.ts). For September 30, 2026
 * that is 2026-10-08, and only that file gives TI's 31 districts: the
 * checkpoint's own file (2026-09-30) is missing 109 and 201. If prune drops
 * the post-close raw, the file can't be rebuilt and the list falls to 29.
 *
 * Mirrors scripts/prune-daily-snapshots.ts: keepers from the raw-csv
 * metadata, then classify the raw-csv dates of one program year.
 */

import { describe, it, expect } from 'vitest'
import {
  buildMonthEndSummary,
  collectMonthEndKeeperDates,
  monthEndDate,
  type RawCSVEntry,
} from '../monthEndDates'
import { classifySnapshotDates } from '../pruneClassifier'

const PY = '2026-2027'
// After June 30, 2027, so the program year is complete and prunable.
const TODAY = new Date(Date.UTC(2027, 7, 15))

/** Every day from `from` to `to`, inclusive, as YYYY-MM-DD. */
function days(from: string, to: string): string[] {
  const out: string[] = []
  const d = new Date(`${from}T00:00:00Z`)
  const end = new Date(`${to}T00:00:00Z`)
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10))
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

const daily = (date: string): RawCSVEntry => ({
  collectionDate: date,
  isClosingPeriod: false,
  dataMonth: undefined,
})
const closing = (date: string, dataMonth: string): RawCSVEntry => ({
  collectionDate: date,
  isClosingPeriod: true,
  dataMonth,
})

// The 2026-2027 checkpoint months and the months after them. TI closed
// September 2026 on 2026-10-07 and March 2027 on 2027-04-07.
const ENTRIES: RawCSVEntry[] = [
  ...days('2026-09-01', '2026-09-30').map(daily),
  ...days('2026-10-01', '2026-10-07').map(d => closing(d, '2026-09')),
  ...days('2026-10-08', '2026-10-31').map(daily),
  ...days('2026-11-01', '2026-11-04').map(d => closing(d, '2026-10')),
  ...days('2027-03-01', '2027-03-31').map(daily),
  ...days('2027-04-01', '2027-04-07').map(d => closing(d, '2027-03')),
  ...days('2027-04-08', '2027-04-30').map(daily),
  ...days('2027-05-01', '2027-05-05').map(d => closing(d, '2027-04')),
]

// September 30, 2026 recipients by file (PR #3451 evidence, TI's list).
const SEPTEMBER_2026_FROM_POST_CLOSE = [
  '114',
  '94',
  '226',
  '83',
  '230',
  '224',
  '227',
  '130',
  '74',
  '127',
  '129',
  '225',
  '88',
  '102',
  '128',
  '21',
  '41',
  '59',
  '214',
  '215',
  '229',
  '06',
  '34',
  '67',
  '75',
  '77',
  '79',
  '82',
  '109',
  '201',
  '217',
]
const RECIPIENTS_BY_FILE: Record<string, string[]> = {
  '2026-10-08': SEPTEMBER_2026_FROM_POST_CLOSE,
  '2026-09-30': SEPTEMBER_2026_FROM_POST_CLOSE.filter(
    id => id !== '109' && id !== '201'
  ),
}

/** Prune the program year; return the snapshot dates its raws can build. */
function pruneAndListBuildableSnapshots(): string[] {
  const summaries = buildMonthEndSummary(ENTRIES, TODAY)
  const keepers = collectMonthEndKeeperDates(summaries, { programYear: PY })
  const { toKeep, guardViolations } = classifySnapshotDates(
    ENTRIES.map(e => e.collectionDate),
    keepers,
    TODAY,
    PY
  )
  expect(guardViolations).toEqual([])
  const kept = new Set(toKeep)
  // A closing raw builds its month-end; any other raw builds its own date.
  return ENTRIES.filter(e => kept.has(e.collectionDate)).map(e =>
    e.isClosingPeriod && e.dataMonth
      ? monthEndDate(e.dataMonth)
      : e.collectionDate
  )
}

/**
 * The file the September checkpoint is read from: the first one after the
 * checkpoint, no later than 2 days after the 2026-10-07 close, else the
 * checkpoint's own file (resolvePostCloseDate, #3445).
 */
function septemberFile(snapshots: string[]): string {
  const postClose = snapshots
    .filter(d => d > '2026-09-30' && d <= '2026-10-09')
    .sort()[0]
  return postClose ?? '2026-09-30'
}

describe('pruning keeps the first file after each Club Growth checkpoint (#3452)', () => {
  it('keeps the September 2026 list at the 31 districts TI named', () => {
    const file = septemberFile(pruneAndListBuildableSnapshots())

    expect(RECIPIENTS_BY_FILE[file]).toHaveLength(31)
  })

  it('keeps the first raw after both the September and March closes', () => {
    const snapshots = pruneAndListBuildableSnapshots()

    expect(snapshots).toContain('2026-10-08')
    expect(snapshots).toContain('2027-04-08')
  })

  it('still deletes the other dailies after the close', () => {
    const snapshots = pruneAndListBuildableSnapshots()

    expect(snapshots).not.toContain('2026-10-09')
    expect(snapshots).not.toContain('2027-04-09')
  })
})
