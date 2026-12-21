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
import { Storage } from '@google-cloud/storage'
import { parseSavedPlan } from './lib/dataRestorePlan.js'
import { censusObjects } from './lib/gcsMedia.js'
import { restoreCensus, restoredDates } from './lib/restoreCensus.js'
import { PROD_BUCKET } from './lib/locationRewrite.js'
import { POST_RESTORE_CHECK_ON } from './lib/streetRewrite.js'

const value = (flag: string): string | undefined => {
  const i = process.argv.indexOf(flag)
  return i === -1 ? undefined : process.argv[i + 1]
}

async function datesFromArgs(): Promise<string[] | null> {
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

async function main(): Promise<void> {
  const outDir = value('--out-dir')
  const dates = await datesFromArgs()
  if (!outDir || dates === null) {
    console.error(
      'usage: restore-census.ts --plan F | --dates D,... --out-dir F'
    )
    process.exit(2)
  }
  await mkdir(outDir, { recursive: true })
  const objects =
    dates.length === 0 ? [] : await censusObjects(new Storage(), PROD_BUCKET)
  const result = await restoreCensus(objects, dates, {
    on: POST_RESTORE_CHECK_ON,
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

main().catch((err: unknown) => {
  // Name only: a message can quote object text, which must not reach CI logs.
  console.error(
    `::error::[restore-census] could not run: ${err instanceof Error ? err.name : typeof err}`
  )
  process.exit(1)
})
