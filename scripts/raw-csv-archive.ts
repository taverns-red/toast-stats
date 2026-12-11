/**
 * Copy new staging raw-csv/<date>/ folders into the backup bucket's
 * raw-csv-archive/, with a manifest per date (#3080).
 *
 * Usage:
 *   npx tsx scripts/raw-csv-archive.ts --out-dir <dir> --run-id <id> \
 *     [--execute] [--from YYYY-MM-DD] [--to YYYY-MM-DD] \
 *     [--lookback-days N] [--today YYYY-MM-DD]
 *
 * A dry run unless --execute. See scripts/lib/rawCsvArchive.ts for what a
 * run does per date.
 *
 * Writes raw-csv-archive.json (counts), raw-csv-archive.md (the step
 * summary) and raw-csv-archive-dates.csv (one line per date) to --out-dir.
 * No output holds a value from a CSV. Summary JSON on stdout; logs on
 * stderr (R4). Exits 1 if any date failed.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import { rawCsvArchiveBucket } from './lib/gcsMedia.js'
import {
  BACKUP_BUCKET,
  STAGING_BUCKET,
  archiveFailed,
  parseArchiveArgs,
  runArchive,
} from './lib/rawCsvArchive.js'

async function main(): Promise<void> {
  const parsed = parseArchiveArgs(process.argv.slice(2))
  if (!parsed.ok) {
    console.error(`::error::[raw-csv-archive] ${parsed.usage}`)
    process.exit(2)
  }
  const args = parsed.args
  await mkdir(args.outDir, { recursive: true })
  const io = rawCsvArchiveBucket(new Storage(), STAGING_BUCKET, BACKUP_BUCKET)
  const result = await runArchive(io, {
    dryRun: !args.execute,
    today: args.today ?? new Date().toISOString().slice(0, 10),
    lookbackDays: args.lookbackDays,
    from: args.from,
    to: args.to,
    runId: args.runId,
    now: () => new Date().toISOString(),
    concurrency: 16,
    log: line => console.error(line),
  })
  const json = JSON.stringify(result.summary, null, 2) + '\n'
  await writeFile(path.join(args.outDir, 'raw-csv-archive.json'), json)
  await writeFile(path.join(args.outDir, 'raw-csv-archive.md'), result.markdown)
  await writeFile(
    path.join(args.outDir, 'raw-csv-archive-dates.csv'),
    result.datesCsv
  )
  process.stdout.write(json)
  if (archiveFailed(result.summary)) {
    console.error(
      `::error::[raw-csv-archive] ${result.summary.byStatus.failed} dates failed; see the summary`
    )
    process.exitCode = 1
  }
}

main().catch((err: unknown) => {
  // Name only: a message could quote an object name or server text.
  console.error(
    `::error::[raw-csv-archive] failed: ${err instanceof Error ? err.name : typeof err}`
  )
  process.exit(1)
})
