/**
 * Remove `address.street` from past published files (#3593): prod with a
 * backup, or staging without one.
 *
 * Usage:
 *   npx tsx scripts/street-rewrite.ts --out-dir <dir> \
 *     [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--families all|<family>] \
 *     [--execute --confirm "remove street in prod" --backup-stamp YYYYMMDDTHHMMSSZ]
 *     [--round-coordinates --confirm-rounding "round coordinates in prod"]
 *     [--bucket staging --no-backup]
 *   ... --check-census <location-census.json> --out-dir <dir>
 *   ... --check-cdn <street-rewrite-objects.csv> --out-dir <dir>
 *
 * Dry run unless --execute. Arguments and the per-object order are in
 * scripts/lib/streetRewrite.ts. No output holds a value.
 *
 * Summary JSON on stdout; logs on stderr (R4). Exits 1 if any object failed
 * or was skipped, or an after-check failed.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Storage } from '@google-cloud/storage'
import { locationRewriteBucket } from './lib/gcsMedia.js'
import type { CensusSummary } from './lib/locationCensus.js'
import { BACKUP_BUCKET, type RewriteIo } from './lib/locationRewrite.js'
import {
  STREET_TARGETS,
  checkCdn,
  parseStreetArgs,
  runStreetRewrite,
  streetCensusRemaining,
  type CdnFetch,
  type StreetArgs,
  type StreetGate,
} from './lib/streetRewrite.js'

async function checkCensus(args: StreetArgs, file: string): Promise<void> {
  const census = JSON.parse(await readFile(file, 'utf-8')) as CensusSummary
  const left = streetCensusRemaining(
    census,
    args.families,
    args.roundCoordinates
  )
  // A census that read nothing proves nothing.
  const clean =
    census.objectsInScope > 0 &&
    left.objects === 0 &&
    left.unrecognised === 0 &&
    left.errors === 0
  const lines = [
    '## Census after the street rewrite (#3593)',
    '',
    clean
      ? `Clean: 0 objects with a street, families ${args.families}.`
      : `NOT clean: ${census.objectsInScope} objects read, ${left.objects} objects remain, ${left.unrecognised} unrecognised keys; the census failed to read ${left.errors}.`,
    ...Object.entries(left.byFamily).map(([f, n]) => `- ${f}: ${n}`),
  ]
  await writeFile(
    path.join(args.outDir, 'street-census-check.md'),
    lines.join('\n') + '\n'
  )
  process.stdout.write(JSON.stringify(left) + '\n')
  if (!clean) {
    console.error('::error::[street-rewrite] the census after-check failed')
    process.exitCode = 1
  }
}

const fetchObject: CdnFetch = async url => {
  const res = await fetch(url)
  return {
    status: res.status,
    generation: res.headers.get('x-goog-generation'),
    bytes: Buffer.from(await res.arrayBuffer()),
  }
}

export interface Deps {
  io: (bucket: string) => RewriteIo
  fetchObject: CdnFetch
  /** Tests only; a real run reads the current gate. */
  gate?: StreetGate
}

const DEPS: Deps = {
  io: bucket => locationRewriteBucket(new Storage(), bucket, BACKUP_BUCKET),
  fetchObject,
}

export async function main(
  argv: readonly string[],
  deps: Deps = DEPS
): Promise<void> {
  const parsed = parseStreetArgs(argv, deps.gate)
  if (!parsed.ok) {
    console.error(`::error::[street-rewrite] ${parsed.usage}`)
    process.exitCode = 2
    return
  }
  const { args } = parsed
  const target = STREET_TARGETS[args.target]
  await mkdir(args.outDir, { recursive: true })
  if (args.checkCensus !== null) {
    await checkCensus(args, args.checkCensus)
    return
  }
  if (args.checkCdn !== null) {
    const result = await checkCdn(
      await readFile(args.checkCdn, 'utf-8'),
      target.cdn,
      deps.fetchObject,
      args.roundCoordinates
    )
    await writeFile(
      path.join(args.outDir, 'street-cdn-check.md'),
      result.markdown
    )
    if (result.failed > 0) {
      console.error('::error::[street-rewrite] the CDN check failed')
      process.exitCode = 1
    }
    return
  }
  const result = await runStreetRewrite(deps.io(target.bucket), {
    from: args.from,
    to: args.to,
    families: args.families,
    dryRun: !args.execute,
    backupStamp: args.backupStamp,
    backup: target.backup,
    roundCoordinates: args.roundCoordinates,
    concurrency: 16,
    log: line => console.error(line),
  })
  const json = JSON.stringify(result.summary, null, 2) + '\n'
  await writeFile(path.join(args.outDir, 'street-rewrite.json'), json)
  await writeFile(path.join(args.outDir, 'street-rewrite.md'), result.markdown)
  await writeFile(
    path.join(args.outDir, 'street-rewrite-objects.csv'),
    result.objectsCsv
  )
  process.stdout.write(json)
  if (result.summary.objectsInScope === 0) {
    console.error(
      '::error::[street-rewrite] 0 objects in scope; check the dates and families'
    )
    process.exitCode = 1
  }
  const t = result.summary.total
  if (t.errors + t.backupFailed + t.preconditionFailed + t.skipped > 0) {
    console.error(
      `::error::[street-rewrite] ${t.errors} errors, ${t.backupFailed} backup failures, ${t.preconditionFailed} generation changes, ${t.skipped} skipped; see the artifact`
    )
    process.exitCode = 1
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    // Name only: a message can quote object text, which must not reach CI logs.
    console.error(
      `::error::[street-rewrite] failed: ${err instanceof Error ? err.name : typeof err}`
    )
    process.exit(1)
  })
}
