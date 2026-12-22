/**
 * Usage: tsx scripts/club-education-gate.ts <dir> <programYear>
 * Exit 1 when the built files must not be published (#3619). Logs to stderr.
 */

import { checkClubEducationDir } from './lib/clubEducationGate.js'

const [dir, programYear] = process.argv.slice(2)
if (!dir || !programYear) {
  console.error('usage: club-education-gate.ts <dir> <programYear>')
  process.exit(2)
}
try {
  const r = checkClubEducationDir(dir, programYear)
  console.error(
    `[club-education] ${r.districts} district files pass, ${r.available} with awards`
  )
} catch (err) {
  console.error(
    `::error::club-education gate: ${err instanceof Error ? err.message : String(err)}`
  )
  process.exit(1)
}
