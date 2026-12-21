/**
 * #3460: blank club `location` text in past published files.
 *
 * Clubs type a contact person into TI's free-text Location, and files
 * published before #3471 carry it. The census (#3508, comment 7505829492)
 * found it in four families, all under `snapshots/<date>/`:
 *   district_<id>.json                      data.clubs[].location
 *   analytics/district_<id>_analytics.json  data.allClubs[].location
 *   revisions/<asOf>/district_<id>.json     data.clubs[].location
 *   district_<id>_reports.json              sections.*.records[].location
 *
 * The rule per family follows the contracts (ADR 0019):
 * - district, analytics and revisions files lose the key. It is optional in
 *   the snapshot schema (`location?: string`, kept until the contract step)
 *   and in analytics-core's ClubTrend, and every reader accepts it missing.
 *   This is the shape #3471 writes today.
 * - reports files keep the key as '': the reports contract requires it
 *   (#2097), so deleting it would break the previous release.
 *
 * Only `location` changes. The JSON is re-serialized only when one of the
 * pipeline's formats (compact, 2 or 4 spaces, with or without a trailing
 * newline) reproduces the original exactly, so every other byte stays; the
 * gzip layer count and level, the headers and the custom metadata are kept.
 * The embedded `metadata.checksum` fields are left as they are, as in the
 * contact strip (#2026): they describe the writer's output, and no reader
 * checks them against the served bytes.
 *
 * Per object, a real run:
 *   1. reads the listed generation and checks its md5;
 *   2. backs it up with a server-side copy to
 *      gs://toast-stats-backups-ca/location-3460-<stamp>/prod/<path>, create
 *      only (ifGenerationMatch=0, the grant allows nothing else), verified by
 *      the copy's own md5 and crc32c, never by reading it back;
 *   3. writes the new bytes with ifGenerationMatch = the backed-up
 *      generation. A changed generation is counted, never retried.
 * A dry run does steps 1 and the rewrite in memory, and writes nothing.
 *
 * Staging (#3529) runs the same steps without step 2: prod's backup already
 * holds the originals and staging is derived. runRewrite refuses a run
 * without a backup on any other bucket.
 *
 * Nothing here logs or returns a value: rows hold paths, generations,
 * counts and reason codes built in this file. Errors are reduced to a
 * numeric HTTP status, because a parser's or server's message can quote the
 * object text.
 */

import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import {
  DistrictReportsDatasetSchema,
  PerDistrictDataSchema,
} from '@taverns-red/shared-contracts'
import {
  GzipLayerError,
  peelGzipLayers,
} from '../../packages/collector-cli/src/utils/gzipLayers.js'
import {
  countKeys,
  familyOf,
  snapshotDateOf,
  type CensusSummary,
} from './locationCensus.js'
import {
  detectJsonFormat,
  gzipLevel,
  preservedWriteMetadata,
  serialize,
  type StoredObjectMeta,
  type WriteMetadata,
} from './stripClubContact.js'

export const PROD_BUCKET = 'toast-stats-data-ca'
export const BACKUP_BUCKET = 'toast-stats-backups-ca'
/** The backup grant admits only object names starting with this. */
export const BACKUP_PREFIX = 'location-3460-'
/** What the operator types to let a dispatch write. */
export const CONFIRM_PHRASE = 'blank location in prod'
/** Staging is served at cdn-staging.taverns.red (#3529). */
export const STAGING_BUCKET = 'toast-stats-data-staging'
export const STAGING_CONFIRM_PHRASE = 'blank location in staging'

export const FAMILIES = [
  'district',
  'analytics',
  'revisions',
  'reports',
] as const
export type RewriteFamily = (typeof FAMILIES)[number]
/** Which rows carry `location`, and what happens to it. */
export type RowKind = 'district' | 'analytics' | 'reports'

export type SkipReason =
  | 'gzip-error'
  | 'not-json'
  | 'format-not-reproducible'
  | 'location-outside-known-rows'
  | 'schema-regression'
  | 'post-check-failed'

