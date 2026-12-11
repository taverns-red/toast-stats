/**
 * #3080: the raw-CSV manifest and the helpers the restore drill shares.
 *
 * A manifest lists every object of one date with its size, md5, crc32c and
 * generation. The drill checks a restored copy against it.
 *
 * Nothing here reads a CSV or logs a value. Errors are reduced to an HTTP
 * status, because a server message can quote anything.
 */

export const STAGING_BUCKET = 'toast-stats-data-staging'
export const BACKUP_BUCKET = 'toast-stats-backups-ca'
export const SOURCE_PREFIX = 'raw-csv/'
export const ARCHIVE_PREFIX = 'raw-csv-archive/'
export const MANIFEST_FILE = 'manifest.json'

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

export const sourcePrefixOf = (date: string): string =>
  `${SOURCE_PREFIX}${date}/`
export const archivePrefixOf = (date: string): string =>
  `${ARCHIVE_PREFIX}${date}/`
export const manifestNameOf = (date: string): string =>
  `${archivePrefixOf(date)}${MANIFEST_FILE}`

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
