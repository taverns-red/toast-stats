/**
 * Restore drill staleness check (#3080): thin glue around
 * ./lib/restoreDrillStaleness.js for the daily freshness monitor.
 *
 * Env:
 *   LAST_PASS_AT  the newest successful raw-csv-restore-drill.yml run on
 *                 main (ISO time), or empty when none has passed.
 *   RUNNER_TEMP   where the alert body goes.
 *
 * Emits `stale`, `title` and `body_file` to $GITHUB_OUTPUT. Always exits 0;
 * the workflow opens the issue and fails the job when stale. Logs on stderr.
 */

import { appendFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import { drillStaleness } from './lib/restoreDrillStaleness.js'

const last = (process.env.LAST_PASS_AT ?? '').trim()
const result = drillStaleness({
  lastPassAt: last === '' ? null : last,
  now: new Date(),
})
const bodyFile = path.join(
  process.env.RUNNER_TEMP ?? '/tmp',
  'restore-drill-stale.md'
)
writeFileSync(bodyFile, result.body)
const out = process.env.GITHUB_OUTPUT
if (out) {
  appendFileSync(
    out,
    `stale=${result.stale}\ntitle=${result.title}\nbody_file=${bodyFile}\n`
  )
}
console.error(
  `[restore-drill-staleness] ${result.stale ? 'STALE' : 'ok'}: ${result.ageDays} days since ${result.reference}`
)
