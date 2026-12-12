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
 * The file that answers a Club Growth checkpoint once its month has closed
 * (#3445), or null when the checkpoint's own file must answer.
 *
 * `closeDate` is the as-of date (`sourceCsvDate`) of the checkpoint's own
 * file: during TI's close the pipeline keeps writing to the month-end date, so
 * that file's as-of is the day the close ended (2026-09-30 -> 2026-10-07,
 * 2026-03-31 -> 2026-04-07, 2025-09-30 -> 2025-10-10). TI posts some charters
 * dated on or before the deadline only when the dashboard rolls over.
 *
 * The answer is the earliest date after the checkpoint and no later than
 * `POST_CLOSE_GRACE_DAYS` after the close. Anything later carries the next
 * month's charters and lets clubs that moved district take their credit with
 * them (#1475), so it never answers. With no such file (the close is still
 * running, the run was missed, or a completed program year was pruned to month
 * ends) this returns null.
 *
 * Shared so the frontend's read and the smoke fixture refresh agree on the
 * rule (#3561).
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
