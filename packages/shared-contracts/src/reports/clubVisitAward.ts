/**
 * The club-visit award flags in a raw Division.aspx (`divisionPerformance`)
 * row. Round 1 is `Nov Visit award`. Round 2 is `May Visit award`, and the CDN
 * sometimes writes it as `May visit award` (#268), so both are read.
 */

export type VisitRound = 1 | 2

/** Raw field name(s) holding a round's visit award, in lookup order. */
export function clubVisitAwardFields(round: VisitRound): string[] {
  return round === 1
    ? ['Nov Visit award']
    : ['May Visit award', 'May visit award']
}

/**
 * Whether a round's visit is reported in a raw row: `true` for `'1'`/`1`,
 * `false` for `'0'`/`0`, and `undefined` when the field is missing, blank or
 * unreadable. The What Changed diff needs the third state so a missing column
 * never reads as a visit taken away (diffSnapshots.test.ts, #3391).
 */
export function readClubVisitAward(
  row: Record<string, unknown>,
  round: VisitRound
): boolean | undefined {
  for (const field of clubVisitAwardFields(round)) {
    const v = row[field]
    if (v === '1' || v === 1) return true
    if (v === '0' || v === 0) return false
  }
  return undefined
}
