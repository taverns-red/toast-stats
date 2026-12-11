/**
 * Blank club `location` text in past published files (#3460): prod, or
 * staging with no backup (#3529).
 *
 * Usage:
 *   npx tsx scripts/location-rewrite.ts --out-dir <dir> \
 *     [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--families all|district,...] \
 *     [--execute --confirm "blank location in prod" --backup-stamp YYYYMMDDTHHMMSSZ]
 *
 *   npx tsx scripts/location-rewrite.ts --bucket staging --no-backup --out-dir <dir> \
 *     [--from ...] [--to ...] [--families ...] \
 *     [--execute --confirm "blank location in staging"]
 *
 *   npx tsx scripts/location-rewrite.ts --check-census <location-census.json> \
 *     --families all --out-dir <dir>
 *
 * Dry run unless --execute, and --execute also needs the target's
 * confirmation phrase and, on prod, a backup stamp. The arguments are
 * checked in scripts/lib/locationRewriteArgs.ts. See scripts/lib/locationRewrite.ts for the
 * per-object order (back up, then rewrite with ifGenerationMatch) and the
 * byte-level contract.
 *
 * Writes location-rewrite.json (counts per family), location-rewrite.md
 * (the step summary) and location-rewrite-objects.csv (every object that
 * changes or did not finish) to --out-dir. --check-census writes
 * location-census-check.md and exits 1 if location text remains or the
 * census failed to read an object. No output holds a value.
 *
 * Summary JSON on stdout; logs on stderr (R4). Exits 1 if any object
 * failed (read, backup, generation changed or write).
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import { locationRewriteBucket } from './lib/gcsMedia.js'
import type { CensusSummary } from './lib/locationCensus.js'
import {
  BACKUP_BUCKET,
  censusRemaining,
  runRewrite,
} from './lib/locationRewrite.js'
import {
  parseRewriteArgs,
  type RewriteArgs,
} from './lib/locationRewriteArgs.js'

/** A usage error: our own text, then exit 2. */
function usage(text: string): never {
  console.error(`::error::[location-rewrite] ${text}`)
  process.exit(2)
}

function parseArgs(argv: string[]): RewriteArgs {
  const parsed = parseRewriteArgs(argv)
  return parsed.ok ? parsed.args : usage(parsed.usage)
}

/** Census after-check: fail when location text remains in scope. */
async function checkCensus(args: RewriteArgs, file: string): Promise<void> {
  const census = JSON.parse(await readFile(file, 'utf-8')) as CensusSummary
  const left = censusRemaining(census, args.families)
  const lines = [
    '## Location census after the rewrite (#3460)',
    '',
    left.objects === 0 && left.errors === 0
      ? `Clean: 0 objects with location text in ${args.families.join(', ')} (and the legacy files).`
      : `NOT clean: ${left.objects} objects still have location text; the census failed to read ${left.errors}.`,
    ...Object.entries(left.byFamily).map(([f, n]) => `- ${f}: ${n}`),
  ]
  await writeFile(
    path.join(args.outDir, 'location-census-check.md'),
    lines.join('\n') + '\n'
  )
  process.stdout.write(JSON.stringify(left) + '\n')
  if (left.objects > 0 || left.errors > 0) {
    console.error(
      `::error::[location-rewrite] census after-check: ${left.objects} objects with location text, ${left.errors} unread`
    )
    process.exitCode = 1
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  await mkdir(args.outDir, { recursive: true })
  if (args.checkCensus !== null) {
    await checkCensus(args, args.checkCensus)
    return
  }
  const io = locationRewriteBucket(new Storage(), args.bucket, BACKUP_BUCKET)
  const result = await runRewrite(io, {
    from: args.from,
    to: args.to,
    families: args.families,
    dryRun: !args.execute,
    backupStamp: args.backupStamp,
    bucket: args.bucket,
    backup: args.backup,
    concurrency: 16,
    log: line => console.error(line),
  })
  const json = JSON.stringify(result.summary, null, 2) + '\n'
  await writeFile(path.join(args.outDir, 'location-rewrite.json'), json)
  await writeFile(
    path.join(args.outDir, 'location-rewrite.md'),
    result.markdown
  )
  await writeFile(
    path.join(args.outDir, 'location-rewrite-objects.csv'),
    result.objectsCsv
  )
  process.stdout.write(json)
  const t = result.summary.total
  if (t.errors + t.backupFailed + t.preconditionFailed > 0) {
    console.error(
      `::error::[location-rewrite] ${t.errors} errors, ${t.backupFailed} backup failures, ${t.preconditionFailed} generation changes; see the artifact`
    )
    process.exitCode = 1
  }
}

main().catch((err: unknown) => {
  // Name only: a message can quote object text, which must not reach CI logs.
  console.error(
    `::error::[location-rewrite] failed: ${err instanceof Error ? err.name : typeof err}`
  )
  process.exit(1)
})
