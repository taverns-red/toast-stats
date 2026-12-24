/**
 * Plan, on staging, the correction of the dates published with 0 confirmed
 * Distinguished clubs, or check the recount against dates already right. It
 * writes nothing to any bucket. See scripts/lib/distinguishedCorrection.ts.
 *
 * Usage:
 *   npx tsx scripts/correct-distinguished.ts --out-dir <dir> \
 *     [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--control]
 *
 * Summary JSON on stdout; logs on stderr (R4). Exits 1 if a date was refused
 * or a control date differs.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import { CONTROL_DATES, runControlCheck } from './lib/distinguishedControl.js'
import {
  EXCLUDED_DATES,
  WRITES_BLOCKED,
  parseCorrectionArgs,
  runDistinguishedCorrection,
} from './lib/distinguishedCorrection.js'
import type { ReadIo } from './lib/distinguishedRead.js'
import { stripBucket } from './lib/gcsMedia.js'
import { isMain } from './lib/isMain.js'
import { STAGING_BUCKET } from './lib/locationRewrite.js'

function stagingIo(): ReadIo {
  const { list, read } = stripBucket(new Storage(), STAGING_BUCKET)
  return { bucket: STAGING_BUCKET, list, read }
}

export async function main(
  argv: readonly string[],
  connect: () => ReadIo = stagingIo
): Promise<void> {
  const parsed = parseCorrectionArgs(argv)
  if (!parsed.ok) {
    console.error(`::error::[correct-distinguished] ${parsed.usage}`)
    process.exitCode = 2
    return
  }
  const { args } = parsed
  await mkdir(args.outDir, { recursive: true })
  const report = async (result: { markdown: string }): Promise<void> => {
    const { markdown, ...rest } = result
    await writeFile(
      path.join(args.outDir, 'correct-distinguished.json'),
      JSON.stringify(rest, null, 2) + '\n'
    )
    await writeFile(
      path.join(args.outDir, 'correct-distinguished.md'),
      markdown
    )
  }
  const log = (line: string) => console.error(line)
  const io = connect()

  let result
  if (args.control) {
    result = await runControlCheck(io, {
      controls: CONTROL_DATES,
      log,
      onProgress: report,
    })
  } else {
    for (const date of args.excluded) {
      log(
        `[correct-distinguished] ${date} is excluded: ${EXCLUDED_DATES[date]}`
      )
    }
    result = await runDistinguishedCorrection(
      {
        ...io,
        write: () => Promise.reject(new Error(WRITES_BLOCKED)),
      },
      { dates: args.dates, dryRun: true, log, onProgress: report }
    )
  }
  await report(result)
  const { markdown, ...rest } = result
  process.stdout.write(JSON.stringify(rest, null, 2) + '\n')
  if (result.failed) {
    console.error(
      `::error::[correct-distinguished] ${args.control ? 'a control date differs' : 'a date was refused'}; see the summary`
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
