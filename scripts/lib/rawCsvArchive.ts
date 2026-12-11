/**
 * #3080: the weekly raw-CSV archive.
 *
 * The daily raw CSVs can't be re-fetched (Toastmasters serves only today and
 * the month-end closes), and staging deletes an overwritten copy after 7
 * days. This job copies each new `raw-csv/<date>/` in the staging bucket to
 * `gs://toast-stats-backups-ca/raw-csv-archive/<date>/`, kept indefinitely,
 * and writes `raw-csv-archive/<date>/manifest.json` last.
 *
 * Per date in the window:
 *   1. If the manifest exists and parses, compare it with staging. Equal:
 *      `archived`, nothing to do. Different: `source-changed`; the archive
 *      keeps the first copy (it can't overwrite) and the run says so.
 *   2. A date with no `metadata.json` yet is `incomplete` and left for the
 *      next run: the pipeline may still be uploading it.
 *   3. Otherwise copy every object server side with ifGenerationMatch=0,
 *      pinned to the listed generation. A fresh copy is checked by the md5,
 *      crc32c and size in the copy response, never by reading the archive
 *      back. A 412 means an earlier run that stopped part way copied it;
 *      that object is checked by its archive metadata instead.
 *   4. Only when every object checks out, create the manifest (create only).
 *
 * A dry run lists and compares, and writes nothing.
 *
 * Nothing here reads a CSV or logs a value. Rows hold dates, counts and
 * reason codes built in this file; errors are reduced to an HTTP status,
 * because a server message can quote anything.
 */

export const STAGING_BUCKET = 'toast-stats-data-staging'
export const BACKUP_BUCKET = 'toast-stats-backups-ca'
export const SOURCE_PREFIX = 'raw-csv/'
/** The writer's grant admits only object names starting with this. */
export const ARCHIVE_PREFIX = 'raw-csv-archive/'
export const MANIFEST_FILE = 'manifest.json'
/** The pipeline uploads a date's metadata.json with its CSVs. */
export const COMPLETE_MARKER = 'metadata.json'
export const DEFAULT_LOOKBACK_DAYS = 14

/** One object's listed metadata, as strings. */
export interface ObjectMeta {
  name: string
  generation: string
  size?: string
  md5Hash?: string
  crc32c?: string
}

export interface ManifestEntry {
  /** Path under the date folder, e.g. `district-61/club-performance.csv`. */
  name: string
  size: string
  md5Hash: string
  crc32c: string
  sourceGeneration: string
}

export interface ArchiveManifest {
  version: 1
  date: string
  sourceBucket: string
  sourcePrefix: string
  archivePrefix: string
  createdAt: string
  runId: string
  objectCount: number
  totalBytes: number
  objects: ManifestEntry[]
}

export type ParsedManifest =
  { ok: true; manifest: ArchiveManifest } | { ok: false; reason: string }

/** The bucket operations the archive needs. */
export interface ArchiveIo {
  /** Date folders under staging `raw-csv/`. */
  listSourceDates(): Promise<string[]>
  /** Every staging object under `raw-csv/<date>/`. */
  listSource(date: string): Promise<ObjectMeta[]>
  /** The archive manifest's bytes, or null when it doesn't exist. */
  readManifest(date: string): Promise<Buffer | null>
  /** An archive object's metadata (never its bytes), or null. */
  archivedObject(name: string): Promise<ObjectMeta | null>
  /**
   * Server-side copy of that staging generation to the archive name, create
   * only (412 when it exists). Returns the copy's metadata from the response.
   */
  copy(
    sourceName: string,
    generation: string,
    archiveName: string
  ): Promise<ObjectMeta>
  /** Create the manifest, create only (412 when it exists). */
  writeManifest(date: string, body: Buffer): Promise<ObjectMeta>
}

export type DateStatus =
  | 'archived'
  | 'source-changed'
  | 'planned'
  | 'copied'
  | 'incomplete'
  | 'empty'
  | 'failed'

export const DATE_STATUSES: readonly DateStatus[] = [
  'archived',
  'source-changed',
  'planned',
  'copied',
  'incomplete',
  'empty',
  'failed',
]

export interface DateRow {
  date: string
  status: DateStatus
  /** Objects in the staging date folder. */
  objects: number
  bytes: number
  /** Copied in this run. */
  copied: number
  /** Already in the archive from an earlier, unfinished run. */
  alreadyPresent: number
  /** A code built here; never a message from elsewhere. */
  reason: string
}

