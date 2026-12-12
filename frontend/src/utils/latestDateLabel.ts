import { formatDisplayDate } from './dateFormatting'

/** What the date control calls "no date picked" (#3288): the date on screen
 * when the page names it, "Nov 11, 2026 · latest" in the current year or
 * "Jun 30, 2025 · year end" in an ended one; else "Latest in PY". */
export function latestDateLabel(
  resolvedDate: string | undefined,
  { yearEnded = false }: { yearEnded?: boolean } = {}
): string {
  if (!resolvedDate) return 'Latest in PY'
  return `${formatDisplayDate(resolvedDate)} · ${yearEnded ? 'year end' : 'latest'}`
}

/** True when a later program year has data, so the selected year's last date
 * is its year end, not the latest (#3288, #3299). `available` is newest
 * first, as the PY controls list it. */
export function isEndedProgramYear(
  selected: { year: number },
  available: readonly { year: number }[]
): boolean {
  const newest = available[0]
  return !!newest && selected.year < newest.year
}

/** The widest dated label: every day of 2026, both endings, in the chip's
 * font (Chromium, 2026-11-28). May is widest at 128.5px; July narrowest at
 * 122.9px; digits are tabular. The date chip lays it out invisibly so its
 * face keeps one width from the first paint, before the date resolves
 * (DistrictDetailHeader.test.tsx, "reserves the dated chip width"). Pages
 * that learn their year-end flag after load use this one at all times
 * (DataControlsBar.test.tsx, "keeps one sizer"). */
export const LATEST_DATE_LABEL_SIZER = 'May 30, 2026 · year end'

/** The sizer for the ending the chip will actually show. "· latest" is 17px
 * narrower than "· year end" (111.5px against 128.5px for May 30, measured on
 * the #3576 preview), and at 1024px the landing toolbar sits beside the
 * intro, so a current-year chip must not reserve the year-end width (#3440).
 * Only for a page whose flag is final before the toolbar renders (the
 * landing; DistrictsPage.dateChip.test.tsx). */
export function latestDateLabelSizer(yearEnded: boolean): string {
  return yearEnded ? LATEST_DATE_LABEL_SIZER : 'May 30, 2026 · latest'
}
