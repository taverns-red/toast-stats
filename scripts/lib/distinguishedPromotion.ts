/**
 * The promotion path of the Distinguished correction (#3650). Every step is
 * bound to one reviewed dry-run report: the staging write recounts from the
 * raw CSVs and writes only what the report lists, and promotion goes ahead
 * only while staging and production are still what was reviewed. The
 * promoter and its gates are the daily's (distinguished-promotion.yml).
 * Pinned by distinguishedPromotion.test.ts.
 */

import { isDeepStrictEqual } from 'node:util'
import {
  assertWritable,
  runDistinguishedCorrection,
  type CorrectionIo,
  type DateReport,
  type Pending,
} from './distinguishedCorrection.js'
import { CORRECTION_DATES } from './distinguishedCorrectionDates.js'
import { fileDigest } from './distinguishedReview.js'
import { CONCURRENCY, assertStaging, find } from './distinguishedRead.js'
import { decodeStored, pool } from './locationRewrite.js'
import { PRODUCTION_BUCKET } from './operatorBucket.js'
import {
  parseRunManifest,
  runManifestPath,
  type RunManifestEntry,
} from './runManifest.js'
import {
  preservedWriteMetadata,
  type StoredObjectMeta,
} from './stripClubContact.js'

export const STAGE = 'correct-distinguished'
/** `gcsMedia.stripBucket`'s shape; generation '0' creates only. */
export type PromotionIo = CorrectionIo

const DATED = /^snapshots\/(\d{4}-\d{2}-\d{2})\//
const HEADERS = ['contentType', 'contentEncoding', 'cacheControl'] as const

