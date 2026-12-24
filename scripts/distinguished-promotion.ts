/**
 * The steps of the Distinguished correction's promotion path (#3650), run by
 * distinguished-promotion.yml. See scripts/lib/distinguishedPromotion.ts.
 *
 *   write              --report <file> --report-sha256 <hex> --run-id <id>
 *   verify             --report <file> --report-sha256 <hex>
 *                      --write-run-id <id> [--out-dir <dir>]
 *                      [--promote-run-id <id>]
 *   backup             --write-run-id <id> --promote-run-id <id>
 *                      --attempt <n>
 *   check-plan         --manifest <file> --plan <file>
 *   verify-production  --manifest <file>
 *   restore-staging    --write-run-id <id>
 *   restore-production --promote-run-id <id>
 *
 * Logs on stderr (R4). Exits 1 on any refusal, 2 on bad arguments.
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { parseArgs } from 'node:util'
import { Storage } from '@google-cloud/storage'
import {
  assertPlanIsManifest,
  assertProductionUnchanged,
  backupProduction,
  parseReviewedReport,
  readRunManifest,
  restoreProduction,
  restoreStaging,
  reviewedValueChanges,
  verifyProduction,
  verifyStaged,
  writeReviewedCorrection,
  type PromotionIo,
} from './lib/distinguishedPromotion.js'
import { stripBucket } from './lib/gcsMedia.js'
import { isMain } from './lib/isMain.js'
import { STAGING_BUCKET } from './lib/locationRewrite.js'
import { PRODUCTION_BUCKET } from './lib/operatorBucket.js'
import { parseRunManifest } from './lib/runManifest.js'

function connect(bucket: string): PromotionIo {
  return { bucket, ...stripBucket(new Storage(), bucket) }
}

export async function main(argv: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      report: { type: 'string' },
      'report-sha256': { type: 'string' },
      'run-id': { type: 'string' },
      'write-run-id': { type: 'string' },
      'promote-run-id': { type: 'string' },
      attempt: { type: 'string' },
      'out-dir': { type: 'string' },
      manifest: { type: 'string' },
      plan: { type: 'string' },
    },
  })
  const need = (name: keyof typeof values): string => {
    const value = values[name]
    if (!value) throw new Error(`--${name} is required`)
    return value
  }
  const log = (line: string) =>
    console.error(`[distinguished-promotion] ${line}`)
  const staging = () => connect(STAGING_BUCKET)
  const prod = () => connect(PRODUCTION_BUCKET)
  const report = async () =>
    parseReviewedReport(await readFile(need('report')), need('report-sha256'))
  const manifestFile = async () =>
    parseRunManifest(await readFile(need('manifest'), 'utf-8'))

  switch (positionals[0]) {
    case 'write': {
      const written = await writeReviewedCorrection(staging(), prod(), {
        report: await report(),
        runId: need('run-id'),
        log,
      })
      log(`${written.length} staging files written, run ${need('run-id')}`)
      return
    }
    case 'verify': {
      const reviewed = await report()
      const [from, to] = [staging(), prod()]
      const manifest = await readRunManifest(from, need('write-run-id'))
      await verifyStaged(from, to, reviewed, manifest)
      if (values['promote-run-id']) {
        await assertProductionUnchanged(from, to, values['promote-run-id'])
      }
      if (values['out-dir']) {
        await mkdir(values['out-dir'], { recursive: true })
        await writeFile(
          path.join(values['out-dir'], 'written.jsonl'),
          manifest.map(e => JSON.stringify(e)).join('\n') + '\n'
        )
        await writeFile(
          path.join(values['out-dir'], 'reviewed-changes.json'),
          JSON.stringify({ changes: reviewedValueChanges(reviewed) }) + '\n'
        )
      }
      log(`${manifest.length} staged files match the reviewed report`)
      return
    }
    case 'backup': {
      const from = staging()
      const writeRunId = need('write-run-id')
      const manifest = await readRunManifest(from, writeRunId)
      await backupProduction(from, prod(), manifest, {
        promoteRunId: need('promote-run-id'),
        attempt: need('attempt'),
        writeRunId,
      })
      log(`${manifest.length} production files backed up`)
      return
    }
    case 'check-plan':
      assertPlanIsManifest(
        await readFile(need('plan'), 'utf-8'),
        await manifestFile(),
        STAGING_BUCKET,
        PRODUCTION_BUCKET
      )
      log('the promotion plan is the manifest and nothing else')
      return
    case 'verify-production':
      await verifyProduction(prod(), await manifestFile())
      log('production holds the promoted files')
      return
    case 'restore-staging': {
      const from = staging()
      const manifest = await readRunManifest(from, need('write-run-id'))
      const { written } = await restoreStaging(from, prod(), manifest)
      log(`${written} of ${manifest.length} staging files put back`)
      return
    }
    case 'restore-production': {
      const [from, to] = [staging(), prod()]
      const result = await restoreProduction(from, to, {
        promoteRunId: need('promote-run-id'),
      })
      log(`${result.restored} production files restored`)
      for (const name of result.rebuiltSince) {
        log(`left as is, rebuilt since; the next daily replaces it: ${name}`)
      }
      // Staging still holds the corrected files, which would hold the daily.
      const { written } = await restoreStaging(
        from,
        to,
        result.paths.map(p => ({ path: p }))
      )
      log(`${written} staging files put back`)
      return
    }
    default:
      console.error(
        '::error::usage: distinguished-promotion.ts <step> [options]'
      )
      process.exitCode = 2
  }
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(
      `::error::[distinguished-promotion] ${err instanceof Error ? err.message : typeof err}`
    )
    process.exit(1)
  })
}
