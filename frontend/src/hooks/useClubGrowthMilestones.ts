/**
 * useClubGrowthMilestones (#1475, epic #1473) — resolves the club-charter count
 * a District Club Growth Achievement checkpoint is judged on.
 *
 * Toastmasters' new achievement recognises districts that charter 3 or 5 new
 * clubs by **September 30** and 3, 5 or 10 by **March 31**. The count is
 * `newCharteredClubs` on the district's rankings row — cumulative from July 1,
 * so March includes what September already counted.
 *
 * ## Why this hook exists at all: a checkpoint is read at the checkpoint
 *
 * A district's `newCharteredClubs` **can decrease** mid-program-year — 9
 * occurrences in PY 2025-26 — with no charter revoked. Clubs chartered this
 * year MOVE between districts and the count follows them; the global sum is
 * strictly monotonic (81 → 638 across the year), so nothing is lost, it
 * relocates. A club chartered in September under district A that moves to
 * district B in April must not retroactively erase A's September 30
 * achievement, and today's number is not even a safe upper bound for a past
 * date. So the verdict is never recomputed from current rankings.
 *
 * It is read from the first file after TI closed the checkpoint's month
 * (#3445), found from the checkpoint's own
 * `snapshots/{date}/all-districts-rankings.json`: that file's as-of date is
 * the day the close ended, and TI posts some charters dated on or before the
 * deadline only when the dashboard rolls over. A file within
 * `POST_CLOSE_GRACE_DAYS` of the close answers the checkpoint; without one,
 * the checkpoint's own file does. See `resolvePostCloseDate`.
 *
 * That makes `fetchCdnRankingsForDate`'s silent latest-date fallback the
 * primary hazard on this path: it answers a 404 with `v1/rankings.json`, which
 * would put today's cumulative count under a September 30 label and award a
 * milestone that was never earned. This hook only ever calls
 * `fetchCdnRankingsForDateExact`, whose missing file is `null` — surfaced as
 * `unavailable`, never as a substituted figure.
 *
 * ## The three answers, kept distinct
 *
 * - `pending` — the archive has not reached the checkpoint yet. Nothing has
 *   been decided; the live race number comes from the caller's existing
 *   `useDistrictRanking` row, not from here.
 * - `resolved` — a count, plus the snapshot date it came from.
 * - `unavailable` — the checkpoint is settled but its count cannot be read
 *   (no file, district absent from that file, a pre-#336 file that omits the
 *   field, or a file whose charter counts were never collected — see
 *   `isUncollectedCharterCount`, #1501). Deliberately NOT `0`: "we cannot say"
 *   is a different claim from "chartered nothing".
 *
 * `loading` is the fourth state and covers the window before the availability
 * set has landed — a status published from an empty archive would be an
 * assertion, not a placeholder.
 *
 * R3: the program year is passed in by the parent, never derived from response
 * data.
 */
import { useMemo } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import type { CdnRankingsData } from '../services/cdn'
import { exactRankingsQueryOptions } from './districtRankingsQuery'
import { snapshotDatesFrom, type SnapshotDate } from '../types/snapshotDate'
import { snapshotIndexQueryOptions } from './snapshotIndexQuery'
import type { ProgramYear } from '../utils/programYear'

/** The two checkpoints TI judges the achievement on. */
export type ClubGrowthCheckpointId = 'september' | 'march'

export type ClubGrowthCheckpointStatus =
  'loading' | 'pending' | 'resolved' | 'unavailable'

export type ClubGrowthUnavailableReason =
  /** No snapshot at or before the checkpoint, or its file is gone. */
  | 'snapshot-missing'
  /** The file exists but carries no row for this district. */
  | 'district-absent'
  /** The row exists but predates #336 and omits `newCharteredClubs`. */
  | 'count-absent'
  /**
   * The field is present and zero on EVERY district in the file — the
   * signature of a snapshot rebuilt without its raw CSVs (#1501). Present,
   * but never populated: "not collected", not "chartered nothing".
   */
  | 'count-not-collected'

