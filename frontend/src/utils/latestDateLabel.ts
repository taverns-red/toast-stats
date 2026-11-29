import { formatDisplayDate } from './dateFormatting'

/** What the date control calls "no date picked": the date on screen when the
 * page names it ("Nov 11, 2026 · latest"), else "Latest in PY" (#3288). */
export function latestDateLabel(resolvedDate: string | undefined): string {
  return resolvedDate
    ? `${formatDisplayDate(resolvedDate)} · latest`
    : 'Latest in PY'
}

/** A wide example of the dated label. The date chip lays it out invisibly so
 * its face keeps one width from the first paint, before the date resolves
 * (DistrictDetailHeader.test.tsx, "reserves the dated chip width"). */
export const LATEST_DATE_LABEL_SIZER = 'May 30, 2026 · latest'
