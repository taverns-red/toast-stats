/**
 * Promotion-Held Alert — Runner (#1073, epic #1072)
 *
 * Thin glue around the pure functions in ./lib/promotionAlert.js:
 *   1. read the two gate outputs (count gate + #1034 value gate) and the
 *      value-diff JSON the pipeline already produced,
 *   2. decide whether promotion was blocked (file/refresh a `promotion-held`
 *      issue) or promoted (auto-close it),
 *   3. emit the decision + alert title/body for the data-pipeline workflow.
 *
 * No decision logic lives here — that is unit-tested in
 * scripts/lib/__tests__/promotionAlert.test.ts. All logging goes to stderr
 * (R4); stdout/$GITHUB_OUTPUT carry only the structured decision.
 *
 * Env:
 *   COUNT_PROMOTE   — `steps.diff.outputs.promote`        ("true"/"false")
 *   VALUE_PROMOTE   — `steps.valuediff.outputs.value_promote` ("true"/"false")
 *   VALUE_DIFF_FILE — path to the value-diff JSON (default /tmp/value-diff.json)
 *   CONTENT_PROMOTE — `steps.contentgate.outputs.content_promote` (#1715);
 *                     anything but "true" holds (fail closed)
 *   CONTENT_GATE_FILE — the content gate's JSON result, for the failing
 *                     objects listed in the alert
 *   COMPLETENESS_PROMOTE — `steps.completenessgate.outputs.completeness_promote`
 *                     (#1761); anything but "true" holds (fail closed)
 *   COMPLETENESS_GATE_FILE — the completeness gate's JSON result
 *   SCOPED_COMPLETE — `steps.promotemanifest.outputs.complete` (#1763):
 *                     "false" holds (the promote copied less than planned);
 *                     empty = the promote did not run
 *   SCOPED_HELD_DATES, SCOPED_GLOBALS_REASON — its `held_dates` and
 *                     `globals_reason`, named in the alert
 *   REVISION_INDEXES_HELD_FILE — the promoter's held revision indexes
 *                     (#3495, #3491); absent = the promote did not run
 *   PROD_BEHIND_FILE — month ends stampFinal found prod behind on (#3491),
 *                     one per line; absent = none
 *   ALERT_SCOPE     — unset: the main promotion. `report-sidecars` (#2227):
 *                     the promote-reports job's sidecar alert, its own title
 *                     (REPORT_SIDECARS_HELD_TITLE) and body; anything else
 *                     is a crash, so the fallback alert is filed
 *
 * Always exits 0; the workflow decides whether to open/refresh or close the
 * issue based on the `blocked`/`promoted` outputs. A missing/garbage
 * value-diff does NOT flip the block decision (that is the gate outputs' job)
 * — it only means the staging-ahead content signal can't be confirmed.
 */

import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import {
  evaluatePromotion,
  buildPromotionHeldTitle,
  buildPromotionHeldBody,
  parseProdBehind,
  parseRevisionIndexHolds,
  REPORT_SIDECARS_HELD_TITLE,
  type AlertScope,
  type ContentGateFailure,
  type ValueDiffOutput,
} from './lib/promotionAlert.js'

const DEFAULT_VALUE_DIFF_FILE = '/tmp/value-diff.json'
const BODY_FILE = '/tmp/promotion-held-body.md'

function log(msg: string): void {
  process.stderr.write(`${msg}\n`)
}

function emitOutput(key: string, value: string): void {
  const out = process.env.GITHUB_OUTPUT
  if (out) appendFileSync(out, `${key}=${value}\n`)
}

/** Parse the value-diff JSON, returning null on any read/parse failure. */
function readValueDiff(path: string): ValueDiffOutput | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (
      parsed &&
      typeof parsed === 'object' &&
      'report' in parsed &&
      Array.isArray((parsed as ValueDiffOutput).report?.changed)
    ) {
      return parsed as ValueDiffOutput
    }
    log(`Value-diff at ${path} missing a usable .report.changed — ignoring.`)
    return null
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log(`Could not read value-diff at ${path}: ${message}`)
    return null
  }
}

/** A gate result file's `failures`; empty on any read/parse failure. */
function readGateFailures(path: string | undefined): ContentGateFailure[] {
  if (!path) return []
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as {
      failures?: unknown
    }
    return Array.isArray(parsed.failures)
      ? (parsed.failures as ContentGateFailure[])
      : []
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log(`Could not read gate result at ${path}: ${message}`)
    return []
  }
}

/** A file's text, or null when the path is unset or the file is absent. */
function readOptionalFile(path: string | undefined): string | null {
  if (!path || !existsSync(path)) return null
  return readFileSync(path, 'utf8')
}

