/**
 * Pre-promotion content gate — bucket I/O (#1715, plan S1-4).
 *
 * Lists the promoted prefixes, reads the planned sample and runs the pure
 * decision logic in ./promotionContentGate.js. Kept apart from the runner
 * (`scripts/promotion-content-gate.ts`) so it can be exercised end to end
 * against a fake bucket that reproduces what `@google-cloud/storage` really
 * returns — the runner's only job is to build the real buckets and emit.
 *
 * Nothing here writes to any bucket.
 */

import {
  DATES_PATH,
  LATEST_PATH,
  MANIFEST_GATED_PREFIXES,
  PROMOTED_PREFIXES,
  SNAPSHOT_INDEX_PATH,
  checkLatestAgreesWithIndex,
  checkRollupsMatchRankings,
  confirmedInDistrictFile,
  rankingsShowNoDistinguished,
  rankedDistrictIds,
  clubHistoryShardKeys,
  checkObject,
  decodeStoredObject,
  diffChangedObjects,
  evaluateContentGate,
  planContentChecks,
  planManifestChecks,
  type CheckContext,
  type CheckResult,
  type ContentGateResult,
  type GcsObjectMeta,
  type RetriesSpent,
  type StoredObject,
} from './promotionContentGate.js'
import type { RunManifestEntry } from './runManifest.js'

export const CONCURRENCY = 16
export const LIST_FIELDS =
  'items(name,size,crc32c,md5Hash,contentEncoding),nextPageToken'

/** The subset of `@google-cloud/storage`'s File the gate uses. */
export interface GateFile {
  download(opts: { decompress: false }): Promise<[Uint8Array]>
}

/** The subset of `@google-cloud/storage`'s Bucket the gate uses. */
export interface GateBucket {
  // The SDK's overloads resolve to `[items, nextQuery, apiResponse]`.
  getFiles(query: Record<string, unknown>): Promise<unknown[]>
  file(name: string): GateFile
}

export interface RetryOptions {
  /** Total tries per storage call, the first included. */
  attempts?: number
  /**
   * Retries the whole run may spend, across every call and both buckets.
   * Fixed when set; otherwise sized to the plan (sizeRetryBudget).
   */
  runRetryBudget?: number
  sleep?: (ms: number) => Promise<void>
}

export const DEFAULT_READ_ATTEMPTS = 3
/**
 * The storage client already retries underneath us, so each of our retries
 * multiplies its waits. The run-wide budget bounds how many retries we add
 * and, once spent, fails the next transient read with a reason that names
 * it. It does not bound a single call's own wait.
 * Covered by "a run-wide retry budget (#3269)" in promotionContentGateIo.test.ts.
 */
export const MIN_RUN_RETRY_BUDGET = 20
/** Share of the planned reads the budget may retry, so large plans scale. */
export const RUN_RETRY_SHARE = 0.05
const BACKOFF_BASE_MS = 1000

/** Retries for one gate run, shared by every retrying bucket in it. */
export interface RetryBudget {
  total: number
  left: number
  /** Set by an explicit runRetryBudget: sizeRetryBudget leaves it alone. */
  readonly fixed: boolean
}

export function retryBudget(total?: number): RetryBudget {
  const t = total ?? MIN_RUN_RETRY_BUDGET
  return { total: t, left: t, fixed: total !== undefined }
}

/**
 * Raise an unfixed budget to RUN_RETRY_SHARE of the planned reads, once the
 * plan is known. Listing retries already spent still count against it.
 */
export function sizeRetryBudget(budget: RetryBudget, plannedReads: number) {
  if (budget.fixed) return
  const total = Math.max(
    MIN_RUN_RETRY_BUDGET,
    Math.ceil(RUN_RETRY_SHARE * plannedReads)
  )
  if (total <= budget.total) return
  budget.left += total - budget.total
  budget.total = total
}

function spentOf(budget: RetryBudget): RetriesSpent {
  return { spent: budget.total - budget.left, budget: budget.total }
}

