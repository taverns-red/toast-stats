/**
 * Restore a sample of the offsite raw-csv copy into drill/<run id>/ in the
 * backup bucket, check it against the offsite manifests, and delete it
 * (#3080, ADR 0025 in taverns-red/ops). Also fails when the newest manifest
 * is over 7 days old or a staging date from the last 14 days has none.
 *
 * Usage:
 *   npx tsx scripts/raw-csv-restore-drill.ts --out-dir <dir> --run-id <id> \
 *     [--older-dates N]
 *
 * See scripts/lib/rawCsvRestoreDrill.ts for what a pass means. Writes
 * raw-csv-restore-drill.json (counts) and raw-csv-restore-drill.md (the
 * step summary and the alert body) to --out-dir. Summary JSON on stdout;
 * logs on stderr (R4). Exits 1 unless the drill passed.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import { restoreDrillBucket } from './lib/gcsMedia.js'
import {
  BACKUP_BUCKET,
  OFFSITE_BUCKET,
  RUN_ID_RE,
  STAGING_BUCKET,
} from './lib/offsiteManifest.js'
import { DEFAULT_OLDER_DATES, runDrill } from './lib/rawCsvRestoreDrill.js'

const USAGE =
  'usage: raw-csv-restore-drill.ts --out-dir DIR --run-id ID [--older-dates N]'

function parseArgs(argv: string[]): {
  outDir: string
  runId: string
  olderDates: number
} {
  const fail = (why: string): never => {
    console.error(`::error::[restore-drill] ${why}\n${USAGE}`)
    process.exit(2)
  }
  let outDir = ''
  let runId = ''
  let olderDates = DEFAULT_OLDER_DATES
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (value === undefined) fail(`${flag} needs a value`)
    if (flag === '--out-dir') outDir = value!
    else if (flag === '--run-id') runId = value!
    else if (flag === '--older-dates') {
      olderDates = Number(value)
      if (!Number.isInteger(olderDates) || olderDates < 0 || olderDates > 20) {
        fail('--older-dates must be a whole number from 0 to 20')
      }
    } else fail(`unknown flag ${flag}`)
  }
  if (outDir === '') fail('--out-dir is required')
  if (!RUN_ID_RE.test(runId)) fail('--run-id must be a run number')
  return { outDir, runId, olderDates }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  await mkdir(args.outDir, { recursive: true })
  const result = await runDrill(
    restoreDrillBucket(new Storage(), {
      source: STAGING_BUCKET,
      offsite: OFFSITE_BUCKET,
      backup: BACKUP_BUCKET,
    }),
    {
      runId: args.runId,
      olderDates: args.olderDates,
      today: new Date().toISOString().slice(0, 10),
      clock: () => Date.now(),
      concurrency: 16,
      log: line => console.error(line),
    }
  )
  const json = JSON.stringify(result.summary, null, 2) + '\n'
  await writeFile(path.join(args.outDir, 'raw-csv-restore-drill.json'), json)
  await writeFile(
    path.join(args.outDir, 'raw-csv-restore-drill.md'),
    result.markdown
  )
  process.stdout.write(json)
  if (!result.summary.passed) {
    console.error(
      '::error::[restore-drill] the drill did not pass; see the summary'
    )
    process.exitCode = 1
  }
}

main().catch((err: unknown) => {
  console.error(
    `::error::[restore-drill] failed: ${err instanceof Error ? err.name : typeof err}`
  )
  process.exit(1)
})