export type RewriteOutcome =
  | { kind: 'clean' }
  | { kind: 'skip'; reason: SkipReason }
  | { kind: 'rewrite'; bytes: Buffer; values: number; gzipLayers: number }

/** The bucket operations the rewrite needs. */
export interface RewriteIo {
  /**
   * The bucket this io reads and writes. runRewrite's no-backup guard reads
   * this, never a label, so the guard checks the bucket actually written.
   * Prod when absent.
   */
  readonly bucket?: string
  /** Every object under `prefix`, with generation, md5, crc32c and headers. */
  list(prefix: string): Promise<StoredObjectMeta[]>
  /** The stored bytes (gzip layer intact) of that exact generation. */
  read(name: string, generation: string): Promise<Buffer>
  /**
   * Server-side copy of that generation to the backup bucket, failing if
   * `backupName` exists. Returns the copy's metadata from the response.
   */
  backup(
    name: string,
    generation: string,
    backupName: string
  ): Promise<StoredObjectMeta>
  /** Replace the object only if its live generation is `ifGenerationMatch`. */
  write(
    name: string,
    bytes: Buffer,
    metadata: WriteMetadata,
    ifGenerationMatch: string
  ): Promise<StoredObjectMeta>
}

export interface RewriteOptions {
  /** Inclusive snapshot-date bounds, or null for open. */
  from: string | null
  to: string | null
  families: readonly RewriteFamily[]
  dryRun: boolean
  /** UTC stamp `YYYYMMDDTHHMMSSZ` for the backup prefix; required to write. */
  backupStamp: string | null
  /** Expected bucket; must match the io's when given. */
  bucket?: string
  /** False skips the backup; allowed only on staging (#3529). */
  backup?: boolean
  concurrency?: number
  log: (line: string) => void
}

export type RowAction =
  | 'clean'
  | 'planned'
  | 'rewritten'
  | 'skipped'
  | 'backup-failed'
  | 'precondition-failed'
  | 'error'

export interface RewriteRow {
  path: string
  family: RewriteFamily
  action: RowAction
  /** A code built here; never a message from elsewhere. */
  reason: string
  /** Location values removed or blanked (non-empty before). */
  values: number
  /** Stored size of the original, for objects that change. */
  bytes: number
  oldGeneration: string
  newGeneration: string
  backupObject: string
}

export interface FamilySummary {
  objects: number
  clean: number
  planned: number
  rewritten: number
  skipped: number
  backupFailed: number
  preconditionFailed: number
  errors: number
  values: number
  bytes: number
  /** Distinct snapshot dates with an object that changes (or would). */
  dates: number
  firstDate: string | null
  lastDate: string | null
  skippedByReason: Record<string, number>
}

export interface RewriteSummary {
  bucket: string
  dryRun: boolean
  from: string | null
  to: string | null
  families: RewriteFamily[]
  backupPrefix: string | null
  objectsInScope: number
  byFamily: Record<string, FamilySummary>
  total: FamilySummary
}

export interface RewriteResult {
  rows: RewriteRow[]
  summary: RewriteSummary
  markdown: string
  objectsCsv: string
}

// ── Families and inputs ──────────────────────────────────────────────────

const CENSUS_FAMILY: Record<string, { family: RewriteFamily; kind: RowKind }> =
  {
    'snapshot:district': { family: 'district', kind: 'district' },
    'snapshot:analytics': { family: 'analytics', kind: 'analytics' },
    'snapshot:reports': { family: 'reports', kind: 'reports' },
    'revisions:district': { family: 'revisions', kind: 'district' },
    'revisions:analytics': { family: 'revisions', kind: 'analytics' },
    'revisions:reports': { family: 'revisions', kind: 'reports' },
  }

/** The family and row rule of an object, or null when out of scope. */
export function rewriteFamilyOf(
  name: string
): { family: RewriteFamily; kind: RowKind } | null {
  const census = familyOf(name, 'targeted')
  return census === null ? null : (CENSUS_FAMILY[census] ?? null)
}

const STAMP = /^\d{8}T\d{6}Z$/

