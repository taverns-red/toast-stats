/**
 * Read-only census of published club `location` text (#3460).
 *
 * Usage:
 *   npx tsx scripts/location-census.ts --bucket staging|prod \
 *     [--scope targeted|all] [--from YYYY-MM-DD] [--to YYYY-MM-DD] \
 *     --out-dir <dir>
 *
 * Writes four files to --out-dir: location-census.json (totals per family),
 * location-census.md (the same as a table, for the step summary),
 * location-census-dates.csv (counts per date and family) and
 * location-census-objects.csv (the path of every object with location text,
 * and its row count). None holds a value; see scripts/lib/locationCensus.ts.
 *
 * READ-ONLY: the only Cloud Storage calls are getFiles (list) and download.
 * locationCensusWorkflow.test.ts fails on any write, copy, delete or metadata
 * call in this file or the library.
 *
 * Summary JSON on stdout; logs on stderr (R4). Exits 1 if any object failed.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import {
  runCensus,
  type CensusObject,
  type Scope,
} from './lib/locationCensus.js'

const BUCKETS = {
  staging: 'toast-stats-data-staging',
  prod: 'toast-stats-data-ca',
} as const

const DATE = /^\d{4}-\d{2}-\d{2}$/

interface Args {
  bucket: keyof typeof BUCKETS
  scope: Scope
  from: string | null
  to: string | null
  outDir: string
}

function parseArgs(argv: string[]): Args {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
  }
  const bucket = value('--bucket')
  if (bucket !== 'staging' && bucket !== 'prod') {
    throw new Error('--bucket must be staging or prod')
  }
  const scope = value('--scope') ?? 'targeted'
  if (scope !== 'targeted' && scope !== 'all') {
    throw new Error('--scope must be targeted or all')
  }
  const from = value('--from') || null
  const to = value('--to') || null
  for (const d of [from, to]) {
    if (d !== null && !DATE.test(d)) throw new Error('dates must be YYYY-MM-DD')
  }
  const outDir = value('--out-dir')
  if (!outDir) throw new Error('--out-dir is required')
  return { bucket, scope, from, to, outDir }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const bucketName = BUCKETS[args.bucket]
  const bucket = new Storage().bucket(bucketName)
  console.error(`[location-census] listing gs://${bucketName}/snapshots/`)
  const [files] = await bucket.getFiles({ prefix: 'snapshots/' })
  const objects: CensusObject[] = files.map(f => ({
    name: f.name,
    size: Number(f.metadata.size ?? 0),
    // decompress:false keeps the stored bytes; the library gunzips them.
    read: async () => (await f.download({ decompress: false }))[0],
  }))

  const result = await runCensus(objects, {
    bucket: bucketName,
    scope: args.scope,
    from: args.from,
    to: args.to,
    concurrency: 32,
    log: line => console.error(line),
  })

  await mkdir(args.outDir, { recursive: true })
  const json = JSON.stringify(result.summary, null, 2) + '\n'
  await writeFile(path.join(args.outDir, 'location-census.json'), json)
  await writeFile(path.join(args.outDir, 'location-census.md'), result.markdown)
  await writeFile(
    path.join(args.outDir, 'location-census-dates.csv'),
    result.perDateCsv
  )
  await writeFile(
    path.join(args.outDir, 'location-census-objects.csv'),
    result.objectsCsv
  )
  process.stdout.write(json)
  if (result.summary.errors > 0) process.exitCode = 1
}

main().catch((err: unknown) => {
  // Listing or setup only: no object text is read before runCensus, which
  // catches its own read errors.
  console.error(
    `[location-census] failed: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`
  )
  process.exit(1)
})
