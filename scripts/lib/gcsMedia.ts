/**
 * Object reads for the pipeline's GCS scripts (#1729).
 *
 * `@google-cloud/storage` 8.2.0's `file.download()` streams through
 * teeny-request, which hands back node-fetch's response body as the
 * response object. The SDK pipes that body into its own stream and also
 * triggers teeny's pipe of the same body, so every download leaves 11
 * `error` and 11 `close` listeners on one body and Node logs two
 * MaxListenersExceededWarnings per object (1,788 lines in run 38057299072).
 * It is per-response and bounded, not a leak, but it buried the gate's
 * output. It is unchanged in storage 8.4.0 / teeny-request 11.1.0.
 *
 * Reading media in one non-streaming request through the client's own
 * authenticated transport (`storage.authClient.request`, gaxios) avoids the
 * double pipe. Retries: gaxios `retry: true` (3 retries on 408/429/5xx for
 * GET), matching the SDK's retry-request default count.
 */

import { writeFile } from 'node:fs/promises'
import type { Storage } from '@google-cloud/storage'
import type { GateBucket } from './promotionContentGateIo.js'
import type { RankHistoryBucket } from './rankHistoryPull.js'
import type {
  StoredObjectMeta,
  StripIo,
  WriteMetadata,
} from './stripClubContact.js'
import type { PruneIo } from './pruneGapDistricts.js'
import type { RewriteIo } from './locationRewrite.js'
import type { ArchiveIo } from './rawCsvArchive.js'
import type { DrillIo } from './rawCsvRestoreDrill.js'

type RequestOptions = Parameters<Storage['authClient']['request']>[0]

/**
 * One object's media bytes via the JSON API (`?alt=media`).
 *
 * `decompress: false` returns the stored bytes (gzip layer intact), like the
 * SDK's `download({ decompress: false })`. It works by sending
 * `Accept-Encoding: gzip`, so GCS serves gzip-stored objects as stored, and
 * `compress: false`, node-fetch 2's option to leave `Content-Encoding: gzip`
 * bodies undecoded. gaxios 6 passes its options to node-fetch unchanged.
 * gaxios 7 moves to the platform fetch, which always decodes. The
 * gcsMediaListeners test asserts that the stored bytes come back, so that
 * upgrade fails loudly.
 *
 * `generation` pins the read to that generation (404 once it is replaced).
 */
export async function readObjectMedia(
  storage: Storage,
  bucketName: string,
  name: string,
  opts: { decompress: boolean; generation?: string }
): Promise<Buffer> {
  const url =
    `${storage.apiEndpoint}/storage/v1/b/${encodeURIComponent(bucketName)}` +
    `/o/${encodeURIComponent(name)}`
  const request = {
    url,
    params: {
      alt: 'media',
      ...(opts.generation !== undefined ? { generation: opts.generation } : {}),
    },
    headers: { 'Accept-Encoding': 'gzip' },
    responseType: 'arraybuffer',
    retry: true,
    compress: opts.decompress,
  } as RequestOptions
  const res = await storage.authClient.request<ArrayBuffer>(request)
  return Buffer.from(res.data)
}

/**
 * The bucket the pre-promotion content gate and the per-date completeness
 * gate read through: SDK listing, non-streaming stored-byte reads.
 */
export function gateBucket(storage: Storage, bucketName: string): GateBucket {
  const bucket = storage.bucket(bucketName)
  return {
    getFiles: query => bucket.getFiles(query) as Promise<unknown[]>,
    file: name => ({
      download: async () => [
        await readObjectMedia(storage, bucketName, name, { decompress: false }),
      ],
    }),
  }
}

/**
 * The bucket the rank-history pull reads through (#2029): SDK listing,
 * non-streaming reads written to `destination`. `decompress: true` inflates
 * a gzip-stored object, the same bytes the SDK's default
 * `download({ destination })` wrote (#1733 verified those with `cmp`).
 */
export function rankHistoryBucket(
  storage: Storage,
  bucketName: string
): RankHistoryBucket {
  const bucket = storage.bucket(bucketName)
  return {
    getFiles: query => bucket.getFiles(query) as Promise<unknown[]>,
    file: name => ({
      download: async ({ destination }) => {
        const bytes = await readObjectMedia(storage, bucketName, name, {
          decompress: true,
        })
        await writeFile(destination, bytes)
      },
    }),
  }
}