/** `location-3460-<stamp>/prod/<object path>`. */
export function backupObjectName(stamp: string, name: string): string {
  if (!STAMP.test(stamp)) {
    throw new Error('backup stamp must be YYYYMMDDTHHMMSSZ (UTC)')
  }
  return `${BACKUP_PREFIX}${stamp}/prod/${name}`
}

/** `all`, or a comma-separated list of families. */
export function parseFamilies(input: string): RewriteFamily[] {
  const trimmed = input.trim()
  if (trimmed === 'all') return [...FAMILIES]
  const parts = [...new Set(trimmed.split(/[\s,]+/).filter(Boolean))]
  if (parts.length === 0) throw new Error('no families given')
  for (const p of parts) {
    if (!(FAMILIES as readonly string[]).includes(p)) {
      throw new Error(
        'families must be all or district, analytics, revisions, reports'
      )
    }
  }
  return parts as RewriteFamily[]
}

// ── One object ───────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const own = (o: object, k: string): boolean => Object.hasOwn(o, k)

/** The club rows of an object, by rule. */
function rowLists(value: unknown, kind: RowKind): unknown[][] {
  if (!isRecord(value)) return []
  if (kind === 'reports') {
    const sections = value['sections']
    if (!isRecord(sections)) return []
    return Object.values(sections)
      .map(s => (isRecord(s) ? s['records'] : undefined))
      .filter((r): r is unknown[] => Array.isArray(r))
  }
  const data = value['data']
  if (!isRecord(data)) return []
  const rows = data[kind === 'district' ? 'clubs' : 'allClubs']
  return Array.isArray(rows) ? [rows] : []
}

/** Known-row location values that are not ''. */
function pendingValues(value: unknown, kind: RowKind): number {
  let n = 0
  for (const rows of rowLists(value, kind)) {
    for (const r of rows) {
      if (isRecord(r) && own(r, 'location') && r['location'] !== '') n++
    }
  }
  return n
}

/** A row with `location` removed or set to '', key order kept. */
function fixRow(row: Record<string, unknown>, kind: RowKind): unknown {
  const entries: Array<[string, unknown]> = []
  for (const [k, v] of Object.entries(row)) {
    if (k !== 'location') entries.push([k, v])
    else if (kind === 'reports') entries.push([k, ''])
  }
  // fromEntries defines own properties, so a `__proto__` key stays data.
  return Object.fromEntries(entries)
}

/** Rebuild `obj` with `key` replaced, key order kept. */
const withKey = (
  obj: Record<string, unknown>,
  key: string,
  value: unknown
): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(obj).map(([k, v]) => [k, k === key ? value : v])
  )

const fixRows = (rows: unknown[], kind: RowKind): unknown[] =>
  rows.map(r => (isRecord(r) && own(r, 'location') ? fixRow(r, kind) : r))

/** A copy of `value` with every known-row location fixed. */
function fixLocations(value: unknown, kind: RowKind): unknown {
  if (!isRecord(value)) return value
  if (kind === 'reports') {
    const sections = value['sections']
    if (!isRecord(sections)) return value
    const next = Object.fromEntries(
      Object.entries(sections).map(([name, s]) => {
        if (!isRecord(s) || !Array.isArray(s['records'])) return [name, s]
        return [name, withKey(s, 'records', fixRows(s['records'], kind))]
      })
    )
    return withKey(value, 'sections', next)
  }
  const data = value['data']
  if (!isRecord(data)) return value
  const key = kind === 'district' ? 'clubs' : 'allClubs'
  const rows = data[key]
  if (!Array.isArray(rows)) return value
  return withKey(value, 'data', withKey(data, key, fixRows(rows, kind)))
}

interface Issue {
  path: ReadonlyArray<PropertyKey>
  code: string
}
type ParseResult =
  { success: true } | { success: false; error: { issues: Issue[] } }

const SCHEMAS: Partial<
  Record<RowKind, { safeParse(v: unknown): ParseResult }>
> = {
  district: PerDistrictDataSchema,
  reports: DistrictReportsDatasetSchema,
  // analytics: no shared-contracts schema; location is optional in
  // analytics-core's ClubTrend.
}

