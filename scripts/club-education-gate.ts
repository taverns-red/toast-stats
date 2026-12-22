/**
 * Usage: tsx scripts/club-education-gate.ts <dir> <programYear> <referenceDir>
 * Exit 1 when the built files must not be published (#3619). Logs to stderr
 * and names the districts in the run summary.
 */

import * as fs from 'node:fs'
import { checkClubEducationDir } from './lib/clubEducationGate.js'

const [dir, programYear, referenceDir] = process.argv.slice(2)
if (!dir || !programYear || !referenceDir) {
  console.error(
    'usage: club-education-gate.ts <dir> <programYear> <referenceDir>'
  )
  process.exit(2)
}
try {
  const r = checkClubEducationDir(dir, programYear, referenceDir)
  console.error(
    `[club-education] ${r.districts} district files pass, ${r.awards} awards`
  )
} catch (err) {
  const lines = (err instanceof Error ? err.message : String(err)).split('\n')
  for (const line of lines) {
    console.error(`::error::club-education gate: ${line}`)
  }
  const summary = process.env['GITHUB_STEP_SUMMARY']
  if (summary) {
    fs.appendFileSync(
      summary,
      `- **Not published** (#3619):\n${lines.map(l => `  - ${l}`).join('\n')}\n`
    )
  }
  process.exit(1)
}
