/**
 * Blank club `location` text in past published prod files (#3460).
 *
 * Usage:
 *   npx tsx scripts/location-rewrite.ts --out-dir <dir> \
 *     [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--families all|district,...] \
 *     [--execute --confirm "blank location in prod" --backup-stamp YYYYMMDDTHHMMSSZ]
 *
 *   npx tsx scripts/location-rewrite.ts --check-census <location-census.json> \
 *     --families all --out-dir <dir>
 *
 * Dry run unless --execute, and --execute also needs the confirmation
 * phrase and a backup stamp. See scripts/lib/locationRewrite.ts for the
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
  CONFIRM_PHRASE,
  PROD_BUCKET,
  censusRemaining,
  parseFamilies,
  runRewrite,
  type RewriteFamily,
} from './lib/locationRewrite.js'

const DATE = /^\d{4}-\d{2}-\d{2}$/

interface Args {
  from: string | null
  to: string | null
  families: RewriteFamily[]
  execute: boolean
  backupStamp: string | null
  outDir: string
  checkCensus: string | null
}

/** A usage error: our own text, then exit 2. */
function usage(text: string): never {
  console.error(`::error::[location-rewrite] ${text}`)
  process.exit(2)
}

function families(input: string): RewriteFamily[] {
  try {
    return parseFamilies(input)
  } catch {
    return usage(
      '--families must be all or district, analytics, revisions, reports'
    )
  }
}

function parseArgs(argv: string[]): Args {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
  }
  const from = value('--from') || null
  const to = value('--to') || null
  for (const d of [from, to]) {
    if (d !== null && !DATE.test(d)) usage('dates must be YYYY-MM-DD')
  }
  if (from !== null && to !== null && from > to) {
    usage('--from is after --to')
  }
  const outDir = value('--out-dir')
  if (!outDir) usage('--out-dir is required')
  const execute = argv.includes('--execute')
  if (execute && value('--confirm') !== CONFIRM_PHRASE) {
    usage('--execute needs the confirmation phrase')
  }
  const stamp = value('--backup-stamp') ?? ''
  if (execute && !/^\d{8}T\d{6}Z$/.test(stamp)) {
    usage('--execute needs --backup-stamp YYYYMMDDTHHMMSSZ (UTC)')
  }
  return {
    from,
    to,
    families: families(value('--families') || 'all'),
    execute,
    backupStamp: execute ? stamp : null,
    outDir,
    checkCensus: value('--check-census') ?? null,
  }
}

/** Census after-check: fail when location text remains in scope. */
async function checkCensus(args: Args, file: string): Promise<void> {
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
  const io = locationRewriteBucket(new Storage(), PROD_BUCKET, BACKUP_BUCKET)
  const result = await runRewrite(io, {
    from: args.from,
    to: args.to,
    families: args.families,
    dryRun: !args.execute,
    backupStamp: args.backupStamp,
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
