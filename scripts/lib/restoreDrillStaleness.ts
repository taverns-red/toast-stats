/**
 * #3080: alert when the raw-CSV restore drill hasn't passed in 95 days.
 *
 * ADR 0025 in taverns-red/ops: drills run quarterly, and a drill that hasn't
 * passed in 95 days counts as failed. The daily freshness monitor reads the
 * newest successful run of raw-csv-restore-drill.yml on main and asks this.
 * Before the first pass, the clock starts at DRILL_TRACKING_SINCE, so the
 * monitor gives the grants time to be applied before it alerts.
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

const DAY_MS = 86_400_000

export function drillStaleness(input: {
  lastPassAt: string | null
  now: Date
  since?: string
  maxDays?: number
}): DrillStaleness {
  const maxDays = input.maxDays ?? DRILL_STALE_DAYS
  const since = input.since ?? DRILL_TRACKING_SINCE
  const passed =
    input.lastPassAt === null ? Number.NaN : Date.parse(input.lastPassAt)
  const hasPass = !Number.isNaN(passed)
  const from = hasPass ? passed : Date.parse(since)
  const ageDays = Math.floor((input.now.getTime() - from) / DAY_MS)
  const stale = ageDays > maxDays
  const reference = hasPass ? 'last-pass' : 'tracking-start'
  const lead = hasPass
    ? `The raw-CSV restore drill last passed ${ageDays} days ago (${new Date(passed).toISOString()}).`
    : `No drill has passed since tracking began on ${since.slice(0, 10)}, ${ageDays} days ago.`
  const body = [
    lead,
    '',
    `ADR 0025 in taverns-red/ops counts a drill that hasn't passed in ${maxDays} days as failed. Run the drill from main:`,
    '',
    '```bash',
    'gh workflow run raw-csv-restore-drill.yml --ref main',
    '```',
    '',
    'If it fails, its run summary and the open `restore-drill` issue say why. Runbook: docs/runbooks/data-restore.md, "Raw-CSV archive and restore drill (#3080)".',
  ].join('\n')
  return {
    stale,
    ageDays,
    reference,
    title: `Raw-CSV restore drill has not passed in ${ageDays} days (#3080)`,
    body: body + '\n',
  }
}
