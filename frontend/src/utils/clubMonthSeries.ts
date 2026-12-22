/**
 * Month-by-month series for a program year, July to June (#3619).
 */

/** 0 for July through 11 for June. */
export function monthIndex(date: string): number {
  return (Number(date.slice(5, 7)) + 5) % 12
}

const inYear = (date: string, startYear: number): boolean =>
  date >= `${startYear}-07-01` && date <= `${startYear + 1}-06-30`

/** The last of `dates` in each month of the program year, up to `upTo`. */
export function monthDates<T extends string>(
  dates: readonly T[],
  startYear: number,
  upTo?: string
): T[] {
  const last = new Map<number, T>()
  for (const date of [...dates].sort()) {
    if (!inYear(date, startYear) || (upTo && date > upTo)) continue
    last.set(monthIndex(date), date)
  }
  return [...last.values()]
}

/** Twelve values, null where the month has none. */
export function monthlyValues(
  points: readonly { date: string; value: number | null }[],
  startYear: number,
  upTo?: string
): (number | null)[] {
  const byDate = new Map(points.map(p => [p.date, p.value]))
  const out = new Array<number | null>(12).fill(null)
  for (const date of monthDates([...byDate.keys()], startYear, upTo)) {
    out[monthIndex(date)] = byDate.get(date) ?? null
  }
  return out
}

/** A club number from the address, or null for anything but digits. */
export function parseClubNumber(raw: string | null): string | null {
  return raw && /^\d{1,10}$/.test(raw) && Number(raw) > 0 ? raw : null
}
