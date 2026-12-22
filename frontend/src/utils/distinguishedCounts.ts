/* The district Distinguished KPI's confirmed / provisional pair (#2554,
   epic #2555; Ron's decision of 2026-11-08).

   Confirmed is the headline and the basis of the rank and % beside it.
   Provisional (clubs that qualify on current membership but are not yet
   confirmed) is shown separately and never summed in.

   Source order (ADR 0019, expand only):
   1. `distinguishedCounts` on `district_{id}_analytics.json` (#2553), the
      pipeline's one source. Published from the daily run after #2553.
   2. Older files have no pair:
      - confirmed is the rankings row's `distinguishedClubs` (TI's count,
        the one the landing page shows and the rank is computed from);
      - provisional is 0 for an April to June snapshot, otherwise the count
        of clubs the file flags `isProvisionallyDistinguished`, or unknown
        (null) when it flags none either way. It is never qualifying-today
        minus confirmed: the two count different things.
   3. With no confirmed source at all, the qualifying-today figure is all
      there is, with no provisional part. `source: 'qualifying-today'` tells
      the caller it is NOT a confirmed number: label it, never show it
      unlabelled beside a confirmed-basis rank (#2579 review).

   `source` names which step produced the figures (#2580). A caller with no
   qualifying-today figure (the What Changed tile) omits it: provisional is
   then unknown (null) unless the pipeline pair is present, and with no
   source at all everything is null / 'none'. */

export interface DistinguishedCountPair {
  confirmed: number
  provisional: number
}

/** Which source the resolved figures came from (#2580). */
export type DistinguishedSource = 'analytics' | 'rankings' | 'qualifying-today'

export interface ResolvedDistinguishedCounts extends DistinguishedCountPair {
  source: DistinguishedSource
}

/** Without a qualifying-today figure, provisional is unknown unless the
 *  pipeline pair is present, and with no source at all nothing resolves. */
export interface PartialDistinguishedCounts {
  confirmed: number | null
  provisional: number | null
  source: DistinguishedSource | 'none'
}

interface ResolveInput {
  /** `distinguishedCounts` from the district analytics file, when present. */
  counts?: DistinguishedCountPair | null | undefined
  /** The rankings row's `distinguishedClubs` (confirmed), when loaded. */
  rankingConfirmed?: number | null | undefined
}

export function resolveDistinguishedCounts<
  Q extends number | null | undefined = undefined,
>(
  input: ResolveInput & {
    qualifyingToday?: Q
    /** Clubs the file flags `isProvisionallyDistinguished`; null when it
     *  flags none either way. */
    flagged?: number | null | undefined
    /** The snapshot's logical date (YYYY-MM-DD). */
    snapshotDate?: string | undefined
  }
): Q extends number ? ResolvedDistinguishedCounts : PartialDistinguishedCounts {
  type Out = Q extends number
    ? ResolvedDistinguishedCounts
    : PartialDistinguishedCounts
  const { counts, rankingConfirmed, qualifyingToday, flagged } = input
  if (counts) {
    return {
      confirmed: counts.confirmed,
      provisional: counts.provisional,
      source: 'analytics',
    } as Out
  }
  const hasToday = qualifyingToday !== null && qualifyingToday !== undefined
  if (rankingConfirmed !== null && rankingConfirmed !== undefined) {
    return {
      confirmed: rankingConfirmed,
      // Qualifying minus confirmed is not this count. Nothing is provisional
      // from April to June; otherwise only the flagged clubs are.
      provisional: /^\d{4}-0[456]/.test(input.snapshotDate ?? '')
        ? 0
        : (flagged ?? null),
      source: 'rankings',
    } as Out
  }
  if (hasToday) {
    return {
      confirmed: qualifyingToday,
      provisional: 0,
      source: 'qualifying-today',
    } as Out
  }
  return { confirmed: null, provisional: null, source: 'none' } as Out
}