export interface ArchiveSummary {
  dryRun: boolean
  window: { from: string; to: string }
  datesConsidered: number
  byStatus: Record<DateStatus, number>
  objectsCopied: number
  objectsAlreadyPresent: number
  bytesPlanned: number
  bytesCopied: number
  failures: Record<string, number>
}

export interface ArchiveResult {
  rows: DateRow[]
  summary: ArchiveSummary
  markdown: string
  datesCsv: string
}

export interface ArchiveOptions {
  dryRun: boolean
  /** UTC date the run treats as today (YYYY-MM-DD). */
  today: string
  lookbackDays: number
  /** Inclusive bounds; they replace the lookback window when given. */
  from: string | null
  to: string | null
  runId: string
  /** ISO timestamp for the manifest. */
  now: () => string
  concurrency?: number
  log: (line: string) => void
}

export interface ArchiveArgs {
  outDir: string
  execute: boolean
  from: string | null
  to: string | null
  lookbackDays: number
  today: string | null
  runId: string
}

export type ParsedArchiveArgs =
  { ok: true; args: ArchiveArgs } | { ok: false; usage: string }

// ── Names and dates ──────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
/** A GitHub run id, optionally with its attempt: `123` or `123-2`. */
export const RUN_ID_RE = /^\d+(-\d+)?$/