const issueKeys = (r: ParseResult): Set<string> =>
  new Set(
    r.success
      ? []
      : r.error.issues.map(i => `${i.path.map(String).join('.')}|${i.code}`)
  )

/** Issues the rewrite has that the original did not (#2097). */
function newSchemaIssues(
  kind: RowKind,
  before: unknown,
  after: unknown
): number {
  const schema = SCHEMAS[kind]
  if (!schema) return 0
  const old = issueKeys(schema.safeParse(before))
  return [...issueKeys(schema.safeParse(after))].filter(k => !old.has(k)).length
}

type Decoded = { text: string; data: Buffer; layers: number } | null

export function decodeStored(stored: Buffer): Decoded {
  try {
    const { data, layers } = peelGzipLayers(stored)
    return { text: data.toString('utf-8'), data, layers }
  } catch (err) {
    if (err instanceof GzipLayerError) return null
    throw err
  }
}

function parse(text: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    // The parser's message quotes the input; it is dropped here.
    return { ok: false }
  }
}

/**
 * Blank the location text of one object's stored bytes. Clean when no
 * location text is left anywhere in it; otherwise new stored bytes in the
 * same format and gzip layers, post-checked, or a reason to leave it alone.
 */
export function rewriteLocation(stored: Buffer, kind: RowKind): RewriteOutcome {
  const decoded = decodeStored(stored)
  if (decoded === null) return { kind: 'skip', reason: 'gzip-error' }
  const parsed = parse(decoded.text)
  if (!parsed.ok) return { kind: 'skip', reason: 'not-json' }
  const value = parsed.value
  const values = pendingValues(value, kind)
  if (values === 0 && countKeys(value).locationNonEmpty === 0) {
    return { kind: 'clean' }
  }
  const format = detectJsonFormat(decoded.data)
  if (format === null)
    return { kind: 'skip', reason: 'format-not-reproducible' }
  const fixed = fixLocations(value, kind)
  if (countKeys(fixed).locationNonEmpty !== 0) {
    return { kind: 'skip', reason: 'location-outside-known-rows' }
  }
  if (newSchemaIssues(kind, value, fixed) > 0) {
    return { kind: 'skip', reason: 'schema-regression' }
  }
  const level = gzipLevel(stored)
  let bytes = Buffer.from(serialize(fixed, format), 'utf-8')
  for (let i = 0; i < decoded.layers; i++) bytes = gzipSync(bytes, { level })

  const check = decodeStored(bytes)
  const reparsed = check === null ? null : parse(check.text)
  if (
    check === null ||
    reparsed === null ||
    !reparsed.ok ||
    check.layers !== decoded.layers ||
    pendingValues(reparsed.value, kind) !== 0 ||
    countKeys(reparsed.value).locationNonEmpty !== 0
  ) {
    return { kind: 'skip', reason: 'post-check-failed' }
  }
  return { kind: 'rewrite', bytes, values, gzipLayers: decoded.layers }
}

// ── The run ──────────────────────────────────────────────────────────────

export const md5 = (bytes: Buffer): string =>
  createHash('md5').update(bytes).digest('base64')

/** A numeric HTTP status from an SDK or gaxios error, if it has one. */
export function httpStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null
  const e = err as { code?: unknown; status?: unknown; response?: unknown }
  if (typeof e.code === 'number') return e.code
  if (typeof e.status === 'number') return e.status
  const r = e.response as { status?: unknown } | undefined
  return typeof r?.status === 'number' ? r.status : null
}

/** A reason code that holds no object text. */
export const failure = (step: string, err: unknown): string => {
  const status = httpStatus(err)
  return status === null ? `${step}-failed` : `${step}-http-${status}`
}

const HEADER_KEYS = [
  'contentType',
  'contentEncoding',
  'cacheControl',
  'contentDisposition',
  'contentLanguage',
] as const

export const sameMetadata = (
  a: WriteMetadata,
  b: StoredObjectMeta
): boolean => {
  for (const k of HEADER_KEYS) if (a[k] !== b[k]) return false
  const x = a.metadata ?? {}
  const y = b.metadata ?? {}
  const keys = new Set([...Object.keys(x), ...Object.keys(y)])
  for (const k of keys) if (x[k] !== y[k]) return false
  return true
}