export interface ClubGrowthCheckpoint {
  id: ClubGrowthCheckpointId
  /** The canonical deadline, e.g. `2026-09-30`. NOT a snapshot date. */
  checkpointDate: string
  status: ClubGrowthCheckpointStatus
  /** Charters as of the checkpoint; null unless `status === 'resolved'`. */
  newCharteredClubs: number | null
  /** The pinned snapshot actually read, null if none was. */
  resolvedFromDate: SnapshotDate | null
  /** That file's as-of (`sourceCsvDate`) date — provenance/display only. */
  asOfDate: string | null
  /**
   * True when the file read is not dated on the checkpoint: the post-close
   * file (#3445), or a prior file when no run landed on the checkpoint.
   */
  isFallbackDate: boolean
  unavailableReason: ClubGrowthUnavailableReason | null
}

export interface UseClubGrowthMilestonesResult {
  /** September first, then March. */
  checkpoints: ClubGrowthCheckpoint[]
  /** True while any checkpoint is still `loading`. */
  isLoading: boolean
}

/** Query key for one checkpoint's rankings file — the PINNED date, per #1315. */
export { checkpointRankingsQueryKey } from './districtRankingsQuery'

export { snapshotIndexQueryKey } from './snapshotIndexQuery'

/**
 * The checkpoint deadlines for a program year (Jul 1 – Jun 30), in order.
 * September falls in the start year, March in the following one.
 */
export function clubGrowthCheckpointDates(
  programYear: ProgramYear
): { id: ClubGrowthCheckpointId; date: string }[] {
  return [
    { id: 'september', date: `${programYear.year}-09-30` },
    { id: 'march', date: `${programYear.year + 1}-03-31` },
  ]
}

export interface CheckpointPlan {
  /** True once the archive proves the pipeline advanced past the checkpoint. */
  settled: boolean
  /** Nearest available date at or before the checkpoint, if any. */
  snapshotDate: SnapshotDate | null
}

/**
 * Decide which snapshot is the checkpoint's own file, from the availability
 * set alone.
 *
 * **Settledness** is "any date ≥ the checkpoint exists" — proof the pipeline
 * ran past it. Without that, an earlier file is a mid-race number, not a
 * verdict.
 *
 * **The own file** is the nearest available date ≤ the checkpoint. Sep 30 and
 * Mar 31 are month-ends and survive pruning, so this normally resolves exactly;
 * the fallback covers a missed run (precedent: `useClubGoalTimeline`, #621).
 * Its as-of date then anchors the post-close read (`resolvePostCloseDate`).
 */
export function resolveCheckpointPlan(
  checkpointDate: string,
  availableDates: readonly SnapshotDate[]
): CheckpointPlan {
  let settled = false
  let nearestPrior: SnapshotDate | null = null
  for (const date of availableDates) {
    if (date >= checkpointDate) settled = true
    if (date <= checkpointDate && (!nearestPrior || date > nearestPrior)) {
      nearestPrior = date
    }
  }
  return { settled, snapshotDate: settled ? nearestPrior : null }
}

/**
 * How many days after TI's month-end close a post-close file may be dated
 * (#3445). The first file after the close is normally dated the next day; two
 * days allows for one missed run. A wider window lets the next month's
 * charters in: TI closed September 2026 on 2026-10-07, and by 2026-10-13
 * district 47 had an October charter TI did not credit to September.
 */
export const POST_CLOSE_GRACE_DAYS = 2

/** `date` + `days`, as YYYY-MM-DD, computed in UTC. */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * The file that answers a checkpoint once its month has closed (#3445), or
 * null when the checkpoint's own file must answer.
 *
 * `closeDate` is the as-of date (`sourceCsvDate`) of the checkpoint's own
 * file: during TI's close the pipeline keeps writing to the month-end date, so
 * that file's as-of is the day the close ended (2026-09-30 → 2026-10-07,
 * 2026-03-31 → 2026-04-07, 2025-09-30 → 2025-10-10). TI posts some charters
 * dated on or before the deadline only when the dashboard rolls over:
 * `snapshots/2026-09-30` had districts 109 and 201 at 2 charters,
 * `snapshots/2026-10-08` had TI's 3.
 *
 * The answer is the earliest date after the checkpoint and no later than
 * `POST_CLOSE_GRACE_DAYS` after the close. Anything later carries the next
 * month's charters and lets clubs that moved district take their credit with
 * them (#1475), so it never answers. With no such file (the close is still
 * running, the run was missed, or a completed program year was pruned to month
 * ends) this returns null.
 */
