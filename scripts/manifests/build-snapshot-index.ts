/**
 * config/district-snapshot-index.json — Runner (#1743, plan P3-3)
 *
 * Thin glue around ./snapshotIndex.ts for the "Update district-snapshot-index"
 * step, which used two inline `node -e` blocks. The builders are pinned byte
 * for byte against that code (__tests__/goldenParity.test.ts). Logs go to
 * stderr (R4).
 *
 * Usage (rebuild / prune / rescrape / rescrape-historical):
 *   npx tsx scripts/manifests/build-snapshot-index.ts \
 *     --from-listing /tmp/snapshot-files.txt --out /tmp/district-snapshot-index.json \
 *     [--rankings-dir /tmp/rankings]
 *   --rankings-dir holds <date>/all-districts-rankings.json or the flat
 *   <date>.json files pull-rank-history.ts writes; a date's districts
 *   outside its rankings are left out (#3322, rankedByDate.test.ts). A missing or empty dir is
 *   unscoped. stderr says "scoped (N dates with rankings)" or
 *   "unscoped (no rankings)".
 *
 * Usage (daily — rewrites the existing index file in place):
 *   npx tsx scripts/manifests/build-snapshot-index.ts \
 *     --merge /tmp/district-snapshot-index.json --date 2026-10-11 --districts 61,F \
 *     [--rankings-dir /tmp/rankings]
 *   With --rankings-dir the merge also drops dates a district is not ranked
 *   on, and logs the same "Snapshot index mode:" line (#3322).
 */

import { readFileSync, writeFileSync } from 'node:fs'
import {
  mergeSnapshotIndexAndRankings,
  snapshotIndexFromListingAndRankings,
} from './snapshotIndex.js'

function log(msg: string): void {
  process.stderr.write(`${msg}\n`)
}

function optional(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function required(name: string): string {
  const value = optional(name)
  if (value === undefined) {
    log(`Missing required argument --${name}`)
    process.exit(1)
  }
  return value
}

const generatedAt = new Date().toISOString()
const listing = optional('from-listing')
const mergeInto = optional('merge')

if (listing && !mergeInto) {
  const out = required('out')
  const built = snapshotIndexFromListingAndRankings(
    readFileSync(listing, 'utf-8'),
    generatedAt,
    optional('rankings-dir')
  )
  writeFileSync(out, built.json)
  log(built.summary)
  log(`Snapshot index mode: ${built.mode}`)
} else if (mergeInto && !listing) {
  const built = mergeSnapshotIndexAndRankings(
    readFileSync(mergeInto, 'utf-8'),
    required('date'),
    required('districts'),
    generatedAt,
    optional('rankings-dir')
  )
  writeFileSync(mergeInto, built.json)
  log(built.summary)
  log(`Snapshot index mode: ${built.mode}`)
} else {
  log(
    'Pass exactly one of --from-listing <file> --out <file>, or --merge <file>'
  )
  process.exit(1)
}