/** A real calendar date in YYYY-MM-DD. */
export function isDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false
  const t = Date.parse(`${s}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s
}

const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10)

export const sourcePrefixOf = (date: string): string =>
  `${SOURCE_PREFIX}${date}/`
export const archivePrefixOf = (date: string): string =>
  `${ARCHIVE_PREFIX}${date}/`
export const manifestNameOf = (date: string): string =>
  `${archivePrefixOf(date)}${MANIFEST_FILE}`

/** The inclusive window a run covers. */
export function dateWindow(
  opts: Pick<ArchiveOptions, 'today' | 'lookbackDays' | 'from' | 'to'>
): { from: string; to: string } {
  if (opts.from !== null || opts.to !== null) {
    return { from: opts.from ?? '0000-01-01', to: opts.to ?? opts.today }
  }
  return { from: addDays(opts.today, -(opts.lookbackDays - 1)), to: opts.today }
}

/** The staging dates a run considers, oldest first. */
export function selectDates(
  all: readonly string[],
  opts: Pick<ArchiveOptions, 'today' | 'lookbackDays' | 'from' | 'to'>
): string[] {
  const { from, to } = dateWindow(opts)
  return [...new Set(all)].filter(d => isDate(d) && d >= from && d <= to).sort()
}

// ── Manifest ─────────────────────────────────────────────────────────────

const relName = (date: string, name: string): string => {
  const prefix = sourcePrefixOf(date)
  if (!name.startsWith(prefix) || name.length === prefix.length) {
    throw new Error('object outside its date folder')
  }
  return name.slice(prefix.length)
}

export function buildManifest(
  date: string,
  source: readonly ObjectMeta[],
  meta: { runId: string; createdAt: string }
): ArchiveManifest {
  const objects: ManifestEntry[] = source
    .map(o => {
      if (o.md5Hash === undefined) throw new Error('object has no md5')
      if (o.crc32c === undefined) throw new Error('object has no crc32c')
      if (o.size === undefined) throw new Error('object has no size')
      return {
        name: relName(date, o.name),
        size: o.size,
        md5Hash: o.md5Hash,
        crc32c: o.crc32c,
        sourceGeneration: o.generation,
      }
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return {
    version: 1,
    date,
    sourceBucket: STAGING_BUCKET,
    sourcePrefix: sourcePrefixOf(date),
    archivePrefix: archivePrefixOf(date),
    createdAt: meta.createdAt,
    runId: meta.runId,
    objectCount: objects.length,
    totalBytes: objects.reduce((n, o) => n + Number(o.size), 0),
    objects,
  }
}

const isStr = (v: unknown): v is string => typeof v === 'string'
const ENTRY_KEYS = ['name', 'size', 'md5Hash', 'crc32c', 'sourceGeneration']

export function parseManifest(
  bytes: Buffer | string,
  date: string
): ParsedManifest {
  let v: unknown
  try {
    v = JSON.parse(bytes.toString())
  } catch {
    return { ok: false, reason: 'not-json' }
  }
  if (typeof v !== 'object' || v === null) return { ok: false, reason: 'shape' }
  const m = v as Record<string, unknown>
  if (m.version !== 1) return { ok: false, reason: 'version' }
  if (m.date !== date) return { ok: false, reason: 'date' }
  for (const k of [
    'sourceBucket',
    'sourcePrefix',
    'archivePrefix',
    'createdAt',
    'runId',
  ]) {
    if (!isStr(m[k])) return { ok: false, reason: 'shape' }
  }
  if (m.archivePrefix !== archivePrefixOf(date)) {
    return { ok: false, reason: 'prefix' }
  }
  if (!Array.isArray(m.objects)) return { ok: false, reason: 'shape' }
  const objects = m.objects as unknown[]
  for (const o of objects) {
    if (typeof o !== 'object' || o === null) {
      return { ok: false, reason: 'entry' }
    }
    const e = o as Record<string, unknown>
    if (!ENTRY_KEYS.every(k => isStr(e[k]) && e[k] !== '')) {
      return { ok: false, reason: 'entry' }
    }
  }
  const entries = objects as ManifestEntry[]
  if (m.objectCount !== entries.length) return { ok: false, reason: 'count' }
  if (new Set(entries.map(e => e.name)).size !== entries.length) {
    return { ok: false, reason: 'duplicate' }
  }
  const total = entries.reduce((n, e) => n + Number(e.size), 0)
  if (m.totalBytes !== total) return { ok: false, reason: 'bytes' }
  return { ok: true, manifest: m as unknown as ArchiveManifest }
}

/** The manifest describes exactly what staging holds now. */
export function manifestMatchesSource(
  manifest: ArchiveManifest,
  source: readonly ObjectMeta[]
): boolean {
  if (source.length !== manifest.objects.length) return false
  const byName = new Map(manifest.objects.map(e => [e.name, e]))
  for (const o of source) {
    let rel: string
    try {
      rel = relName(manifest.date, o.name)
    } catch {
      return false
    }
    const e = byName.get(rel)
    if (!e || e.size !== o.size || e.md5Hash !== o.md5Hash) return false
  }
  return true
}

/** A copy holds the source's bytes, by its own reported hashes and size. */
export function copyMatches(source: ObjectMeta, copy: ObjectMeta): boolean {
  if (copy.md5Hash === undefined && copy.crc32c === undefined) return false
  if (source.md5Hash !== undefined && copy.md5Hash !== source.md5Hash) {
    return false
  }
  if (source.crc32c !== undefined && copy.crc32c !== source.crc32c) {
    return false
  }
  if (source.size !== undefined && copy.size !== source.size) return false
  return true
}

// ── Helpers shared with the drill ────────────────────────────────────────

/** A numeric HTTP status from an SDK or gaxios error, if it has one. */
export function httpStatus(err: unknown): number | null {
  if (typeof err !== 'object' || err === null) return null
  const e = err as { code?: unknown; status?: unknown; response?: unknown }
  if (typeof e.code === 'number') return e.code
  if (typeof e.status === 'number') return e.status
  const r = e.response as { status?: unknown } | undefined
  return typeof r?.status === 'number' ? r.status : null
}

/** A reason code that holds no message text. */
export const failure = (step: string, err: unknown): string => {
  const status = httpStatus(err)
  return status === null ? `${step}-failed` : `${step}-http-${status}`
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

// ── The run ──────────────────────────────────────────────────────────────

type ObjectOutcome =
  { ok: true; fresh: boolean } | { ok: false; reason: string }

async function copyOne(
  io: ArchiveIo,
  date: string,
  src: ObjectMeta
): Promise<ObjectOutcome> {
  const target = `${archivePrefixOf(date)}${relName(date, src.name)}`
  try {
    const copy = await io.copy(src.name, src.generation, target)
    return copyMatches(src, copy)
      ? { ok: true, fresh: true }
      : { ok: false, reason: 'copy-hash-mismatch' }
  } catch (err) {
    if (httpStatus(err) !== 412)
      return { ok: false, reason: failure('copy', err) }
  }
  // An earlier run copied it and stopped before the manifest.
  let existing: ObjectMeta | null
  try {
    existing = await io.archivedObject(target)
  } catch (err) {
    return { ok: false, reason: failure('exists-check', err) }
  }
  if (existing === null) return { ok: false, reason: 'exists-vanished' }
  return copyMatches(src, existing)
    ? { ok: true, fresh: false }
    : { ok: false, reason: 'exists-differs' }
}

async function archiveDate(
  io: ArchiveIo,
  date: string,
  opts: ArchiveOptions
): Promise<DateRow> {
  const row: DateRow = {
    date,
    status: 'failed',
    objects: 0,
    bytes: 0,
    copied: 0,
    alreadyPresent: 0,
    reason: '',
  }
  let source: ObjectMeta[]
  try {
    source = await io.listSource(date)
  } catch (err) {
    row.reason = failure('list', err)
    return row
  }
  row.objects = source.length
  row.bytes = source.reduce((n, o) => n + Number(o.size ?? 0), 0)

  let existing: Buffer | null
  try {
    existing = await io.readManifest(date)
  } catch (err) {
    row.reason = failure('manifest-read', err)
    return row
  }
  if (existing !== null) {
    const parsed = parseManifest(existing, date)
    if (!parsed.ok) {
      row.reason = 'manifest-invalid'
      return row
    }
    row.status = manifestMatchesSource(parsed.manifest, source)
      ? 'archived'
      : 'source-changed'
    return row
  }

  if (source.length === 0) {
    row.status = 'empty'
    return row
  }
  const marker = `${sourcePrefixOf(date)}${COMPLETE_MARKER}`
  if (!source.some(o => o.name === marker)) {
    row.status = 'incomplete'
    return row
  }
  if (source.some(o => o.name === `${sourcePrefixOf(date)}${MANIFEST_FILE}`)) {
    row.reason = 'name-collision'
    return row
  }
  // The manifest needs every hash; check before copying anything.
  let manifest: ArchiveManifest
  try {
    manifest = buildManifest(date, source, {
      runId: opts.runId,
      createdAt: opts.now(),
    })
  } catch {
    row.reason = 'source-missing-hash'
    return row
  }
  if (opts.dryRun) {
    row.status = 'planned'
    return row
  }

  const outcomes = await pool(source, opts.concurrency ?? 8, src =>
    copyOne(io, date, src)
  )
  for (const o of outcomes) {
    if (o.ok && o.fresh) row.copied++
    if (o.ok && !o.fresh) row.alreadyPresent++
  }
  const failed = outcomes.find((o): o is { ok: false; reason: string } => !o.ok)
  if (failed) {
    row.reason = failed.reason
    return row
  }

  try {
    await io.writeManifest(
      date,
      Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
    )
  } catch (err) {
    row.reason =
      httpStatus(err) === 412 ? 'manifest-exists' : failure('manifest', err)
    return row
  }
  row.status = 'copied'
  return row
}

export async function runArchive(
  io: ArchiveIo,
  opts: ArchiveOptions
): Promise<ArchiveResult> {
  const window = dateWindow(opts)
  const rows: DateRow[] = []
  let dates: string[] = []
  let listReason = ''
  try {
    dates = selectDates(await io.listSourceDates(), opts)
  } catch (err) {
    listReason = failure('list-dates', err)
  }
  opts.log(
    `[raw-csv-archive] ${opts.dryRun ? 'dry run' : 'writing run'}: ${dates.length} dates from ${window.from} to ${window.to}`
  )
  for (const date of dates) {
    const row = await archiveDate(io, date, opts)
    rows.push(row)
    opts.log(
      `[raw-csv-archive] ${date}: ${row.status}${row.reason ? ` (${row.reason})` : ''}, ${row.objects} objects, ${row.copied} copied`
    )
  }

  const byStatus = Object.fromEntries(
    DATE_STATUSES.map(s => [s, rows.filter(r => r.status === s).length])
  ) as Record<DateStatus, number>
  const failures: Record<string, number> = {}
  if (listReason) failures[listReason] = 1
  for (const r of rows) {
    if (r.status === 'failed')
      failures[r.reason] = (failures[r.reason] ?? 0) + 1
  }
  const summary: ArchiveSummary = {
    dryRun: opts.dryRun,
    window,
    datesConsidered: rows.length,
    byStatus,
    objectsCopied: rows.reduce((n, r) => n + r.copied, 0),
    objectsAlreadyPresent: rows.reduce((n, r) => n + r.alreadyPresent, 0),
    bytesPlanned: rows
      .filter(r => r.status === 'planned')
      .reduce((n, r) => n + r.bytes, 0),
    bytesCopied: rows
      .filter(r => r.status === 'copied')
      .reduce((n, r) => n + r.bytes, 0),
    failures,
  }
  return {
    rows,
    summary,
    markdown: renderArchiveMarkdown(summary, rows),
    datesCsv: renderDatesCsv(rows),
  }
}

/** The run failed when a date failed or the date listing did. */
export const archiveFailed = (s: ArchiveSummary): boolean =>
  s.byStatus.failed > 0 || Object.keys(s.failures).length > 0

function renderDatesCsv(rows: readonly DateRow[]): string {
  const lines = ['date,status,objects,bytes,copied,already_present,reason']
  for (const r of rows) {
    lines.push(
      [
        r.date,
        r.status,
        r.objects,
        r.bytes,
        r.copied,
        r.alreadyPresent,
        r.reason,
      ].join(',')
    )
  }
  return lines.join('\n') + '\n'
}

export function renderArchiveMarkdown(
  s: ArchiveSummary,
  rows: readonly DateRow[]
): string {
  const mb = (n: number) => (n / 1_000_000).toFixed(1)
  const lines = [
    `## Raw-CSV archive (#3080): ${s.dryRun ? 'dry run, nothing written' : 'writing run'}`,
    '',
    `Window ${s.window.from} to ${s.window.to}: ${s.datesConsidered} staging dates, into \`gs://${BACKUP_BUCKET}/${ARCHIVE_PREFIX}\`.`,
    '',
    '| Status | Dates |',
    '| --- | ---: |',
    ...DATE_STATUSES.map(st => `| ${st} | ${s.byStatus[st]} |`),
    '',
    s.dryRun
      ? `Would copy ${mb(s.bytesPlanned)} MB.`
      : `Copied ${s.objectsCopied} objects (${mb(s.bytesCopied)} MB in completed dates); ${s.objectsAlreadyPresent} were already there from an earlier run.`,
  ]
  const failed = Object.entries(s.failures)
  if (failed.length > 0) {
    lines.push('', '**Failures** (no manifest was written for these dates):')
    for (const [reason, n] of failed) lines.push(`- ${reason}: ${n}`)
  }
  const changed = rows.filter(r => r.status === 'source-changed')
  if (changed.length > 0) {
    lines.push(
      '',
      `Staging changed after these dates were archived; the archive keeps the first copy: ${changed.map(r => r.date).join(', ')}.`
    )
  }
  return lines.join('\n') + '\n'
}

