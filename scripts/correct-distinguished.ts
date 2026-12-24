/**
 * Correct the dates published with 0 confirmed Distinguished clubs,
 * on staging only. See scripts/lib/distinguishedCorrection.ts.
 *
 * Usage:
 *   npx tsx scripts/correct-distinguished.ts --out-dir <dir> \
 *     [--from YYYY-MM-DD] [--to YYYY-MM-DD] \
 *     [--execute --confirm "correct distinguished in staging"]
 *
 * Dry run unless --execute. Summary JSON on stdout; logs on stderr (R4).
 * Exits 1 if any date was refused or any write failed.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import {
  parseCorrectionArgs,
  runDistinguishedCorrection,
  type CorrectionIo,
} from './lib/distinguishedCorrection.js'
import { stripBucket } from './lib/gcsMedia.js'
import { isMain } from './lib/isMain.js'
import { STAGING_BUCKET } from './lib/locationRewrite.js'

const stagingIo = (): CorrectionIo => ({
  bucket: STAGING_BUCKET,
  ...stripBucket(new Storage(), STAGING_BUCKET),
})

export async function main(
  argv: readonly string[],
  io: () => CorrectionIo = stagingIo
): Promise<void> {
  const parsed = parseCorrectionArgs(argv)
  if (!parsed.ok) {
    console.error(`::error::[correct-distinguished] ${parsed.usage}`)
    process.exitCode = 2
    return
  }
  const { args } = parsed
  await mkdir(args.outDir, { recursive: true })
  const result = await runDistinguishedCorrection(io(), {
    dates: args.dates,
    dryRun: !args.execute,
    log: line => console.error(line),
  })
  const json =
    JSON.stringify(
      { dates: result.dates, writeFailures: result.writeFailures },
      null,
      2
    ) + '\n'
  await writeFile(path.join(args.outDir, 'correct-distinguished.json'), json)
  await writeFile(
    path.join(args.outDir, 'correct-distinguished.md'),
    result.markdown
  )
  process.stdout.write(json)
  if (result.failed) {
    console.error(
      '::error::[correct-distinguished] a date was refused or a write failed; see the summary'
    )
    process.exitCode = 1
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(
      `::error::[correct-distinguished] failed: ${err instanceof Error ? err.message : typeof err}`
    )
    process.exit(1)
  })
}
