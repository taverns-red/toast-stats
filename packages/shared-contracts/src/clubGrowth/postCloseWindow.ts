/**
 * How many days after TI's month-end close a post-close file may be dated
 * (#3445). The first file after the close is normally dated the next day; two
 * days allows for one missed run. A wider window lets the next month's
 * charters in: TI closed September 2026 on 2026-10-07, and by 2026-10-13
 * district 47 had an October charter TI did not credit to September.
 *
 * Shared so the frontend's checkpoint read and the prune keepers (#3452)
 * can't drift apart.
 */
export const POST_CLOSE_GRACE_DAYS = 2

/** `date` + `days`, as YYYY-MM-DD, computed in UTC. */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/**
 * The first date after the checkpoint and within POST_CLOSE_GRACE_DAYS of the
 * close (`closeDate`, the checkpoint file's `sourceCsvDate`), else null.
 * TI posts some pre-deadline charters only at rollover (#3445), and a later
 * file carries the next month's. Tests:
 * frontend/src/hooks/__tests__/clubGrowthPostCloseCheckpoint.test.tsx.
 */
export function resolvePostCloseDate<T extends string>(
  checkpointDate: string,
  closeDate: string,
  availableDates: readonly T[]
): T | null {
  const windowEnd = addDays(closeDate.slice(0, 10), POST_CLOSE_GRACE_DAYS)
  let postClose: T | null = null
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