/** The backup copy holds the bytes we read, by its own reported hashes. */
export function backupMatches(
  source: StoredObjectMeta,
  readMd5: string,
  copy: StoredObjectMeta
): boolean {
  if (copy.md5Hash === undefined && copy.crc32c === undefined) return false
  if (copy.md5Hash !== undefined) {
    if (copy.md5Hash !== readMd5) return false
    if (source.md5Hash !== undefined && copy.md5Hash !== source.md5Hash)
      return false
  }
  if (
    source.crc32c !== undefined &&
    (copy.crc32c === undefined || copy.crc32c !== source.crc32c)
  )
    return false
  if (source.size !== undefined && copy.size !== undefined) {
    if (source.size !== copy.size) return false
  }
  return true
}

async function rewriteOne(
  io: RewriteIo,
  meta: StoredObjectMeta,
  family: RewriteFamily,
  kind: RowKind,
  opts: RewriteOptions
): Promise<RewriteRow> {
  const row: RewriteRow = {
    path: meta.name,
    family,
    action: 'error',
    reason: '',
    values: 0,
    bytes: 0,
    oldGeneration: meta.generation,
    newGeneration: '',
    backupObject: '',
  }
  let original: Buffer
  try {
    original = await io.read(meta.name, meta.generation)
  } catch (err) {
    row.reason = failure('read', err)
    return row
  }
  const readMd5 = md5(original)
  if (meta.md5Hash !== undefined && readMd5 !== meta.md5Hash) {
    row.reason = 'read-md5-mismatch'
    return row
  }
  const outcome = rewriteLocation(original, kind)
  if (outcome.kind === 'clean') {
    row.action = 'clean'
    return row
  }
  if (outcome.kind === 'skip') {
    row.action = 'skipped'
    row.reason = outcome.reason
    return row
  }
  row.values = outcome.values
  row.bytes = Number(meta.size ?? original.length)
  if (opts.dryRun) {
    row.action = 'planned'
    return row
  }

  // 1. Back up, create only, and verify by the copy's own hashes. Staging
  //    skips this; runRewrite allows that on staging only (#3529).
  if (opts.backup !== false) {
    const backupName = backupObjectName(opts.backupStamp!, meta.name)
    row.backupObject = backupName
    let copy: StoredObjectMeta
    try {
      copy = await io.backup(meta.name, meta.generation, backupName)
    } catch (err) {
      row.action = 'backup-failed'
      row.reason =
        httpStatus(err) === 412 ? 'backup-exists' : failure('backup', err)
      return row
    }
    if (!backupMatches(meta, readMd5, copy)) {
      row.action = 'backup-failed'
      row.reason = 'backup-hash-mismatch'
      return row
    }
  }

  // 2. Rewrite, conditional on the generation that was backed up.
  const wanted = preservedWriteMetadata(meta)
  let written: StoredObjectMeta
  try {
    written = await io.write(meta.name, outcome.bytes, wanted, meta.generation)
  } catch (err) {
    if (httpStatus(err) === 412) {
      row.action = 'precondition-failed'
      row.reason = 'generation-changed'
    } else {
      row.reason = failure('write', err)
    }
    return row
  }
  row.newGeneration = written.generation
  if (!sameMetadata(wanted, written)) {
    row.reason = 'written-metadata-differs'
    return row
  }
  if (written.md5Hash !== undefined && written.md5Hash !== md5(outcome.bytes)) {
    row.reason = 'written-md5-differs'
    return row
  }
  row.action = 'rewritten'
  return row
}

/** Run `fn` over `items` with at most `limit` in flight, results in order. */
export async function pool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker)
  )
  return out
}

const emptyFamily = (): FamilySummary => ({
  objects: 0,
  clean: 0,
  planned: 0,
  rewritten: 0,
  skipped: 0,
  backupFailed: 0,
  preconditionFailed: 0,
  errors: 0,
  values: 0,
  bytes: 0,
  dates: 0,
  firstDate: null,
  lastDate: null,
  skippedByReason: {},
})