// ── Arguments ────────────────────────────────────────────────────────────

const ARCHIVE_USAGE =
  'usage: raw-csv-archive.ts --out-dir DIR --run-id ID [--execute] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--lookback-days N] [--today YYYY-MM-DD]'

export function parseArchiveArgs(argv: readonly string[]): ParsedArchiveArgs {
  const bad = (why: string): ParsedArchiveArgs => ({
    ok: false,
    usage: `${why}\n${ARCHIVE_USAGE}`,
  })
  const args: ArchiveArgs = {
    outDir: '',
    execute: false,
    from: null,
    to: null,
    lookbackDays: DEFAULT_LOOKBACK_DAYS,
    today: null,
    runId: '',
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!
    if (flag === '--execute') {
      args.execute = true
      continue
    }
    const value = argv[i + 1]
    if (value === undefined) return bad(`${flag} needs a value`)
    i++
    switch (flag) {
      case '--out-dir':
        args.outDir = value
        break
      case '--run-id':
        if (!RUN_ID_RE.test(value)) return bad('--run-id must be a run number')
        args.runId = value
        break
      case '--from':
      case '--to':
      case '--today': {
        if (value === '' && flag !== '--today') break
        if (!isDate(value)) return bad(`${flag} must be YYYY-MM-DD`)
        if (flag === '--from') args.from = value
        else if (flag === '--to') args.to = value
        else args.today = value
        break
      }
      case '--lookback-days': {
        const n = Number(value)
        if (!Number.isInteger(n) || n < 1 || n > 3660) {
          return bad('--lookback-days must be a whole number from 1')
        }
        args.lookbackDays = n
        break
      }
      default:
        return bad(`unknown flag ${flag}`)
    }
  }
  if (args.outDir === '') return bad('--out-dir is required')
  if (args.runId === '') return bad('--run-id is required')
  if (args.from !== null && args.to !== null && args.from > args.to) {
    return bad('--from is after --to')
  }
  return { ok: true, args }
}