const TRANSIENT_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'EAI_AGAIN',
])
const TRANSIENT_MESSAGE =
  /timeout|timed out|socket hang up|rate limit|too many requests|unavailable|ECONNRESET|ETIMEDOUT/i

/** An HTTP status from a numeric code or a numeric string ('503'). */
function httpStatus(code: unknown): number | undefined {
  if (typeof code === 'number') return code
  if (typeof code === 'string' && /^\d{3}$/.test(code)) return Number(code)
  return undefined
}

/**
 * Retry a timeout, a dropped connection, or status 408, 429 or 5xx (number or
 * string); fail anything else, and decode or shape failures, on the first try.
 * Tests in promotionContentGateIo.test.ts: "retries a 503 but not a 403",
 * "reads string status codes and 408 (#3270)" and the two "does not retry"s.
 */
export function isTransientReadError(err: unknown): boolean {
  const e = (err ?? {}) as { code?: unknown; message?: unknown }
  const status = httpStatus(e.code)
  if (status !== undefined)
    return status === 408 || status === 429 || status >= 500
  if (typeof e.code === 'string' && TRANSIENT_CODES.has(e.code)) return true
  return typeof e.message === 'string' && TRANSIENT_MESSAGE.test(e.message)
}

async function withRetry<T>(
  fn: () => Promise<T>,
  { attempts = DEFAULT_READ_ATTEMPTS, sleep }: RetryOptions,
  budget: RetryBudget
): Promise<T> {
  const wait =
    sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn()
    } catch (err) {
      if (!isTransientReadError(err)) throw err
      const message = err instanceof Error ? err.message : String(err)
      if (attempt >= attempts) {
        throw new Error(`${message} (gave up after ${attempts} attempts)`, {
          cause: err,
        })
      }
      if (budget.left <= 0) {
        throw new Error(
          `${message} (not retried: the run's retry budget of ${budget.total} is spent)`,
          { cause: err }
        )
      }
      budget.left--
      await wait(BACKOFF_BASE_MS * 2 ** (attempt - 1))
    }
  }
}

/**
 * The same bucket, with every list and download retried on transient errors.
 * Pass one `budget` to every bucket in a run so they draw on the same retries.
 */
export function retryingBucket(
  bucket: GateBucket,
  opts: RetryOptions = {},
  budget: RetryBudget = retryBudget(opts.runRetryBudget)
): GateBucket {
  return {
    getFiles: query => withRetry(() => bucket.getFiles(query), opts, budget),
    file(name) {
      const file = bucket.file(name)
      return {
        download: o => withRetry(() => file.download(o), opts, budget),
      }
    },
  }
}

export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  )
  return out
}

const optString = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined

/**
 * One listed object → GcsObjectMeta, whichever shape the SDK handed back.
 * With `fields` set (as the gate always lists), @google-cloud/storage 8.2.0
 * returns the raw JSON-API item — `{ name, size, md5Hash, crc32c,
 * contentEncoding? }` — not a File, so there is no `.metadata`
 * (fixtures/gcs-get-files/with-fields.json). Without `fields` it is a File
 * whose values live under `.metadata`. Read the metadata object when present,
 * else the item itself; `size` is a decimal string, `contentEncoding` is
 * absent when unset. A nameless item throws (fail closed) rather than being
 * diffed as garbage.
 */
export function toMeta(f: unknown): GcsObjectMeta {
  const item = (f ?? {}) as Record<string, unknown>
  const wrapped = item.metadata
  const src =
    wrapped && typeof wrapped === 'object'
      ? (wrapped as Record<string, unknown>)
      : item
  const name = optString(item.name) ?? optString(src.name)
  if (!name) {
    throw new Error(
      `listed object has no name: ${JSON.stringify(f)?.slice(0, 120)}`
    )
  }
  const size =
    typeof src.size === 'string' || typeof src.size === 'number'
      ? src.size
      : undefined
  const meta: GcsObjectMeta = {
    name,
    size,
    crc32c: optString(src.crc32c),
    md5Hash: optString(src.md5Hash),
    contentEncoding: optString(src.contentEncoding),
  }
  // diffChangedObjects compares crc32c, else md5Hash, else size; with none
  // of them every object would look unchanged and the gate would pass empty.
  if (!meta.crc32c && !meta.md5Hash && meta.size === undefined) {
    throw new Error(`listed object ${name} has no crc32c, md5Hash or size`)
  }
  return meta
}