function summarize(rows: readonly RewriteRow[]): FamilySummary {
  const s = emptyFamily()
  const dates = new Set<string>()
  for (const r of rows) {
    s.objects++
    if (r.action === 'clean') s.clean++
    else if (r.action === 'planned') s.planned++
    else if (r.action === 'rewritten') s.rewritten++
    else if (r.action === 'skipped') {
      s.skipped++
      s.skippedByReason[r.reason] = (s.skippedByReason[r.reason] ?? 0) + 1
    } else if (r.action === 'backup-failed') s.backupFailed++
    else if (r.action === 'precondition-failed') s.preconditionFailed++
    else s.errors++
    if (r.action === 'planned' || r.action === 'rewritten') {
      s.values += r.values
      s.bytes += r.bytes
      dates.add(snapshotDateOf(r.path))
    }
  }
  const sorted = [...dates].sort()
  s.dates = sorted.length
  s.firstDate = sorted[0] ?? null
  s.lastDate = sorted.at(-1) ?? null
  return s
}

/**
 * Blank location text in every in-scope object. An object's failure is a
 * row, not a throw; rows come back sorted by path.
 */
export async function runRewrite(
  io: RewriteIo,
  opts: RewriteOptions
): Promise<RewriteResult> {
  const bucket = io.bucket ?? PROD_BUCKET
  if (opts.bucket !== undefined && opts.bucket !== bucket) {
    throw new Error('the io bucket does not match the expected bucket')
  }
  const backup = opts.backup !== false
  // Staging only: prod's backup holds the originals (#3529). Checked on
  // the io's own bucket, for dry runs too.
  if (!backup && bucket !== STAGING_BUCKET) {
    throw new Error('only the staging bucket may run without a backup')
  }
  if (!opts.dryRun && backup) {
    if (opts.backupStamp === null || !STAMP.test(opts.backupStamp)) {
      throw new Error('a writing run needs a backup stamp YYYYMMDDTHHMMSSZ')
    }
  }
  const prefix =
    opts.from !== null && opts.from === opts.to
      ? `snapshots/${opts.from}/`
      : 'snapshots/'
  opts.log(
    `[location-rewrite] ${opts.dryRun ? 'dry run' : 'WRITING RUN'} on gs://${bucket}, ` +
      `dates ${opts.from ?? 'start'} to ${opts.to ?? 'end'}, families ${opts.families.join(',')}`
  )
  const listed = await io.list(prefix)
  const scoped: Array<{
    meta: StoredObjectMeta
    family: RewriteFamily
    kind: RowKind
  }> = []
  for (const meta of listed) {
    const f = rewriteFamilyOf(meta.name)
    if (f === null || !opts.families.includes(f.family)) continue
    const date = snapshotDateOf(meta.name)
    if (opts.from !== null && date < opts.from) continue
    if (opts.to !== null && date > opts.to) continue
    scoped.push({ meta, ...f })
  }
  scoped.sort((a, b) =>
    a.meta.name < b.meta.name ? -1 : a.meta.name > b.meta.name ? 1 : 0
  )
  opts.log(`[location-rewrite] ${scoped.length} objects in scope`)

  let done = 0
  const rows = await pool(scoped, opts.concurrency ?? 16, async s => {
    const row = await rewriteOne(io, s.meta, s.family, s.kind, opts)
    if (row.action !== 'clean' && row.action !== 'planned') {
      opts.log(
        `[location-rewrite] ${row.action} ${row.path}${row.reason ? ` (${row.reason})` : ''}`
      )
    }
    if (++done % 1000 === 0) {
      opts.log(`[location-rewrite] ${done}/${scoped.length}`)
    }
    return row
  })

  const byFamily: Record<string, FamilySummary> = {}
  for (const family of FAMILIES) {
    const fr = rows.filter(r => r.family === family)
    if (fr.length > 0) byFamily[family] = summarize(fr)
  }
  const summary: RewriteSummary = {
    bucket,
    dryRun: opts.dryRun,
    from: opts.from,
    to: opts.to,
    families: [...opts.families],
    backupPrefix:
      opts.dryRun || !backup
        ? null
        : `${BACKUP_PREFIX}${opts.backupStamp}/prod/`,
    objectsInScope: scoped.length,
    byFamily,
    total: summarize(rows),
  }
  const t = summary.total
  opts.log(
    `[location-rewrite] done: ${t.planned} planned, ${t.rewritten} rewritten, ` +
      `${t.clean} clean, ${t.skipped} skipped, ${t.backupFailed} backup failed, ` +
      `${t.preconditionFailed} generation changed, ${t.errors} errors`
  )
  return {
    rows,
    summary,
    markdown: renderMarkdown(summary),
    objectsCsv: renderCsv(rows),
  }
}