const some = (names: readonly string[]): string =>
  names.length > 5
    ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`
    : names.join(', ')

interface Stored {
  meta: StoredObjectMeta
  stored: Buffer
  /** The bytes a reader of the object gets. */
  served: Buffer
}

async function get(io: PromotionIo, name: string): Promise<Stored> {
  const meta = await find(io, name)
  if (meta === null) throw new Error(`${io.bucket} has no ${name}`)
  const stored = await io.read(name, meta.generation)
  const decoded = decodeStored(stored)
  if (decoded === null) throw new Error(`${name}: cannot be decompressed`)
  return { meta, stored, served: decoded.data }
}

const sameHeaders = (a: StoredObjectMeta, b: StoredObjectMeta): boolean =>
  HEADERS.every(k => a[k] === b[k])

async function create(
  io: PromotionIo,
  name: string,
  text: string,
  contentType: string
): Promise<void> {
  await io.write(name, Buffer.from(text), { contentType }, '0')
}

export interface ReviewedReport {
  dates: DateReport[]
}

/**
 * The dry run's report, if its bytes hash to the reviewed value and it plans
 * exactly the listed dates with none refused.
 */
export function parseReviewedReport(
  bytes: Buffer,
  sha256: string,
  dates: readonly string[] = CORRECTION_DATES
): ReviewedReport {
  if (fileDigest(bytes) !== sha256) {
    throw new Error('the report does not have the reviewed sha256')
  }
  const report = JSON.parse(bytes.toString('utf-8')) as {
    dates?: DateReport[]
    failed?: boolean
    writeFailures?: unknown[]
  }
  const rows = report.dates ?? []
  if (
    !isDeepStrictEqual(
      rows.map(d => d.date),
      [...dates]
    )
  ) {
    throw new Error('the report does not cover exactly the listed dates')
  }
  if (
    report.failed !== false ||
    report.writeFailures?.length !== 0 ||
    rows.some(d => d.status !== 'planned' && d.status !== 'no-change')
  ) {
    throw new Error('the report has a refused or written date; not a dry run')
  }
  if (rows.some(d => d.status === 'planned' && !d.datedFiles)) {
    throw new Error('the report lists no file digests; run the dry run again')
  }
  return { dates: rows }
}

/** What the value gate is told to accept, and nothing else. */
export function reviewedValueChanges(report: ReviewedReport) {
  return report.dates.flatMap(({ date, valueDigest }) =>
    valueDigest && valueDigest.before !== valueDigest.after
      ? [{ date, ...valueDigest }]
      : []
  )
}

interface Reviewed {
  dated: Map<string, { before: string; after: string }>
  /** Rank history file to date to the digest of [before, after] point. */
  histories: Map<string, Map<string, string>>
}

function reviewedFiles(report: ReviewedReport): Reviewed {
  const out: Reviewed = { dated: new Map(), histories: new Map() }
  for (const row of report.dates) {
    for (const [name, digests] of Object.entries(row.datedFiles ?? {})) {
      out.dated.set(name, digests)
    }
    for (const [name, digest] of Object.entries(row.historyChanges ?? {})) {
      const dates = out.histories.get(name) ?? new Map<string, string>()
      out.histories.set(name, dates.set(row.date, digest))
    }
  }
  return out
}

export const manifestText = (entries: readonly RunManifestEntry[]): string =>
  entries.map(e => JSON.stringify(e)).join('\n') + '\n'

/** Production must hold what staging held, or promotion could not be checked. */
async function assertBaseline(
  staging: PromotionIo,
  prod: PromotionIo,
  files: readonly Pending[]
): Promise<void> {
  const differ: string[] = []
  await pool([...files], CONCURRENCY, async file => {
    const there = await get(prod, file.name)
    if (
      fileDigest(there.served) !== file.before ||
      !sameHeaders(there.meta, file.meta)
    ) {
      differ.push(file.name)
    }
  })
  if (differ.length > 0) {
    throw new Error(
      `production and staging already differ: ${some(differ.sort())}`
    )
  }
}

/**
 * Recount, check the plan is the reviewed one, record the run manifest, then
 * write. Returns the manifest.
 */
export async function writeReviewedCorrection(
  staging: PromotionIo,
  prod: PromotionIo,
  opts: {
    report: ReviewedReport
    runId: string
    log: (line: string) => void
  }
): Promise<RunManifestEntry[]> {
  assertStaging(staging)
  const dates = opts.report.dates.map(d => d.date)
  let manifest: RunManifestEntry[] = []
  const result = await runDistinguishedCorrection(staging, {
    dates,
    dryRun: false,
    log: opts.log,
    approve: async ({ result: planned, files }) => {
      // Through JSON, as the reviewed copy was.
      const now = JSON.parse(JSON.stringify(planned.dates)) as DateReport[]
      const moved = now
        .filter((d, i) => !isDeepStrictEqual(d, opts.report.dates[i]))
        .map(d => d.date)
      if (moved.length > 0) {
        throw new Error(
          `the recount no longer gives the reviewed report on ${some(moved)}; run the dry run again`
        )
      }
      for (const file of files) assertWritable(file.name, dates)
      await assertBaseline(staging, prod, files)
      manifest = files.map(file => ({
        path: file.name,
        sha256: file.after,
        date: DATED.exec(file.name)?.[1] ?? null,
        stage: STAGE,
      }))
      // Before the first object, so a stopped write can still be undone.
      await create(
        staging,
        runManifestPath(opts.runId),
        manifestText(manifest),
        'application/x-ndjson'
      )
    },
  })
  if (result.writeFailures.length > 0) {
    throw new Error(
      `the write stopped; run restore-staging for this run, then write again: ${some(result.writeFailures)}`
    )
  }
  return manifest
}

/** A write run's manifest, refused unless it names only correction files. */
export async function readRunManifest(
  staging: PromotionIo,
  runId: string,
  dates: readonly string[] = CORRECTION_DATES
): Promise<RunManifestEntry[]> {
  const { served } = await get(staging, runManifestPath(runId))
  const entries = parseRunManifest(served.toString('utf-8'))
  for (const e of entries) assertWritable(e.path, dates)
  if (
    new Set(entries.map(e => e.path)).size !== entries.length ||
    entries.some(e => e.stage !== STAGE)
  ) {
    throw new Error(`refused: run ${runId} is not a correction write`)
  }
  return entries
}

type History = Record<string, unknown> & {
  history: Array<Record<string, unknown> & { date: string }>
}

/** Staging differs from production in the reviewed points and nothing else. */
function onlyReviewedPoints(
  staged: History,
  published: History,
  reviewed: ReadonlyMap<string, string>
): boolean {
  const { history: next, ...restNext } = staged
  const { history: old, ...restOld } = published
  if (!isDeepStrictEqual(restNext, restOld) || next.length !== old.length) {
    return false
  }
  let seen = 0
  const same = old.every((point, i) => {
    const digest = reviewed.get(point.date)
    if (digest === undefined) return isDeepStrictEqual(point, next[i])
    seen++
    return fileDigest(JSON.stringify([point, next[i]])) === digest
  })
  return same && seen === reviewed.size
}

/** Stops unless staging is the reviewed result and production is untouched. */
export async function verifyStaged(
  staging: PromotionIo,
  prod: PromotionIo,
  report: ReviewedReport,
  manifest: readonly RunManifestEntry[],
  dates: readonly string[] = CORRECTION_DATES
): Promise<void> {
  const { dated, histories } = reviewedFiles(report)
  const expected = new Set([...dated.keys(), ...histories.keys()])
  const listed = new Set(manifest.map(e => e.path))
  const off = [
    ...[...expected].filter(p => !listed.has(p)),
    ...[...listed].filter(p => !expected.has(p)),
  ]
  if (off.length > 0) {
    throw new Error(`the manifest is not the reviewed files: ${some(off)}`)
  }
  const staged: string[] = []
  const published: string[] = []
  await pool([...manifest], CONCURRENCY, async ({ path, sha256 }) => {
    assertWritable(path, dates)
    const here = await get(staging, path)
    const there = await get(prod, path)
    if (!sameHeaders(here.meta, there.meta)) published.push(path)
    if (fileDigest(here.served) !== sha256) staged.push(path)
    const review = dated.get(path)
    if (review) {
      if (sha256 !== review.after) staged.push(path)
      if (fileDigest(there.served) !== review.before) published.push(path)
    } else if (
      !onlyReviewedPoints(
        JSON.parse(here.served.toString('utf-8')) as History,
        JSON.parse(there.served.toString('utf-8')) as History,
        histories.get(path)!
      )
    ) {
      staged.push(path)
    }
  })
  if (published.length > 0) {
    throw new Error(
      `production changed since the review: ${some(published.sort())}`
    )
  }
  if (staged.length > 0) {
    throw new Error(`staging is not as reviewed: ${some(staged.sort())}`)
  }
}

interface BackupIndex {
  writeRunId: string
  files: Array<{
    path: string
    generation: string
    sha256: string
    promotedSha256: string
  }>
}

const backupFolder = (runId: string, attempt: string): string =>
  runManifestPath(runId).replace('written.jsonl', `prod-backup-a${attempt}/`)

/**
 * Copy every production file the promotion will replace into staging's run
 * folder, the place the education rollup's removals use (#3350): the pipeline
 * identity can already write there. The index is written last.
 */
export async function backupProduction(
  staging: PromotionIo,
  prod: PromotionIo,
  manifest: readonly RunManifestEntry[],
  opts: { promoteRunId: string; attempt: string; writeRunId: string }
): Promise<void> {
  assertStaging(staging)
  const folder = backupFolder(opts.promoteRunId, opts.attempt)
  const files = await pool(
    [...manifest],
    CONCURRENCY,
    async ({ path, sha256 }) => {
      const there = await get(prod, path)
      const copy = `${folder}${path}`
      await staging.write(
        copy,
        there.stored,
        preservedWriteMetadata(there.meta),
        '0'
      )
      if (!(await get(staging, copy)).stored.equals(there.stored)) {
        throw new Error(`the backup of ${path} is not the production file`)
      }
      return {
        path,
        generation: there.meta.generation,
        sha256: fileDigest(there.served),
        promotedSha256: sha256,
      }
    }
  )
  const index: BackupIndex = { writeRunId: opts.writeRunId, files }
  await create(
    staging,
    `${folder}index.json`,
    JSON.stringify(index) + '\n',
    'application/json'
  )
}

/** The first attempt's backup: later ones may hold promoted files. */
async function readBackup(
  staging: PromotionIo,
  promoteRunId: string
): Promise<{ folder: string; index: BackupIndex }> {
  const run = runManifestPath(promoteRunId).replace('written.jsonl', '')
  const attempts = (await staging.list(`${run}prod-backup-a`))
    .map(o => /prod-backup-a(\d+)\/index\.json$/.exec(o.name)?.[1])
    .filter((n): n is string => n !== undefined)
    .sort((a, b) => Number(a) - Number(b))
  if (attempts.length === 0) {
    throw new Error(`run ${promoteRunId} has no complete backup`)
  }
  const folder = backupFolder(promoteRunId, attempts[0]!)
  const { served } = await get(staging, `${folder}index.json`)
  return { folder, index: JSON.parse(served.toString('utf-8')) as BackupIndex }
}

export async function assertProductionUnchanged(
  staging: PromotionIo,
  prod: PromotionIo,
  promoteRunId: string
): Promise<void> {
  const { index } = await readBackup(staging, promoteRunId)
  const moved: string[] = []
  await pool(index.files, CONCURRENCY, async ({ path, generation }) => {
    if ((await find(prod, path))?.generation !== generation) moved.push(path)
  })
  if (moved.length > 0) {
    throw new Error(
      `production changed since the backup: ${some(moved.sort())}`
    )
  }
}

/** The promoter's dry run must copy the manifest and do nothing else. */
export function assertPlanIsManifest(
  plan: string,
  manifest: readonly RunManifestEntry[],
  staging: string,
  prod: string
): void {
  const left = new Set(manifest.map(e => e.path))
  for (const line of plan.split('\n').filter(l => l !== '')) {
    const [kind, , from, to] = line.split('\t')
    if (kind !== 'copy') {
      throw new Error(`the promotion plan would not only copy: ${line}`)
    }
    const path = from!.slice(`gs://${staging}/`.length)
    if (
      from !== `gs://${staging}/${path}` ||
      to !== `gs://${prod}/${path}` ||
      !left.delete(path)
    ) {
      throw new Error(`the promotion plan is not the manifest: ${line}`)
    }
  }
  if (left.size > 0) {
    throw new Error(
      `the promotion plan leaves out part of the manifest: ${some([...left])}`
    )
  }
}