export function resolvePostCloseDate(
  checkpointDate: string,
  closeDate: string,
  availableDates: readonly SnapshotDate[]
): SnapshotDate | null {
  const windowEnd = addDays(closeDate.slice(0, 10), POST_CLOSE_GRACE_DAYS)
  let postClose: SnapshotDate | null = null
  for (const date of availableDates) {
    if (
      date > checkpointDate &&
      date <= windowEnd &&
      (!postClose || date < postClose)
    ) {
      postClose = date
    }
  }
  return postClose
}

/**
 * True when a rankings file can answer a checkpoint: some row carries
 * `newCharteredClubs`, and the counts are not the never-collected all-zero
 * pattern (#1501).
 */
function carriesCharterCounts(data: CdnRankingsData): boolean {
  return (
    data.rankings.some(r => typeof r.newCharteredClubs === 'number') &&
    !isUncollectedCharterCount(data)
  )
}

/** What the shared two-step checkpoint read produced for one checkpoint. */
export type CheckpointFileRead =
  | { state: 'loading' }
  | { state: 'missing'; snapshotDate: SnapshotDate }
  | { state: 'read'; snapshotDate: SnapshotDate; data: CdnRankingsData }

/** A query slot that never runs, keeping results index-aligned. */
const idleSlot = (key: string, id: string) => ({
  queryKey: ['rankings-checkpoint', key, id],
  queryFn: async (): Promise<CdnRankingsData | null> => null,
  enabled: false,
})

/**
 * Read each settled checkpoint's file, shared by the district card and the
 * worldwide list so both always read the same file (#1537).
 *
 * Step 1 reads the checkpoint's own file (`plan.snapshotDate`). Step 2, once
 * its as-of date is known, reads the post-close file if
 * `resolvePostCloseDate` names one. Both reads are exact, keyed on the PINNED
 * date (#1315), never a substitute. If the post-close file is gone or carries
 * no usable charter counts, the checkpoint's own file answers; if the own file
 * is gone, the read is `missing`.
 *
 * Callers handle a null plan, an unsettled one and a missing `snapshotDate`
 * before looking at the read for that checkpoint.
 */
export function useCheckpointFileReads(
  checkpoints: readonly {
    id: ClubGrowthCheckpointId
    date: string
    plan: CheckpointPlan | null
  }[],
  availableDates: readonly SnapshotDate[] | null,
  enabled: boolean
): CheckpointFileRead[] {
  const own = useQueries({
    queries: checkpoints.map(({ id, plan }) => {
      const date = plan?.snapshotDate
      if (!date) return idleSlot('unresolved', id)
      return { ...exactRankingsQueryOptions(date), enabled }
    }),
  })

  const postCloseDates = checkpoints.map(({ date }, i) => {
    const data = own[i]?.data
    if (!data || !availableDates) return null
    return resolvePostCloseDate(date, data.asOfDate, availableDates)
  })

  const post = useQueries({
    queries: checkpoints.map(({ id }, i) => {
      const date = postCloseDates[i]
      if (!date) return idleSlot('post-close-unresolved', id)
      return { ...exactRankingsQueryOptions(date), enabled }
    }),
  })

  return checkpoints.map(({ plan }, i): CheckpointFileRead => {
    const ownDate = plan?.snapshotDate
    if (!ownDate) return { state: 'loading' }
    const ownQuery = own[i]
    // A query that just became `enabled` is idle, not fetching — gate on the
    // absence of a settled result, never on isFetching/isLoading.
    if (ownQuery?.data === undefined && !ownQuery?.isError) {
      return { state: 'loading' }
    }
    if (ownQuery?.isError || ownQuery?.data == null) {
      return { state: 'missing', snapshotDate: ownDate }
    }
    const ownRead: CheckpointFileRead = {
      state: 'read',
      snapshotDate: ownDate,
      data: ownQuery.data,
    }
    const postDate = postCloseDates[i]
    if (!postDate) return ownRead
    const postQuery = post[i]
    if (postQuery?.data === undefined && !postQuery?.isError) {
      return { state: 'loading' }
    }
    // A post-close file that cannot answer (gone, no charter counts, or
    // counts never collected) hands the question back to the checkpoint's
    // own file, which is already loaded. Never to a later file (#1475).
    const postData = postQuery?.isError ? null : postQuery?.data
    if (!postData || !carriesCharterCounts(postData)) return ownRead
    return { state: 'read', snapshotDate: postDate, data: postData }
  })
}

