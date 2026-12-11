/**
 * #3080: the weekly raw-CSV archive.
 *
 * The daily raw CSVs can't be re-fetched (Toastmasters serves only today and
 * the month-end closes), and staging deletes an overwritten copy after 7
 * days. This job copies each new `raw-csv/<date>/` in the staging bucket to
 * `gs://toast-stats-backups-ca/raw-csv-archive/<date>/`, kept indefinitely,
 * and writes `raw-csv-archive/<date>/manifest.json` last.
 *
 * Not implemented yet: the red commit pins the behaviour first.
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

const notYet = (): never => {
  throw new Error('not implemented (#3080)')
}

export const sourcePrefixOf = (date: string): string => {
  void date
  return notYet()
}
export const archivePrefixOf = (date: string): string => {
  void date
  return notYet()
}
export const manifestNameOf = (date: string): string => {
  void date
  return notYet()
}

export function selectDates(
  all: readonly string[],
  opts: Pick<ArchiveOptions, 'today' | 'lookbackDays' | 'from' | 'to'>
): string[] {
  void all
  void opts
  return notYet()
}

export function buildManifest(
  date: string,
  source: readonly ObjectMeta[],
  meta: { runId: string; createdAt: string }
): ArchiveManifest {
  void date
  void source
  void meta
  return notYet()
}

export function parseManifest(
  bytes: Buffer | string,
  date: string
): ParsedManifest {
  void bytes
  void date
  return notYet()
}

export function manifestMatchesSource(
  manifest: ArchiveManifest,
  source: readonly ObjectMeta[]
): boolean {
  void manifest
  void source
  return notYet()
}

export function copyMatches(source: ObjectMeta, copy: ObjectMeta): boolean {
  void source
  void copy
  return notYet()
}

export async function runArchive(
  io: ArchiveIo,
  opts: ArchiveOptions
): Promise<ArchiveResult> {
  void io
  void opts
  return notYet()
}

export function parseArchiveArgs(argv: readonly string[]): ParsedArchiveArgs {
  void argv
  return notYet()
}
