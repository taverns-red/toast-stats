/**
 * #3080: the offsite raw-CSV manifest, and the helpers the restore drill
 * shares.
 *
 * The daily offsite copy (scripts/pipeline/offsite-raw-csv.sh, #3478)
 * writes `raw-csv-manifests/<date>.json` in the offsite bucket once every
 * object of the date checks out against staging. scripts/pipeline/
 * offsite-manifest.jq builds it; this file reads it. Each entry pins the
 * staging and the offsite generation of one object.
 *
 * Nothing here reads a CSV or logs a value. Errors are reduced to an HTTP
 * status, because a server message can quote anything.
 */

export const STAGING_BUCKET = 'toast-stats-data-staging'
export const OFFSITE_BUCKET = 'toast-stats-raw-csv-offsite'
export const BACKUP_BUCKET = 'toast-stats-backups-ca'
export const SOURCE_PREFIX = 'raw-csv/'
export const MANIFEST_PREFIX = 'raw-csv-manifests/'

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
  offsiteGeneration: string
}

export interface OffsiteManifest {
  version: 1
  date: string
  sourceBucket: string
  offsiteBucket: string
  /** `raw-csv/<date>/`, the same key in both buckets. */
  prefix: string
  createdAt: string
  objectCount: number
  totalBytes: number
  objects: ManifestEntry[]
}

export type ParsedManifest =
  { ok: true; manifest: OffsiteManifest } | { ok: false; reason: string }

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

/** `date` moved by `days` (negative for earlier). */
export const addDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000)
    .toISOString()
    .slice(0, 10)

/** Whole days from `from` to `to`. */
export const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) /
      86_400_000
  )

export const sourcePrefixOf = (date: string): string =>
  `${SOURCE_PREFIX}${date}/`
export const manifestNameOf = (date: string): string =>
  `${MANIFEST_PREFIX}${date}.json`

/** The date of a manifest object name, or null for anything else. */
export function manifestDateOf(_name: string): string | null {
  throw new Error('not implemented')
}

// ── Manifest ─────────────────────────────────────────────────────────────

const isStr = (v: unknown): v is string => typeof v === 'string'
const ENTRY_KEYS = [
  'name',
  'size',
  'md5Hash',
  'crc32c',
  'sourceGeneration',
  'offsiteGeneration',
]

export function parseManifest(
  _bytes: Buffer | string,
  _date: string
): ParsedManifest {
  return { ok: false, reason: 'not-implemented' }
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