/** A checkpoint carrying no answer yet — the shape every branch starts from. */
function baseCheckpoint(
  id: ClubGrowthCheckpointId,
  checkpointDate: string,
  status: ClubGrowthCheckpointStatus
): ClubGrowthCheckpoint {
  return {
    id,
    checkpointDate,
    status,
    newCharteredClubs: null,
    resolvedFromDate: null,
    asOfDate: null,
    isFallbackDate: false,
    unavailableReason: null,
  }
}

/**
 * How many rows carrying the field make a file a *district census*, i.e. big
 * enough for its global total to be evidence about the world.
 *
 * Live all-districts rankings files carry 94–132 rows. Fifty is comfortably
 * below the smallest of those and comfortably above any partial or truncated
 * file (#1469 class), whose all-zero total says nothing about ~94 districts.
 * Below the floor the count is reported exactly as the file gives it — a
 * suppressed real zero would be the mirror-image of the bug being fixed.
 */
export const CENSUS_ROW_FLOOR = 50

/**
 * True when a checkpoint file's charter counts were never populated (#1501).
 *
 * ## The signal, and why this one
 *
 * `newCharteredClubs` is derived upstream from the raw
 * `district-performance.csv` charter dates. A rankings file rebuilt WITHOUT
 * those CSVs — the ordinary state of an ephemeral runner (R2) — still writes
 * the field, defaulted to `0`, on every row. All five program-year-end files
 * in the live archive are exactly this: field present on 125–132 rows, global
 * sum 0. A normal month-end alongside them carries 638.
 *
 * So the distinguishing tell is a **district-wide all-zero total**, not a
 * per-district zero. A single district chartering nothing by September 30 is
 * ordinary; the whole world chartering nothing is not. Across ~94 districts
 * the global total has never been zero at any month-end — the lowest observed
 * is 81, and it climbs monotonically through the year (81 → 638 in PY
 * 2025-26). A checkpoint falls in September or March, by which point the
 * total is far above its July floor, so a genuine global zero at a checkpoint
 * is not a case that occurs.
 *
 * Deliberately conservative in both directions: it needs a census-sized file
 * (`CENSUS_ROW_FLOOR`) AND not one positive count anywhere in it.
 */
export function isUncollectedCharterCount(data: CdnRankingsData): boolean {
  let present = 0
  for (const r of data.rankings) {
    if (typeof r.newCharteredClubs !== 'number') continue
    if (r.newCharteredClubs > 0) return false
    present += 1
  }
  return present >= CENSUS_ROW_FLOOR
}

/** Read one district's count out of a checkpoint file, keeping each miss distinct. */
function readCount(
  data: CdnRankingsData,
  districtId: string
):
  | { count: number; reason?: undefined }
  | { count?: undefined; reason: ClubGrowthUnavailableReason } {
  const row = data.rankings.find(r => r.districtId === districtId)
  if (!row) return { reason: 'district-absent' }
  if (typeof row.newCharteredClubs !== 'number') {
    return { reason: 'count-absent' }
  }
  // A present-but-unpopulated field must not become an earned-nothing verdict.
  if (isUncollectedCharterCount(data)) {
    return { reason: 'count-not-collected' }
  }
  return { count: row.newCharteredClubs }
}