export async function verifyProduction(
  prod: PromotionIo,
  manifest: readonly RunManifestEntry[]
): Promise<void> {
  const wrong: string[] = []
  await pool([...manifest], CONCURRENCY, async ({ path, sha256 }) => {
    if (fileDigest((await get(prod, path)).served) !== sha256) wrong.push(path)
  })
  if (wrong.length > 0) {
    throw new Error(
      `production does not hold the promoted files: ${some(wrong.sort())}`
    )
  }
}

/** Copy production's stored bytes and headers over the staged files. */
async function copyFromProduction(
  staging: PromotionIo,
  prod: PromotionIo,
  paths: readonly string[]
): Promise<number> {
  assertStaging(staging)
  let written = 0
  await pool([...paths], CONCURRENCY, async path => {
    const there = await get(prod, path)
    const here = await get(staging, path)
    if (here.stored.equals(there.stored)) return
    await staging.write(
      path,
      there.stored,
      preservedWriteMetadata(there.meta),
      here.meta.generation
    )
    written++
  })
  return written
}

/**
 * Undo a write that was not promoted. Refused once production holds any of
 * it: copying that over staging would end the daily's hold on a mix, which
 * only restore-production undoes (distinguishedPromotion.test.ts).
 */
export async function restoreStaging(
  staging: PromotionIo,
  prod: PromotionIo,
  manifest: readonly RunManifestEntry[]
): Promise<{ written: number }> {
  const promoted: string[] = []
  await pool([...manifest], CONCURRENCY, async ({ path, sha256 }) => {
    if (fileDigest((await get(prod, path)).served) === sha256) {
      promoted.push(path)
    }
  })
  if (promoted.length > 0) {
    throw new Error(
      `production already holds ${promoted.length} of the written files (${some(promoted.sort())}): run restore-production with the promote run's id, not restore-staging`
    )
  }
  const paths = manifest.map(e => e.path)
  return { written: await copyFromProduction(staging, prod, paths) }
}

