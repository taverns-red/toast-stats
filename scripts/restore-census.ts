/**
 * Count the snapshot dates a restore wrote (#3593). Read-only.
 *
 * Usage:
 *   npx tsx scripts/restore-census.ts --plan plan.json --out-dir <dir>
 *   npx tsx scripts/restore-census.ts --dates YYYY-MM-DD,... --out-dir <dir>
 *
 * Writes restore-census.md and restore-census-objects.csv. Exits 1 when the
 * check fails or cannot run; see scripts/lib/restoreCensus.ts.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Storage } from '@google-cloud/storage'
import { parseSavedPlan } from './lib/dataRestorePlan.js'
import { censusObjects } from './lib/gcsMedia.js'
import { restoreCensus, restoredDates } from './lib/restoreCensus.js'
import type { CensusObject } from './lib/locationCensus.js'
import { PROD_BUCKET } from './lib/locationRewrite.js'
import { POST_RESTORE_CHECK_SINCE } from './lib/streetRewrite.js'

type Value = (flag: string) => string | undefined

async function datesFromArgs(value: Value): Promise<string[] | null> {
  const plan = value('--plan')
  if (plan) {
    return restoredDates(
      parseSavedPlan(JSON.parse(await readFile(plan, 'utf-8')))
    )
  }
  const dates = (value('--dates') ?? '').split(',').filter(Boolean)
  const valid = dates.every(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
  return dates.length > 0 && valid ? dates.sort() : null
}

export interface Deps {
  objects: () => Promise<CensusObject[]>
  /** See POST_RESTORE_CHECK_SINCE. */
  since: string | null
}

const DEPS: Deps = {
  objects: () => censusObjects(new Storage(), PROD_BUCKET),
  since: POST_RESTORE_CHECK_SINCE,
}

export async function main(
  argv: readonly string[],
  deps: Deps = DEPS
): Promise<void> {
  const value: Value = flag => {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
  }
  const outDir = value('--out-dir')
  const dates = await datesFromArgs(value)
  if (!outDir || dates === null) {
    console.error(
      'usage: restore-census.ts --plan F | --dates D,... --out-dir F'
    )
    process.exitCode = 2
    return
  }
  await mkdir(outDir, { recursive: true })
  const objects = dates.length === 0 ? [] : await deps.objects()
  const result = await restoreCensus(objects, dates, {
    on: deps.since !== null,
    log: line => console.error(line),
  })
  await writeFile(path.join(outDir, 'restore-census.md'), result.markdown)
  await writeFile(
    path.join(outDir, 'restore-census-objects.csv'),
    result.objectsCsv
  )
  process.stdout.write(JSON.stringify({ ok: result.ok, dates }) + '\n')
  if (!result.ok) process.exitCode = 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    // Name only: a message can quote object text, which must not reach CI logs.
    console.error(
      `::error::[restore-census] could not run: ${err instanceof Error ? err.name : typeof err}`
    )
    process.exit(1)
  })
}
