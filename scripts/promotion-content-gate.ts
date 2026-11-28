/**
 * Pre-promotion Content Gate — Runner (#1715, plan S1-4)
 *
 * Thin glue around ./lib/promotionContentGate.js, run on the CI runner just
 * before `Promote run manifest to production`:
 *   1. list the promoted prefixes in staging and production (metadata only),
 *   2. keep the staging objects promotion would copy (new, or different
 *      bytes) — never the whole bucket,
 *   3. read EVERY object this run wrote under a promoted prefix, from the
 *      run manifest (#1762, ADR-015 P5), plus a bounded sample of the
 *      changed objects it did not write (an earlier held run's leftovers,
 *      which scoped promotion, #1763, no longer copies) — stored bytes
 *      plus Content-Encoding, decoded the way a browser does — and check the
 *      manifest hash, bytes, parse and shape,
 *   4. emit `content_promote` and write the result for the promotion-held
 *      alert. Nothing is written to any bucket.
 *
 * Decision logic is unit-tested in
 * scripts/lib/__tests__/promotionContentGate.test.ts; listing/reading lives in
 * ./lib/promotionContentGateIo.js. Logs go to stderr (R4).
 * Always exits 0: like the value gate, the decision flows through the step
 * output so the promotion-held steps stay reachable. Any error FAILS CLOSED
 * (content_promote=false).
 *
 * Env: GCS_BUCKET (staging), GCS_BUCKET_PRODUCTION, RUN_MANIFEST_FILE,
 *      CONTENT_GATE_FILE (default /tmp/content-gate.json),
 *      CONTENT_GATE_RETIRE_EDUCATION_YEARS (optional, #3314): program years
 *      the education rollup index may drop, e.g. "2003-2004,2004-2005".
 *
 * `--manifest-only` (#1767): read the manifest's objects and nothing else —
 * no listing of the promoted prefixes, no sample of other changed objects.
 * The report-sidecar promotion gates its own sidecar manifest this way.
 *
 * `--self-check` (GCS_BUCKET only): list one small staging prefix through
 * the gate's listing path and exit non-zero if the SDK shape won't convert.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { Storage } from '@google-cloud/storage'
import {
  buildContentGateSummary,
  evaluateContentGate,
  parseRetiredEducationYears,
  type ContentGateResult,
} from './lib/promotionContentGate.js'
import {
  runContentGate,
  selfCheckListing,
} from './lib/promotionContentGateIo.js'
import { gateBucket } from './lib/gcsMedia.js'
import { parseRunManifest, type RunManifestEntry } from './lib/runManifest.js'

const DEFAULT_RESULT_FILE = '/tmp/content-gate.json'
const SELF_CHECK_PREFIX = 'config/'

function log(msg: string): void {
  process.stderr.write(`${msg}\n`)
}

function emitOutput(key: string, value: string): void {
  const out = process.env.GITHUB_OUTPUT
  if (out) appendFileSync(out, `${key}=${value}\n`)
}

/**
 * The run manifest (#1762): required. Missing, unreadable, empty or
 * malformed throws, and the gate fails closed — a run whose writes were not
 * recorded cannot show what it is about to promote.
 */
function readRunManifest(): RunManifestEntry[] {
  const file = process.env.RUN_MANIFEST_FILE
  if (!file) throw new Error('RUN_MANIFEST_FILE must be set')
  return parseRunManifest(readFileSync(file, 'utf-8'))
}

async function run(): Promise<ContentGateResult> {
  const stagingName = process.env.GCS_BUCKET
  const prodName = process.env.GCS_BUCKET_PRODUCTION
  if (!stagingName || !prodName) {
    throw new Error('GCS_BUCKET and GCS_BUCKET_PRODUCTION must be set')
  }
  const manifest = readRunManifest()
  log(`[content-gate] run manifest: ${manifest.length} line(s)`)
  const storage = new Storage()
  return runContentGate(
    gateBucket(storage, stagingName),
    gateBucket(storage, prodName),
    log,
    {
      manifest,
      manifestOnly: process.argv.includes('--manifest-only'),
      retiredEducationProgramYears: parseRetiredEducationYears(
        process.env.CONTENT_GATE_RETIRE_EDUCATION_YEARS
      ),
    }
  )
}

async function main(): Promise<void> {
  const resultFile = process.env.CONTENT_GATE_FILE || DEFAULT_RESULT_FILE
  let result: ContentGateResult
  try {
    result = await run()
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log(`[content-gate] error: ${message}`)
    result = evaluateContentGate({
      changedCount: 0,
      results: [],
      error: message,
    })
  }

  for (const f of result.failures.slice(0, 50)) {
    log(`::error title=Content gate::${f.path}: ${f.reason}`)
  }
  log(`[content-gate] ${result.promote ? 'PASS' : 'HOLD'} — ${result.reason}`)

  try {
    writeFileSync(resultFile, JSON.stringify(result, null, 2))
    const summaryFile = process.env.GITHUB_STEP_SUMMARY
    if (summaryFile)
      appendFileSync(summaryFile, buildContentGateSummary(result))
  } catch (err) {
    log(`[content-gate] could not write result: ${String(err)}`)
  }
  emitOutput('content_promote', String(result.promote))
}

/**
 * `--self-check`: read-only probe of the listing path against GCS_BUCKET
 * (one small prefix, metadata only, no object reads, no step outputs).
 * Exits non-zero if the SDK's getFiles shape no longer converts — the #1726
 * failure class — so a gate change can be proven against the real SDK
 * before it meets a promotion.
 */
async function selfCheck(): Promise<void> {
  const name = process.env.GCS_BUCKET
  if (!name) throw new Error('GCS_BUCKET must be set')
  const bucket = gateBucket(new Storage(), name)
  const report = await selfCheckListing(bucket, SELF_CHECK_PREFIX)
  log(
    `[content-gate] self-check OK — ${report.count} object(s) under ` +
      `gs://${name}/${SELF_CHECK_PREFIX}; sample ${JSON.stringify(report.sample)}`
  )
}

if (process.argv.includes('--self-check')) {
  selfCheck().catch(err => {
    log(`[content-gate] self-check FAILED: ${String(err)}`)
    process.exitCode = 1
  })
} else {
  main()
    .catch(err => {
      // Last resort: never leave the output unset — an empty output must not
      // read as anything but a hold.
      log(`[content-gate] unexpected: ${String(err)}`)
      emitOutput('content_promote', 'false')
    })
    .finally(() => {
      process.exitCode = 0
    })
}
