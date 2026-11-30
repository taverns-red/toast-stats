/**
 * Seasonal clubs (#3377): the months a club meets in (`months`, 1-12) and
 * whether it skips holidays (`exceptHolidays`), from the parsed
 * `meetingSchedule[]` (#2627).
 *
 * Tolerant reader (ADR 0019): absent, empty or unusable `months` means all
 * year, so a snapshot from before the fields existed reads as before.
 * Tested in meetingHeatmap.test.ts ("reads months it cannot use as all year").
 */
import type { MeetingScheduleEntry } from '@taverns-red/shared-contracts'

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** Never names which holidays: the club's text rarely does (#3377). */
export const HOLIDAY_NOTE = 'Not on holidays'

type SeasonFields = Pick<MeetingScheduleEntry, 'months'>

/** The usable months of an entry, ascending, or null for all year. */
export function entryMonths(e: SeasonFields): number[] | null {
  if (!Array.isArray(e.months)) return null
  const months = [...new Set(e.months)]
    .filter(m => Number.isInteger(m) && m >= 1 && m <= 12)
    .sort((a, b) => a - b)
  return months.length === 0 || months.length === 12 ? null : months
}

/** Does the entry meet in `month` (1-12)? No month given: always. */
export function entryMeetsIn(e: SeasonFields, month?: number | null): boolean {
  if (month === undefined || month === null) return true
  const months = entryMonths(e)
  return months === null || months.includes(month)
}

/** Runs of consecutive months, joining December to January. */
function monthRuns(months: readonly number[]): [number, number][] {
  const runs: [number, number][] = []
  for (const m of months) {
    const last = runs[runs.length - 1]
    if (last && last[1] === m - 1) last[1] = m
    else runs.push([m, m])
  }
  const first = runs[0]
  const last = runs[runs.length - 1]
  if (runs.length > 1 && first![0] === 1 && last![1] === 12) {
    runs.pop()
    runs[0] = [last![0], first![1]]
    runs.sort((a, b) => a[0] - b[0])
  }
  return runs
}

const name = (m: number) => MONTH_NAMES[m - 1]!

const joinWords = (parts: readonly string[]) =>
  parts.length <= 1
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

/** "September to May", "January, March and May", "July only"; null = all year. */
export function describeSeason(e: SeasonFields): string | null {
  const months = entryMonths(e)
  if (months === null) return null
  const runs = monthRuns(months)
  if (runs.length === 1 && runs[0]![0] === runs[0]![1])
    return `${name(runs[0]![0])} only`
  // A run of two months reads as two names: "June and July", not "June to July".
  const runLength = ([a, b]: [number, number]) => ((b - a + 12) % 12) + 1
  const phrase = (r: [number, number]) =>
    r[0] === r[1]
      ? name(r[0])
      : runLength(r) === 2
        ? `${name(r[0])} and ${name(r[1])}`
        : `${name(r[0])} to ${name(r[1])}`
  const phrases = runs.map(phrase)
  // #3397 — a two-month run's own "and" would blur into the list's, so
  // "June and July, and November to February", never "June, July and …".
  // #3409 — with two runs, a last two-month run's own "and" ends the list:
  // "January, June and July", not "January, and June and July".
  if (runs.length === 2 && runLength(runs[1]!) === 2) return phrases.join(', ')
  if (runs.length > 1 && runs.some(r => runLength(r) === 2))
    return `${phrases.slice(0, -1).join(', ')}, and ${phrases[phrases.length - 1]}`
  return joinWords(phrases)
}

/**
 * A club's season: the months any of its meetings run in. A meeting with
 * no months runs all year, so the club does too.
 */
export function clubSeason(
  schedule: readonly MeetingScheduleEntry[] | null | undefined
): { season: string | null; exceptHolidays: boolean } {
  const entries = Array.isArray(schedule) ? schedule : []
  const exceptHolidays = entries.some(e => e.exceptHolidays === true)
  const perEntry = entries.map(entryMonths)
  if (perEntry.length === 0 || perEntry.some(m => m === null))
    return { season: null, exceptHolidays }
  const union = [...new Set(perEntry.flat() as number[])]
  return { season: describeSeason({ months: union }), exceptHolidays }
}

/** The month (1-12) of a YYYY-MM-DD date, or null. */
export function monthOfDate(date: string | null | undefined): number | null {
  const m = /^\d{4}-(\d{2})-\d{2}$/.exec(date ?? '')
  if (!m) return null
  const month = Number(m[1])
  return month >= 1 && month <= 12 ? month : null
}

/** "July". */
export function monthName(month: number): string {
  return name(month)
}
