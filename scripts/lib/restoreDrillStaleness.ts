/**
 * #3080: alert when the raw-CSV restore drill hasn't passed in 95 days
 * (ADR 0025 in taverns-red/ops: a drill that hasn't passed in 95 days
 * counts as failed). Not implemented yet: the red commit pins it first.
 */

export const DRILL_STALE_DAYS = 95
/** No pass yet: the clock starts when the drill was built. */
export const DRILL_TRACKING_SINCE = '2026-12-11T00:00:00Z'

export interface DrillStaleness {
  stale: boolean
  /** Whole days since the last pass, or since tracking began. */
  ageDays: number
  reference: 'last-pass' | 'tracking-start'
  title: string
  body: string
}

export function drillStaleness(input: {
  lastPassAt: string | null
  now: Date
  since?: string
  maxDays?: number
}): DrillStaleness {
  void input
  throw new Error('not implemented (#3080)')
}