/** The listed fields the contact strip keeps, as strings. */
function toStoredMeta(m: Record<string, unknown>): StoredObjectMeta {
  const str = (v: unknown): string | undefined =>
    v === undefined || v === null ? undefined : String(v)
  const out: StoredObjectMeta = {
    name: String(m.name),
    generation: String(m.generation),
  }
  for (const key of [
    'md5Hash',
    'crc32c',
    'size',
    'contentType',
    'contentEncoding',
    'cacheControl',
    'contentDisposition',
    'contentLanguage',
  ] as const) {
    const v = str(m[key])
    if (v !== undefined) out[key] = v
  }
  if (m.metadata && typeof m.metadata === 'object') {
    out.metadata = Object.fromEntries(
      Object.entries(m.metadata as Record<string, unknown>).map(([k, v]) => [
        k,
        String(v),
      ])
    )
  }
  return out
}

/**
 * The bucket the one-off contact strip (#2026) works through: SDK listing,
 * generation-pinned non-streaming stored-byte reads, and a single-request
 * upload of the bytes as given (`gzip: false`, so no second layer) carrying
 * the original headers and `ifGenerationMatch`.
 */
export function stripBucket(storage: Storage, bucketName: string): StripIo {
  const bucket = storage.bucket(bucketName)
  return {
    list: async prefix => {
      const [files] = await bucket.getFiles({ prefix })
      return files.map(f =>
        toStoredMeta(f.metadata as unknown as Record<string, unknown>)
      )
    },
    read: (name, generation) =>
      readObjectMedia(storage, bucketName, name, {
        decompress: false,
        generation,
      }),
    write: async (
      name: string,
      bytes: Buffer,
      metadata: WriteMetadata,
      ifGenerationMatch: string
    ) => {
      const file = bucket.file(name)
      await file.save(bytes, {
        resumable: false,
        gzip: false,
        metadata: { ...metadata },
        preconditionOpts: { ifGenerationMatch },
      })
      return toStoredMeta(file.metadata as unknown as Record<string, unknown>)
    },
  }
}

/**
 * The bucket the one-off gap-district prune (#2038) works through: the
 * contact strip's listing and generation-pinned reads, and an object delete
 * conditional on `ifGenerationMatch` (412 when the object was rewritten).
 */
export function pruneBucket(storage: Storage, bucketName: string): PruneIo {
  const { list, read } = stripBucket(storage, bucketName)
  const bucket = storage.bucket(bucketName)
  return {
    list,
    read,
    delete: async (name, ifGenerationMatch) => {
      await bucket.file(name).delete({ ifGenerationMatch })
    },
  }
}

/** An HTTP failure reduced to its status: GCS messages can quote names. */
class HttpStatusError extends Error {
  constructor(readonly code: number) {
    super(`HTTP ${code}`)
    this.name = 'HttpStatusError'
  }
}

const statusOf = (err: unknown): number | null => {
  const e = err as { status?: unknown; response?: { status?: unknown } }
  if (typeof e?.status === 'number') return e.status
  return typeof e?.response?.status === 'number' ? e.response.status : null
}

interface RewriteResponse {
  done?: boolean
  rewriteToken?: string
  resource?: Record<string, unknown>
}

/**
 * The bucket the location rewrite (#3460) works through: the contact
 * strip's listing (now with crc32c), generation-pinned reads and
 * conditional writes, plus a create-only backup.
 *
 * The backup is a server-side `rewriteTo` of the listed generation into the
 * backup bucket with `ifGenerationMatch=0`, sent on every call including
 * continuations (the SDK's `copy` drops the precondition when it follows a
 * rewriteToken). The grant there is objectCreator only, so the copy is
 * checked by the hashes in the rewrite response, never read back. Not
 * retried: a lost response would retry into a 412, which the run reports.
 */
