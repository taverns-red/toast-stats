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
 * One raw visit-award cell: `true` for `'1'`/`1`, `false` for `'0'`/`0`, and
 * `undefined` for anything else (missing, blank or unreadable). Every page
 * that reads a visit goes through here, so a club can't count as visited on
 * one page and not on another (#3394).
 */
export function parseClubVisitAward(v: unknown): boolean | undefined {
  if (v === '1' || v === 1) return true
  if (v === '0' || v === 0) return false
  return undefined
}

/**
 * Whether a round's visit is reported in a raw row, read with
 * `parseClubVisitAward` from the first field that holds a readable value.
 * The What Changed diff needs the third state so a missing column never reads
 * as a visit taken away (diffSnapshots.test.ts, #3391).
 */
export function readClubVisitAward(
  row: Record<string, unknown>,
  round: VisitRound
): boolean | undefined {
  for (const field of clubVisitAwardFields(round)) {
    const visited = parseClubVisitAward(row[field])
    if (visited !== undefined) return visited
  }
  return undefined
}