async function listItems(
  bucket: GateBucket,
  query: Record<string, unknown>
): Promise<unknown[]> {
  const [items] = await bucket.getFiles(query)
  return (items as unknown[]) ?? []
}

export async function listFlat(
  bucket: GateBucket,
  prefix: string
): Promise<GcsObjectMeta[]> {
  const files = await listItems(bucket, { prefix, fields: LIST_FIELDS })
  return files.map(toMeta)
}

/**
 * Read-only probe: list one prefix through the gate's own listing path
 * (same `fields`, same toMeta) and return what came back. Throws if the SDK
 * shape no longer converts, or if nothing was listed (nothing proven).
 */
export async function selfCheckListing(
  bucket: GateBucket,
  prefix: string
): Promise<{ count: number; sample: GcsObjectMeta }> {
  const listed = await listFlat(bucket, prefix)
  if (listed.length === 0) {
    throw new Error(`self-check listed no objects under ${prefix}`)
  }
  return {
    count: listed.length,
    sample: listed.find(o => o.contentEncoding) ?? listed[0]!,
  }
}

/** Immediate sub-prefixes ("directories") under `prefix`. */
export async function listSubPrefixes(
  bucket: GateBucket,
  prefix: string
): Promise<string[]> {
  const out: string[] = []
  let pageToken: string | undefined
  // Manual pagination: autoPaginate drops `prefixes` after page 1 (gcsHelpers).
  do {
    const [, , response] = await bucket.getFiles({
      prefix,
      delimiter: '/',
      maxResults: 1000,
      pageToken,
      autoPaginate: false,
    })
    const r = (response ?? {}) as {
      prefixes?: string[]
      nextPageToken?: string
    }
    out.push(...(r.prefixes ?? []))
    pageToken = r.nextPageToken
  } while (pageToken)
  return out
}

/**
 * Every object under the promoted prefixes. `snapshots/` is large, so it is
 * listed one date directory at a time, concurrently (plus its top level).
 */
export async function listPromoted(
  bucket: GateBucket
): Promise<GcsObjectMeta[]> {
  const parts = await mapLimit(PROMOTED_PREFIXES, CONCURRENCY, async prefix => {
    if (prefix !== 'snapshots/') return listFlat(bucket, prefix)
    const dirs = await listSubPrefixes(bucket, prefix)
    const top = await listItems(bucket, {
      prefix,
      delimiter: '/',
      fields: LIST_FIELDS,
    })
    const nested = await mapLimit(dirs, CONCURRENCY, d => listFlat(bucket, d))
    return [...top.map(toMeta), ...nested.flat()]
  })
  return parts.flat()
}

/**
 * The directories of the manifest's promoted objects, listed flat (#1767):
 * enough to know each object's encoding and whether staging has it.
 */
export async function listManifestDirs(
  bucket: GateBucket,
  manifest: readonly RunManifestEntry[]
): Promise<GcsObjectMeta[]> {
  const dirs = [
    ...new Set(
      manifest
        .map(e => e.path)
        .filter(p =>
          MANIFEST_GATED_PREFIXES.some(prefix => p.startsWith(prefix))
        )
        .map(p => p.slice(0, p.lastIndexOf('/') + 1))
    ),
  ].sort()
  const parts = await mapLimit(dirs, CONCURRENCY, d => listFlat(bucket, d))
  return parts.flat()
}

/** Stored bytes (no client-side decompression) + the served encoding. */
export async function readStored(
  bucket: GateBucket,
  name: string,
  contentEncoding: string | undefined
): Promise<StoredObject> {
  const [bytes] = await bucket.file(name).download({ decompress: false })
  return { bytes: new Uint8Array(bytes), contentEncoding }
}