/** Objects that change (or would), and every object that did not finish. */
function renderCsv(rows: readonly RewriteRow[]): string {
  const lines = [
    'path,family,action,reason,values,bytes,oldGeneration,newGeneration,backupObject',
  ]
  for (const r of rows) {
    if (r.action === 'clean') continue
    lines.push(
      [
        r.path,
        r.family,
        r.action,
        r.reason,
        r.values,
        r.bytes,
        r.oldGeneration,
        r.newGeneration,
        r.backupObject,
      ].join(',')
    )
  }
  return lines.join('\n') + '\n'
}

/** The step summary: counts per family, never a value. */
export function renderMarkdown(s: RewriteSummary): string {
  const lines = [
    `## Location rewrite (#3460): ${s.dryRun ? 'dry run, nothing written' : 'writing run'}`,
    '',
    `Bucket \`${s.bucket}\`, dates ${s.from ?? 'start'} to ${s.to ?? 'end'}, families ${s.families.join(', ')}. ` +
      `${s.objectsInScope} objects in scope. Counts only; no value is shown.`,
    s.backupPrefix
      ? `Backups: \`gs://${BACKUP_BUCKET}/${s.backupPrefix}\``
      : s.dryRun
        ? 'Backups: none (dry run).'
        : "Backups: none. No backup on staging; prod's backup holds the originals (#3529).",
    '',
    '| Family | Objects | Clean | Would change | Rewritten | Values blanked | Bytes | Dates | Skipped | Backup failed | Generation changed | Errors |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  const row = (name: string, t: FamilySummary) => {
    const dates = t.firstDate
      ? `${t.dates} (${t.firstDate} to ${t.lastDate})`
      : '0'
    lines.push(
      `| ${name} | ${t.objects} | ${t.clean} | ${t.planned} | ${t.rewritten} | ${t.values} | ${t.bytes} | ${dates} | ${t.skipped} | ${t.backupFailed} | ${t.preconditionFailed} | ${t.errors} |`
    )
  }
  for (const [name, t] of Object.entries(s.byFamily)) row(name, t)
  row('**total**', s.total)
  const reasons = Object.entries(s.total.skippedByReason)
  if (reasons.length > 0) {
    lines.push(
      '',
      'Skipped, by reason: ' +
        reasons.map(([r, n]) => `${r} ${n}`).join(', ') +
        '.'
    )
  }
  lines.push(
    '',
    'Every object that changes, or did not finish, is listed in `location-rewrite-objects.csv` in the run artifact.'
  )
  return lines.join('\n') + '\n'
}

// ── After-check ──────────────────────────────────────────────────────────

/**
 * Objects the census still finds with location text, in the families this
 * run covered. Legacy families are always counted: nothing should carry
 * location text there either.
 */
export function censusRemaining(
  census: CensusSummary,
  families: readonly RewriteFamily[]
): { objects: number; errors: number; byFamily: Record<string, number> } {
  const byFamily: Record<string, number> = {}
  let objects = 0
  for (const [name, t] of Object.entries(census.families)) {
    const mapped = CENSUS_FAMILY[name]
    const counted =
      mapped === undefined
        ? name.endsWith('-legacy')
        : families.includes(mapped.family)
    if (!counted || t.objectsWithLocationNonEmpty === 0) continue
    byFamily[name] = t.objectsWithLocationNonEmpty
    objects += t.objectsWithLocationNonEmpty
  }
  return { objects, errors: census.errors, byFamily }
}