/**
 * The availability set: the union of every date in the district snapshot
 * index. A dated rankings file is global (all districts in one file), so its
 * existence is not a per-district fact. Shared with `useClubGrowthRecipients`
 * (#1537) so the district card and the worldwide list plan from one set.
 */
export function availableSnapshotDates(
  index: Record<string, readonly string[] | undefined>
): SnapshotDate[] {
  const union = new Set<string>()
  for (const dates of Object.values(index)) {
    for (const date of dates ?? []) union.add(date)
  }
  // Minted from the pipeline's own enumeration of what it wrote — the
  // provenance the SnapshotDate brand claims.
  return snapshotDatesFrom({ dates: [...union] })
}

export function useClubGrowthMilestones(
  districtId: string | undefined,
  programYear: ProgramYear,
  /** `enabled: false` holds the rankings reads (#2513). */
  options: { enabled?: boolean } = {}
): UseClubGrowthMilestonesResult {
  const enabled = options.enabled ?? true
  const checkpoints = useMemo(
    () => clubGrowthCheckpointDates(programYear),
    [programYear]
  )

  const indexQuery = useQuery(snapshotIndexQueryOptions())

  const availableDates = useMemo(
    () => (indexQuery.data ? availableSnapshotDates(indexQuery.data) : null),
    [indexQuery.data]
  )

  const plans = useMemo(
    () =>
      checkpoints.map(cp => ({
        ...cp,
        plan: availableDates
          ? resolveCheckpointPlan(cp.date, availableDates)
          : null,
      })),
    [checkpoints, availableDates]
  )

  // Keyed on PINNED snapshot dates, so two checkpoints (or two districts, or
  // the page's own dated rankings read, #2027) share the files they read.
  // `enabled` keeps the unscoped-first window shut: nothing is fetched until
  // the availability set has named a date and a district is known.
  const reads = useCheckpointFileReads(
    plans,
    availableDates,
    Boolean(districtId) && enabled
  )

  const resolved = plans.map(({ id, date, plan }, i): ClubGrowthCheckpoint => {
    // Nothing may be claimed before the availability set lands, and a district
    // we have not been given is not a question we can answer yet.
    if (!plan || !districtId) return baseCheckpoint(id, date, 'loading')
    if (!plan.settled) return baseCheckpoint(id, date, 'pending')
    if (!plan.snapshotDate) {
      return {
        ...baseCheckpoint(id, date, 'unavailable'),
        unavailableReason: 'snapshot-missing',
      }
    }

    const read = reads[i]
    if (!read || read.state === 'loading') {
      return baseCheckpoint(id, date, 'loading')
    }

    const isFallbackDate = read.snapshotDate !== date
    // `missing` is a 404 from the exact fetch: the file is gone. The falling
    // back fetcher would have handed back today's rankings instead — that
    // substitution is the whole reason this path uses the exact variant.
    if (read.state === 'missing') {
      return {
        ...baseCheckpoint(id, date, 'unavailable'),
        resolvedFromDate: read.snapshotDate,
        isFallbackDate,
        unavailableReason: 'snapshot-missing',
      }
    }

    const count = readCount(read.data, districtId)
    if (count.reason) {
      return {
        ...baseCheckpoint(id, date, 'unavailable'),
        resolvedFromDate: read.snapshotDate,
        asOfDate: read.data.asOfDate,
        isFallbackDate,
        unavailableReason: count.reason,
      }
    }

    return {
      ...baseCheckpoint(id, date, 'resolved'),
      newCharteredClubs: count.count,
      resolvedFromDate: read.snapshotDate,
      asOfDate: read.data.asOfDate,
      isFallbackDate,
    }
  })

  return {
    checkpoints: resolved,
    isLoading: resolved.some(c => c.status === 'loading'),
  }
}