async function readContext(
  staging: GateBucket,
  meta: Map<string, GcsObjectMeta>,
  prodNames: Iterable<string>
): Promise<{ ctx: CheckContext; latest: StoredObject | null }> {
  const read = async (path: string) =>
    meta.has(path)
      ? readStored(staging, path, meta.get(path)!.contentEncoding)
      : null
  const [latest, dates] = await Promise.all([
    read(LATEST_PATH),
    read(DATES_PATH),
  ])
  const l = latest ? decodeStoredObject(latest) : null
  const d = dates ? decodeStoredObject(dates) : null
  const latestDate = l?.ok
    ? (l.value as { latestSnapshotDate?: unknown }).latestSnapshotDate
    : null
  const dateList = d?.ok ? (d.value as { dates?: unknown }).dates : null
  return {
    latest,
    ctx: {
      latestSnapshotDate: typeof latestDate === 'string' ? latestDate : null,
      availableDates: Array.isArray(dateList)
        ? dateList.filter((x): x is string => typeof x === 'string')
        : [],
      clubHistoryShards: {
        staging: clubHistoryShardKeys(meta.keys()),
        prod: clubHistoryShardKeys(prodNames),
      },
    },
  }
}

/**
 * For rankings that show 0 everywhere: null when no ranked district's staged
 * club rows confirm one, else the reason to hold. A district whose rows cannot
 * be read holds, unless the date records it as failed. Undefined when the rule
 * does not apply (promotionContentGateConfirmedZero.test.ts).
 */
async function checkNoneConfirmed(
  staging: GateBucket,
  meta: Map<string, GcsObjectMeta>,
  date: string
): Promise<string | null | undefined> {
  const read = async (name: string) =>
    decodeStoredObject(
      await readStored(staging, name, meta.get(name)!.contentEncoding)
    )
  try {
    const rankings = await read(`snapshots/${date}/all-districts-rankings.json`)
    // Unreadable rankings are that file's own failure.
    if (!rankings.ok || !rankingsShowNoDistinguished(rankings.value)) {
      return undefined
    }
    const metadataPath = `snapshots/${date}/metadata.json`
    const metadata = meta.has(metadataPath) ? await read(metadataPath) : null
    const failed = metadata?.ok
      ? (metadata.value as { failedDistricts?: unknown }).failedDistricts
      : null
    const excused = new Set(Array.isArray(failed) ? failed.map(String) : [])

    const failures = await mapLimit(
      rankedDistrictIds(rankings.value),
      CONCURRENCY,
      async id => {
        const name = `snapshots/${date}/district_${id}.json`
        if (!meta.has(name)) {
          return excused.has(id)
            ? null
            : `cannot confirm the zero counts: ${name} is not in staging`
        }
        const file = await read(name)
        if (!file.ok) return `${name} cannot be read (${file.reason})`
        const confirmed = confirmedInDistrictFile(file.value, date)
        return confirmed > 0
          ? `every district shows 0 Distinguished clubs, but ${name} has ${confirmed} confirmed`
          : null
      }
    )
    return failures.find(f => f !== null) ?? null
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return `cannot confirm the zero counts: ${message}`
  }
}

/**
 * List, diff, plan, read and decide. Throws on listing errors.
 *
 * With `manifest` (the run manifest, #1762) every object the run wrote
 * under a promoted prefix is read and hash-checked; changed objects the run
 * did not write are still sampled (promotion copies whole prefixes until
 * #1763). Without it, the #1715 diff-and-sample plan.
 */