export function locationRewriteBucket(
  storage: Storage,
  bucketName: string,
  backupBucketName: string
): RewriteIo {
  const { list, read, write } = stripBucket(storage, bucketName)
  return {
    bucket: bucketName,
    list,
    read,
    write,
    backup: async (name, generation, backupName) => {
      const url =
        `${storage.apiEndpoint}/storage/v1/b/${encodeURIComponent(bucketName)}` +
        `/o/${encodeURIComponent(name)}/rewriteTo/b/` +
        `${encodeURIComponent(backupBucketName)}/o/${encodeURIComponent(backupName)}`
      let token: string | undefined
      for (let call = 0; call < 100; call++) {
        let res: { data: RewriteResponse }
        try {
          res = await storage.authClient.request<RewriteResponse>({
            url,
            method: 'POST',
            params: {
              sourceGeneration: generation,
              ifGenerationMatch: '0',
              ...(token !== undefined ? { rewriteToken: token } : {}),
            },
            data: {},
          } as RequestOptions)
        } catch (err) {
          const status = statusOf(err)
          throw status === null
            ? new Error('backup request failed')
            : new HttpStatusError(status)
        }
        if (res.data.done && res.data.resource) {
          return toStoredMeta(res.data.resource)
        }
        if (!res.data.rewriteToken)
          throw new Error('backup rewrite gave no token')
        token = res.data.rewriteToken
      }
      throw new Error('backup rewrite did not finish')
    },
  }
}

// ── #3080: the raw-CSV archive and its restore drill ─────────────────────

/** Any JSON API failure, reduced to its status (or a fixed text). */
const reduced = (err: unknown, what: string): Error => {
  const status = statusOf(err)
  return status === null
    ? new Error(`${what} failed`)
    : new HttpStatusError(status)
}

const objectUrl = (storage: Storage, bucketName: string, name: string) =>
  `${storage.apiEndpoint}/storage/v1/b/${encodeURIComponent(bucketName)}` +
  `/o/${encodeURIComponent(name)}`

/**
 * Server-side `rewriteTo` of one generation to `destName`, with
 * ifGenerationMatch=0 on every call including continuations, so it can only
 * create. Returns the copy's metadata from the response. Not retried: a lost
 * response would retry into a 412.
 */
async function rewriteCreateOnly(
  storage: Storage,
  sourceBucket: string,
  name: string,
  generation: string,
  destBucket: string,
  destName: string
): Promise<StoredObjectMeta> {
  const url =
    `${objectUrl(storage, sourceBucket, name)}/rewriteTo/b/` +
    `${encodeURIComponent(destBucket)}/o/${encodeURIComponent(destName)}`
  let token: string | undefined
  for (let call = 0; call < 100; call++) {
    let res: { data: RewriteResponse }
    try {
      res = await storage.authClient.request<RewriteResponse>({
        url,
        method: 'POST',
        params: {
          sourceGeneration: generation,
          ifGenerationMatch: '0',
          ...(token !== undefined ? { rewriteToken: token } : {}),
        },
        data: {},
      } as RequestOptions)
    } catch (err) {
      throw reduced(err, 'copy')
    }
    if (res.data.done && res.data.resource) {
      return toStoredMeta(res.data.resource)
    }
    if (!res.data.rewriteToken) throw new Error('copy gave no token')
    token = res.data.rewriteToken
  }
  throw new Error('copy did not finish')
}

interface ListPage {
  items?: Array<Record<string, unknown>>
  prefixes?: string[]
  nextPageToken?: string
}

/** Every object (or, with a delimiter, every folder) under `prefix`. */
async function listAll(
  storage: Storage,
  bucketName: string,
  prefix: string,
  delimiter?: string
): Promise<{ items: StoredObjectMeta[]; prefixes: string[] }> {
  const items: StoredObjectMeta[] = []
  const prefixes: string[] = []
  let pageToken: string | undefined
  do {
    let res: { data: ListPage }
    try {
      res = await storage.authClient.request<ListPage>({
        url: `${storage.apiEndpoint}/storage/v1/b/${encodeURIComponent(bucketName)}/o`,
        params: {
          prefix,
          ...(delimiter !== undefined ? { delimiter } : {}),
          ...(pageToken !== undefined ? { pageToken } : {}),
        },
        retry: true,
      } as RequestOptions)
    } catch (err) {
      throw reduced(err, 'list')
    }
    for (const it of res.data.items ?? []) items.push(toStoredMeta(it))
    prefixes.push(...(res.data.prefixes ?? []))
    pageToken = res.data.nextPageToken
  } while (pageToken)
  return { items, prefixes }
}

/** The date folders under `prefix` (`raw-csv/2026-12-08/` -> `2026-12-08`). */
const datesUnder = async (
  storage: Storage,
  bucketName: string,
  prefix: string
): Promise<string[]> =>
  (await listAll(storage, bucketName, prefix, '/')).prefixes
    .map(p => p.slice(prefix.length).replace(/\/$/, ''))
    .filter(d => d !== '')
    .sort()