function readScope(): AlertScope | undefined {
  const scope = process.env.ALERT_SCOPE ?? ''
  if (scope === '') return undefined
  if (scope === 'report-sidecars') return scope
  throw new Error(`unknown ALERT_SCOPE '${scope}'`)
}

function main(): void {
  const scope = readScope()
  const countPromote = process.env.COUNT_PROMOTE === 'true'
  const valuePromote = process.env.VALUE_PROMOTE === 'true'
  const contentPromote = process.env.CONTENT_PROMOTE === 'true'
  const completenessPromote = process.env.COMPLETENESS_PROMOTE === 'true'
  const valueDiffFile = process.env.VALUE_DIFF_FILE || DEFAULT_VALUE_DIFF_FILE
  const now = new Date()

  log(
    `Gate outputs — count_promote=${countPromote} value_promote=${valuePromote} ` +
      `content_promote=${contentPromote} completeness_promote=${completenessPromote}`
  )
  const valueDiff = readValueDiff(valueDiffFile)
  const result = evaluatePromotion({
    countPromote,
    valuePromote,
    valueDiff,
    contentPromote,
    contentFailures: readGateFailures(process.env.CONTENT_GATE_FILE),
    completenessPromote,
    completenessFailures: readGateFailures(process.env.COMPLETENESS_GATE_FILE),
    // Empty = the scoped promote did not run; leave it to the gates.
    scopedComplete:
      process.env.SCOPED_COMPLETE === 'true'
        ? true
        : process.env.SCOPED_COMPLETE === 'false'
          ? false
          : undefined,
    scopedHeldDates: (process.env.SCOPED_HELD_DATES ?? '')
      .split(',')
      .filter(Boolean),
    scopedGlobalsReason: process.env.SCOPED_GLOBALS_REASON ?? '',
    // #3491: holds that leave every date promoted. Unreadable = throw,
    // which files the crash alert below.
    revisionIndexesHeld: parseRevisionIndexHolds(
      readOptionalFile(process.env.REVISION_INDEXES_HELD_FILE)
    ),
    prodBehindMonthEnds: parseProdBehind(
      readOptionalFile(process.env.PROD_BEHIND_FILE)
    ),
  })

  log(
    `Decision — blocked=${result.blocked} gate=${result.gate} ` +
      `stagingAhead=${result.stagingAhead} changedDates=${result.changedDateCount}`
  )

  // Do the throw-prone work (body build + file write) BEFORE emitting any
  // output, so a failure here lands in the catch with no half-written outputs
  // to override — the crash handler then emits a clean blocked=true alert.
  if (result.blocked) {
    writeFileSync(BODY_FILE, buildPromotionHeldBody(result, { now, scope }))
    log('Promotion is HELD — alert body written.')
  } else {
    log('Promotion succeeded — any open promotion-held issue should close.')
  }

  emitOutput('blocked', String(result.blocked))
  emitOutput('promoted', String(result.promoted))
  emitOutput('gate', result.gate)
  emitOutput('staging_ahead', String(result.stagingAhead))
  if (result.blocked) {
    emitOutput('title', buildPromotionHeldTitle(result, scope))
    emitOutput('body_file', BODY_FILE)
  }
}

try {
  main()
} catch (err) {
  const message =
    err instanceof Error ? (err.stack ?? err.message) : String(err)
  log(`Unexpected error: ${message}`)
  // A monitor that can't read its own signal must ALERT, not pass silently
  // (Lesson 107). If the runner crashes we can't confirm the promotion
  // succeeded, so treat it as held and file an issue with a fallback body —
  // mirroring how the freshness runner surfaces its own crash as stale.
  try {
    writeFileSync(
      BODY_FILE,
      [
        '## 🚫 Promotion-held alert runner crashed',
        '',
        'The `scripts/promotion-alert.ts` runner threw before it could decide whether staging → production promotion succeeded. **Treat production as potentially stale** and check the run logs / step summary for the gate outcome.',
        '',
        '```',
        message,
        '```',
        '',
        '---',
        '_Filed by `.github/workflows/data-pipeline.yml` (#1073)._',
      ].join('\n')
    )
    emitOutput('body_file', BODY_FILE)
    emitOutput(
      'title',
      process.env.ALERT_SCOPE === 'report-sidecars'
        ? `${REPORT_SIDECARS_HELD_TITLE} — alert runner crashed (#2227)`
        : '🚫 Promotion-held alert runner crashed (#1073)'
    )
  } catch {
    // If even the fallback body can't be written, still flag blocked so the
    // workflow's create step surfaces *something* rather than going quiet.
  }
  emitOutput('blocked', 'true')
  emitOutput('promoted', 'false')
}

process.exit(0)