export async function runContentGate(
  stagingBucket: GateBucket,
  prodBucket: GateBucket,
  log: (msg: string) => void = () => {},
  opts: {
    random?: () => number
    manifest?: readonly RunManifestEntry[]
    /**
     * Read the manifest's objects and nothing else (#1767): the report
     * sidecar promotion, which runs after the run's own gate and promotes
     * only its manifest. Lists just the directories the manifest names.
     */
    manifestOnly?: boolean
    retry?: RetryOptions
    /**
     * Education rollup years being retired on purpose (#3314, #3337): the
     * index may drop these, and only these, from the years prod names.
     */
    retiredEducationProgramYears?: readonly string[]
  } = {}
): Promise<ContentGateResult> {
  if (opts.manifestOnly && !opts.manifest) {
    throw new Error('manifestOnly needs a run manifest')
  }
  const budget = retryBudget(opts.retry?.runRetryBudget)
  const staging = retryingBucket(stagingBucket, opts.retry, budget)
  const prod = retryingBucket(prodBucket, opts.retry, budget)
  const started = Date.now()
  // The full gate also lists the manifest's directories outside the
  // promoted prefixes (#2322). The planner reads every manifest object under
  // MANIFEST_GATED_PREFIXES (#2235), so a rebuild's education rollup must be
  // listed too, or each present object reads as missing from staging. Those
  // listings feed the object lookup only; the changed-object diff stays over
  // the promoted prefixes.
  const beyondPromoted = opts.manifestOnly
    ? []
    : (opts.manifest ?? []).filter(
        e => !PROMOTED_PREFIXES.some(prefix => e.path.startsWith(prefix))
      )
  const list = opts.manifestOnly
    ? (b: GateBucket) => listManifestDirs(b, opts.manifest!)
    : listPromoted
  const listBeyond = (b: GateBucket) =>
    beyondPromoted.length === 0
      ? Promise.resolve([])
      : listManifestDirs(b, beyondPromoted)
  const [stagingObjects, prodObjects, stagingBeyond, prodBeyond] =
    await Promise.all([
      list(staging),
      list(prod),
      listBeyond(staging),
      listBeyond(prod),
    ])
  log(
    `[content-gate] listed ${stagingObjects.length + stagingBeyond.length} staging / ` +
      `${prodObjects.length + prodBeyond.length} prod objects ` +
      `in ${Math.round((Date.now() - started) / 1000)}s`
  )

  const changed = opts.manifestOnly
    ? []
    : diffChangedObjects(stagingObjects, prodObjects)
  const plan = opts.manifest
    ? planManifestChecks(opts.manifest, changed, { random: opts.random })
    : {
        ...planContentChecks(changed, { random: opts.random }),
        manifestCount: 0,
      }
  sizeRetryBudget(budget, plan.checks.length)
  log(
    `[content-gate] ${plan.manifestCount} written by this run (all read); ` +
      `${plan.changedCount} changed; checking ${plan.checks.length} ` +
      `(${plan.sampledOut} outside the sample, ${plan.notJson} not JSON)`
  )

  const stagingMeta = new Map(
    [...stagingObjects, ...stagingBeyond].map(o => [o.name, o])
  )
  const prodMeta = new Map(
    [...prodObjects, ...prodBeyond].map(o => [o.name, o])
  )
  const context = await readContext(staging, stagingMeta, prodMeta.keys())
  const { latest } = context
  const retired = opts.retiredEducationProgramYears ?? []
  const ctx: CheckContext = {
    ...context.ctx,
    retiredEducationProgramYears: retired,
  }
  if (retired.length > 0) {
    log(
      `[content-gate] retiring education program year(s) ${retired.join(', ')}: the rollup index may drop them`
    )
  }

  const results: CheckResult[] = await mapLimit(
    plan.checks,
    CONCURRENCY,
    async check => {
      if (check.expectedSha256 !== undefined && !stagingMeta.has(check.path)) {
        return {
          path: check.path,
          kind: check.kind,
          failure: 'listed in the run manifest but missing from staging',
        }
      }
      try {
        const object = await readStored(
          staging,
          check.path,
          stagingMeta.get(check.path)?.contentEncoding
        )
        const prodObject =
          check.compareWithProd && prodMeta.has(check.path)
            ? await readStored(
                prod,
                check.path,
                prodMeta.get(check.path)!.contentEncoding
              )
            : null
        return {
          path: check.path,
          kind: check.kind,
          failure: checkObject(check, object, prodObject, ctx),
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        return {
          path: check.path,
          kind: check.kind,
          failure: `read failed: ${message}`,
        }
      }
    }
  )

  if (plan.crossCheckLatest) {
    const index = stagingMeta.has(SNAPSHOT_INDEX_PATH)
      ? await readStored(
          staging,
          SNAPSHOT_INDEX_PATH,
          stagingMeta.get(SNAPSHOT_INDEX_PATH)!.contentEncoding
        )
      : null
    results.push({
      path: `${LATEST_PATH} ↔ ${SNAPSHOT_INDEX_PATH}`,
      kind: 'cross-check',
      failure:
        latest && index
          ? checkLatestAgreesWithIndex(latest, index)
          : 'latest manifest or snapshot index is missing from staging',
    })
  }

  // Region rollups against the same date's rankings (#2563). Either file
  // changing puts the pair under check; a date staging holds only one of
  // them for is left to that file's own checks.
  const pairDates = new Set<string>()
  for (const name of [
    ...plan.checks.map(c => c.path),
    ...changed.map(o => o.name),
  ]) {
    const m =
      /^snapshots\/([^/]+)\/(?:region-rollups|all-districts-rankings)\.json$/.exec(
        name
      )
    if (m) pairDates.add(m[1]!)
  }
  for (const date of [...pairDates].sort()) {
    const rollupsPath = `snapshots/${date}/region-rollups.json`
    const rankingsPath = `snapshots/${date}/all-districts-rankings.json`
    if (!stagingMeta.has(rankingsPath) || !stagingMeta.has(rollupsPath)) {
      continue
    }
    const pair = `${rollupsPath} ↔ ${rankingsPath}`
    try {
      const [rollups, rankings] = await Promise.all(
        [rollupsPath, rankingsPath].map(async name =>
          decodeStoredObject(
            await readStored(
              staging,
              name,
              stagingMeta.get(name)!.contentEncoding
            )
          )
        )
      )
      // An unreadable rollups file is that file's own failure; unreadable
      // rankings cannot vouch for the counts, so the pair fails closed.
      let failure: string | null = null
      if (rollups!.ok) {
        failure = rankings!.ok
          ? checkRollupsMatchRankings(rollups!.value, rankings!.value)
          : `the rankings cannot be read (${rankings!.reason})`
      }
      results.push({ path: pair, kind: 'cross-check', failure })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      results.push({
        path: pair,
        kind: 'cross-check',
        failure: `read failed: ${message}`,
      })
    }
  }

  // An all-zero rankings file against the same date's club rows
  // (promotionContentGateConfirmedZero.test.ts). Early in a program year all
  // zeros is right, so the clubs decide. Unreadable club rows hold the date.
  // Only rankings that differ or that the run wrote: another file changing on
  // an old all-zero date must not hold the daily.
  const written = new Set([
    ...changed.map(o => o.name),
    ...(opts.manifest ?? []).map(e => e.path),
  ])
  for (const date of [...pairDates].sort()) {
    const rankingsPath = `snapshots/${date}/all-districts-rankings.json`
    if (!written.has(rankingsPath) || !stagingMeta.has(rankingsPath)) continue
    const failure = await checkNoneConfirmed(staging, stagingMeta, date)
    if (failure !== undefined) {
      results.push({
        path: `${rankingsPath} ↔ district club rows`,
        kind: 'cross-check',
        failure,
      })
    }
  }

  const retries = spentOf(budget)
  log(
    `[content-gate] storage retries: ${retries.spent} of ${retries.budget} spent`
  )
  return evaluateContentGate({
    changedCount: plan.changedCount,
    results,
    notJson: plan.notJson,
    sampledOut: plan.sampledOut,
    manifestCount: plan.manifestCount,
    retiredEducationProgramYears: retired,
    retries,
  })
}