/** An object's metadata, or null on 404. */
async function objectMeta(
  storage: Storage,
  bucketName: string,
  name: string
): Promise<StoredObjectMeta | null> {
  try {
    const res = await storage.authClient.request<Record<string, unknown>>({
      url: objectUrl(storage, bucketName, name),
      retry: true,
    } as RequestOptions)
    return toStoredMeta(res.data)
  } catch (err) {
    if (statusOf(err) === 404) return null
    throw reduced(err, 'metadata')
  }
}

/** An object's bytes, or null on 404. */
async function mediaOrNull(
  storage: Storage,
  bucketName: string,
  name: string
): Promise<Buffer | null> {
  try {
    return await readObjectMedia(storage, bucketName, name, {
      decompress: true,
    })
  } catch (err) {
    if (statusOf(err) === 404) return null
    throw reduced(err, 'read')
  }
}

/**
 * The weekly raw-CSV archive (#3080): staging listings, and create-only
 * copies and manifests under `raw-csv-archive/` in the backup bucket. The
 * writer's grant there is create plus object read under that prefix: it
 * reads manifests, and the metadata of an object an unfinished earlier run
 * copied. A fresh copy is checked by its rewrite response.
 */
export function rawCsvArchiveBucket(
  storage: Storage,
  sourceBucketName: string,
  backupBucketName: string
): ArchiveIo {
  return {
    listSourceDates: () => datesUnder(storage, sourceBucketName, 'raw-csv/'),
    listSource: async date =>
      (await listAll(storage, sourceBucketName, `raw-csv/${date}/`)).items,
    readManifest: date =>
      mediaOrNull(
        storage,
        backupBucketName,
        `raw-csv-archive/${date}/manifest.json`
      ),
    archivedObject: name => objectMeta(storage, backupBucketName, name),
    copy: (sourceName, generation, archiveName) =>
      rewriteCreateOnly(
        storage,
        sourceBucketName,
        sourceName,
        generation,
        backupBucketName,
        archiveName
      ),
    writeManifest: async (date, body) => {
      try {
        const res = await storage.authClient.request<Record<string, unknown>>({
          url: `${storage.apiEndpoint}/upload/storage/v1/b/${encodeURIComponent(backupBucketName)}/o`,
          method: 'POST',
          params: {
            uploadType: 'media',
            name: `raw-csv-archive/${date}/manifest.json`,
            ifGenerationMatch: '0',
          },
          headers: { 'Content-Type': 'application/json' },
          data: body,
        } as RequestOptions)
        return toStoredMeta(res.data)
      } catch (err) {
        throw reduced(err, 'manifest')
      }
    },
  }
}

/**
 * The restore drill (#3080): reads `raw-csv-archive/`, and creates, lists
 * and deletes under `drill/` in the same bucket. Deletes are conditional on
 * the generation the drill restored.
 */
export function restoreDrillBucket(
  storage: Storage,
  backupBucketName: string
): DrillIo {
  return {
    listArchiveDates: () =>
      datesUnder(storage, backupBucketName, 'raw-csv-archive/'),
    readManifest: date =>
      mediaOrNull(
        storage,
        backupBucketName,
        `raw-csv-archive/${date}/manifest.json`
      ),
    listArchive: async date =>
      (await listAll(storage, backupBucketName, `raw-csv-archive/${date}/`))
        .items,
    restore: (archiveName, generation, drillName) =>
      rewriteCreateOnly(
        storage,
        backupBucketName,
        archiveName,
        generation,
        backupBucketName,
        drillName
      ),
    remove: async (drillName, generation) => {
      if (!drillName.startsWith('drill/')) throw new Error('not a drill object')
      try {
        await storage.authClient.request({
          url: objectUrl(storage, backupBucketName, drillName),
          method: 'DELETE',
          params: { ifGenerationMatch: generation },
        } as RequestOptions)
      } catch (err) {
        throw reduced(err, 'delete')
      }
    },
    listDrill: async prefix => {
      if (!prefix.startsWith('drill/')) throw new Error('not a drill prefix')
      return (await listAll(storage, backupBucketName, prefix)).items
    },
  }
}