/**
 * Put production back from a promote run's backup, then staging. A file
 * something else has changed since is never overwritten: a rank history is
 * left (a daily rebuilds it from staging), and any other file stops the
 * restore before it starts. Running it again finishes a stopped restore.
 */
export async function restoreProduction(
  staging: PromotionIo,
  prod: PromotionIo,
  opts: { promoteRunId: string }
): Promise<{ restored: number; rebuiltSince: string[]; staged: number }> {
  if (prod.bucket !== PRODUCTION_BUCKET) {
    throw new Error(`restore-production writes ${PRODUCTION_BUCKET} only`)
  }
  const { folder, index } = await readBackup(staging, opts.promoteRunId)
  const rebuiltSince: string[] = []
  const foreign: string[] = []
  const todo: Array<{ path: string; generation: string; backup: Stored }> = []
  await pool(index.files, CONCURRENCY, async file => {
    assertWritable(file.path, CORRECTION_DATES)
    const there = await get(prod, file.path)
    const now = fileDigest(there.served)
    if (now === file.sha256) return
    if (now !== file.promotedSha256) {
      const list = DATED.test(file.path) ? foreign : rebuiltSince
      list.push(file.path)
      return
    }
    const backup = await get(staging, `${folder}${file.path}`)
    if (fileDigest(backup.served) !== file.sha256) {
      throw new Error(`the backup of ${file.path} is damaged`)
    }
    todo.push({
      path: file.path,
      generation: there.meta.generation,
      backup,
    })
  })
  if (foreign.length > 0) {
    throw new Error(
      `nothing restored: changed since the promotion by something else: ${some(foreign.sort())}`
    )
  }
  await pool(todo, CONCURRENCY, async ({ path, generation, backup }) => {
    await prod.write(
      path,
      backup.stored,
      preservedWriteMetadata(backup.meta),
      generation
    )
  })
  const paths = index.files.map(f => f.path)
  return {
    restored: todo.length,
    rebuiltSince: rebuiltSince.sort(),
    staged: await copyFromProduction(staging, prod, paths),
  }
}
