/**
 * GCS object reads must not trip MaxListenersExceededWarning (#1729).
 *
 * Daily run 38057299072 logged 1,788 `MaxListenersExceededWarning ... 11
 * error/close listeners added to [PassThrough]` lines across the content gate
 * and both closing-registry steps. Root cause, traced with --trace-warnings
 * and a pipeline() call counter against staging (read-only):
 *
 *   `@google-cloud/storage` 8.2.0 `file.download()` → `createReadStream`.
 *   teeny-request 11 (stream mode) hands back node-fetch's response body
 *   *as* the response object (`Object.assign(res.body, …)`). The SDK pipes
 *   that body into its validator/throughStream (file.js `pipeline(
 *   rawResponseStream, …)`), and its `.resume()` of the request duplex fires
 *   teeny's `once('reading')`, which pipes the *same* body into teeny's
 *   requestStream (teeny-request index.ts:284). Two pipelines plus node-fetch's
 *   own listeners put 11 `error` and 11 `close` listeners on every response
 *   body — at concurrency 1 as well as 16. It is per-object (2 warnings per
 *   download, N=3 C=1 → 6), not a shared emitter and not growth: each body is
 *   collected with its request. Unchanged in storage 8.4.0 / teeny 11.1.0.
 *
 * The fix reads media in one non-streaming request through the client's own
 * authenticated transport (gaxios), so no response body is double-piped.
 *
 * These tests run the REAL SDK and transport (no mocks of either) against a
 * local server that answers `?alt=media` with headers recorded from staging
 * (fixtures/gcs-media/response-headers.json), streaming each body in two
 * packets. The Storage client uses a
 * custom endpoint and a pre-set token, so nothing leaves the machine.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { CRC32C, Storage } from '@google-cloud/storage'
import { OAuth2Client } from 'google-auth-library'
import { censusObjects, gateBucket, rankHistoryBucket } from '../gcsMedia.js'
import { pullRankHistory, type RankHistoryBucket } from '../rankHistoryPull.js'
import { readMetadataForDates } from '../gcsHelpers.js'
import { CONCURRENCY, mapLimit } from '../promotionContentGateIo.js'

const RECORDED = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, 'fixtures/gcs-media/response-headers.json'),
    'utf-8'
  )
) as Record<
  'gzipStored' | 'identityStored',
  { headers: Record<string, string> }
>

const OBJECTS = 40
const BUCKET = 'media-test-bucket'

interface Stored {
  bytes: Buffer
  gzip: boolean
}

const objects = new Map<string, Stored>()

/**
 * A second bucket for the rank-history pull (#2029): gzip-stored
 * `snapshots/{date}/all-districts-rankings.json`, served to `getFiles` as a
 * JSON-API listing and to `?alt=media` like the gate's objects.
 */
const RANK_BUCKET = 'rank-test-bucket'
const RANK_DATES = 12
const rankObjects = new Map<string, Stored & { plain: Buffer }>()

function hashHeader(bytes: Buffer): string {
  const crc = new CRC32C()
  crc.update(bytes)
  const md5 = createHash('md5').update(bytes).digest('base64')
  return `crc32c=${crc.toString()},md5=${md5}`
}

/** How many of the next media responses to deliver as one coalesced read. */
let coalesceNext = 0

/**
 * `?alt=media` as GCS answers it with Accept-Encoding: gzip: a gzip-stored
 * object is served as stored with `content-encoding: gzip`; an identity
 * object without it. Only the recorded header names are sent.
 */
function serveMedia(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const match = /\/b\/([^/]+)\/o\/(.+)$/.exec(url.pathname)
  const name = match ? decodeURIComponent(match[2]!) : ''
  const listing = /\/b\/([^/]+)\/o$/.exec(url.pathname)
  if (listing && listing[1] === RANK_BUCKET) {
    const items = [...rankObjects.keys()].map(n => ({
      name: n,
      bucket: RANK_BUCKET,
    }))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ kind: 'storage#objects', items }))
    return
  }
  if (listing && listing[1] === BUCKET) {
    const prefix = url.searchParams.get('prefix') ?? ''
    const items = [...objects.entries()]
      .filter(([n]) => n.startsWith(prefix))
      .map(([n, o]) => ({
        name: n,
        bucket: BUCKET,
        size: String(o.bytes.length),
      }))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ kind: 'storage#objects', items }))
    return
  }
  const stored =
    match && match[1] === RANK_BUCKET
      ? rankObjects.get(name)
      : objects.get(name)
  if (!match || url.searchParams.get('alt') !== 'media' || !stored) {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 404, message: 'Not Found' } }))
    return
  }
  const recorded = stored.gzip
    ? RECORDED.gzipStored.headers
    : RECORDED.identityStored.headers
  const headers: Record<string, string> = {
    ...recorded,
    'x-goog-hash': hashHeader(stored.bytes),
    'x-goog-stored-content-length': String(stored.bytes.length),
    'content-length': String(stored.bytes.length),
  }
  res.writeHead(200, headers)
  // Deliver the body in two packets, as a real network does. Sent in one
  // write, the SDK's first pipeline finishes before teeny's attaches and the
  // listeners never coexist (measured: 0 warnings vs 2 per object).
  res.write(stored.bytes.subarray(0, 8))
  setTimeout(() => res.end(stored.bytes.subarray(8)), 10)
  if (coalesceNext > 0) {
    // Simulate a loaded machine: the server and the client share this event
    // loop, so a stall here makes the 10 ms timer above overdue before the
    // client reads the first packet. Both packets then arrive in one read.
    coalesceNext--
    const until = Date.now() + 30
    while (Date.now() < until) {
      /* stall the loop */
    }
  }
}

let server: http.Server
let storage: Storage

beforeAll(async () => {
  for (let i = 0; i < OBJECTS; i++) {
    const body = Buffer.from(
      JSON.stringify({ object: i, pad: 'x'.repeat(2000 + i) })
    )
    objects.set(`snapshots/2026-10-11/analytics/district_${i}.json`, {
      bytes: gzipSync(body),
      gzip: true,
    })
    const date = `2026-09-${String((i % 28) + 1).padStart(2, '0')}-${i}`
    objects.set(`raw-csv/${date}/metadata.json`, {
      bytes: Buffer.from(
        JSON.stringify({ isClosingPeriod: i % 2 === 0, dataMonth: '2026-09' })
      ),
      gzip: false,
    })
  }
  for (let i = 0; i < RANK_DATES; i++) {
    const plain = Buffer.from(
      JSON.stringify({ rankings: [{ districtId: String(i), rank: i + 1 }] })
    )
    const date = `2026-09-${String(i + 1).padStart(2, '0')}`
    rankObjects.set(`snapshots/${date}/all-districts-rankings.json`, {
      bytes: gzipSync(plain),
      gzip: true,
      plain,
    })
  }
  server = http.createServer(serveMedia)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const token = new OAuth2Client()
  token.setCredentials({
    access_token: 'test-token',
    expiry_date: Date.now() + 3_600_000,
  })
  storage = new Storage({
    apiEndpoint: `http://127.0.0.1:${port}`,
    projectId: 'test-project',
    authClient: token,
  })
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
})

/**
 * Run `fn` and count our warnings. No wall-clock window (#3004): Node emits a
 * MaxListenersExceededWarning from process.nextTick when the 11th listener is
 * added, which happens while the download is in flight, so every warning has
 * fired before `fn` resolves. One setImmediate drains anything still queued.
 */
async function countListenerWarnings(
  fn: (current: () => number) => Promise<unknown>
) {
  let count = 0
  const onWarning = (w: Error) => {
    if (w.name === 'MaxListenersExceededWarning') count++
  }
  process.on('warning', onWarning)
  try {
    await fn(() => count)
    await new Promise(resolve => setImmediate(resolve))
  } finally {
    process.off('warning', onWarning)
  }
  return count
}

/**
 * Harness check that the SDK path trips the warning. An object trips it only
 * when its two packets arrive in separate reads, and on a loaded machine they
 * can arrive in one (#3004), so the count per object is 0 or 2, never fixed.
 * The invariant: one SDK download trips it, as exactly 2 warnings (error and
 * close, per response). Download distinct objects one at a time until one
 * trips; fail, naming how many were tried, if none of `names` does.
 */
async function downloadUntilTripped(
  names: string[],
  download: (name: string) => Promise<unknown>
) {
  let tried = 0
  const warnings = await countListenerWarnings(async current => {
    for (const n of names) {
      tried++
      await download(n)
      await new Promise(resolve => setImmediate(resolve))
      if (current() > 0) return
    }
  })
  return { warnings, tried }
}

const gzipNames = () =>
  [...objects.entries()].filter(([, o]) => o.gzip).map(([n]) => n)

describe('GCS media reads (#1729)', () => {
  it('harness: the SDK stream download trips the warning on this server (so the checks below are not vacuous)', async () => {
    const bucket = storage.bucket(BUCKET)
    const { warnings, tried } = await downloadUntilTripped(gzipNames(), n =>
      bucket.file(n).download({ decompress: false })
    )
    // 2 for the tripping object (error + close): per-response, not shared.
    expect(warnings, `no SDK download of ${tried} tripped it`).toBe(2)
  })

  it('harness: still trips the warning when the first response arrives in one read (a loaded machine, #3004)', async () => {
    const bucket = storage.bucket(BUCKET)
    coalesceNext = 1
    try {
      const { warnings, tried } = await downloadUntilTripped(gzipNames(), n =>
        bucket.file(n).download({ decompress: false })
      )
      // The coalesced first response trips nothing, so a later one must.
      expect(tried).toBeGreaterThanOrEqual(2)
      expect(warnings).toBe(2)
    } finally {
      coalesceNext = 0
    }
  })

  it('content gate reads 40 objects at CONCURRENCY with no MaxListenersExceededWarning, returning stored gzip bytes', async () => {
    const bucket = gateBucket(storage, BUCKET)
    const names = gzipNames()
    let read: Uint8Array[] = []
    const warnings = await countListenerWarnings(async () => {
      read = await mapLimit(names, CONCURRENCY, async n => {
        const [bytes] = await bucket.file(n).download({ decompress: false })
        return bytes
      })
    })
    expect(warnings).toBe(0)
    expect(read).toHaveLength(names.length)
    names.forEach((n, i) => {
      // Stored bytes, not decoded: the gate checks the gzip layer itself.
      expect(Buffer.from(read[i]!).equals(objects.get(n)!.bytes)).toBe(true)
      expect(JSON.parse(gunzipSync(read[i]!).toString('utf-8')).object).toBe(i)
    })
  })

  it('readMetadataForDates (closing-registry steps) reads 40 dates with no MaxListenersExceededWarning', async () => {
    const dates = [...objects.keys()]
      .filter(n => n.startsWith('raw-csv/'))
      .map(n => n.split('/')[1]!)
    let entries: Awaited<ReturnType<typeof readMetadataForDates>> = []
    const warnings = await countListenerWarnings(async () => {
      entries = await readMetadataForDates(storage, BUCKET, dates)
    })
    expect(warnings).toBe(0)
    expect(entries.every(e => e.metadataFound)).toBe(true)
    expect(entries.map(e => e.isClosingPeriod)).toEqual(
      dates.map((_, i) => i % 2 === 0)
    )
  })

  it('a missing object rejects in the gate path and is metadataFound:false in readMetadataForDates', async () => {
    const bucket = gateBucket(storage, BUCKET)
    await expect(
      bucket.file('snapshots/missing.json').download({ decompress: false })
    ).rejects.toThrow()
    const [entry] = await readMetadataForDates(storage, BUCKET, ['1999-01-01'])
    expect(entry).toMatchObject({ metadataFound: false })
  })
})

/** Pull every rankings file into a fresh temp dir; return dir + warnings. */
async function pullInto(bucket: RankHistoryBucket) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-pull-'))
  const warnings = await countListenerWarnings(() =>
    pullRankHistory(bucket, dir, { concurrency: 1 })
  )
  return { dir, warnings }
}

describe('rank-history pull reads (#2029)', () => {
  it('harness: the SDK bucket trips the warning on the rank-history pull (2 per object)', async () => {
    // As above: an object whose packets coalesce trips nothing, so the count is
    // an even number up to 2 per object; 0 means the harness is blind.
    const { dir, warnings } = await pullInto(
      storage.bucket(RANK_BUCKET) as unknown as RankHistoryBucket
    )
    fs.rmSync(dir, { recursive: true, force: true })
    expect(warnings).toBeGreaterThanOrEqual(2)
    expect(warnings).toBeLessThanOrEqual(RANK_DATES * 2)
    expect(warnings % 2).toBe(0)
  })

  it('harness: still trips the warning when the first rank response arrives in one read (#3004)', async () => {
    coalesceNext = 1
    try {
      const { dir, warnings } = await pullInto(
        storage.bucket(RANK_BUCKET) as unknown as RankHistoryBucket
      )
      fs.rmSync(dir, { recursive: true, force: true })
      // The first date trips nothing; the rest trip 2 each unless load also
      // coalesced them, so the count is even and between 2 and 2 per other date.
      expect(warnings).toBeGreaterThanOrEqual(2)
      expect(warnings).toBeLessThanOrEqual((RANK_DATES - 1) * 2)
      expect(warnings % 2).toBe(0)
    } finally {
      coalesceNext = 0
    }
  })

  it('rankHistoryBucket pulls every date with no MaxListenersExceededWarning, writing the decompressed JSON', async () => {
    const { dir, warnings } = await pullInto(
      rankHistoryBucket(storage, RANK_BUCKET)
    )
    try {
      expect(warnings).toBe(0)
      const files = fs.readdirSync(dir).sort()
      expect(files).toHaveLength(RANK_DATES)
      for (const [name, o] of rankObjects) {
        const date = name.split('/')[1]!
        // Same bytes the SDK's default download({ destination }) writes:
        // the gzip layer inflated.
        expect(
          fs.readFileSync(path.join(dir, `${date}.json`)).equals(o.plain)
        ).toBe(true)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rankHistoryBucket rejects a missing object (the pull stays fail-closed)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rank-pull-'))
    try {
      await expect(
        rankHistoryBucket(storage, RANK_BUCKET)
          .file('snapshots/1999-01-01/all-districts-rankings.json')
          .download({ destination: path.join(dir, 'x.json') })
      ).rejects.toThrow()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('location census reads (#3535)', () => {
  it('reads every snapshot object with no MaxListenersExceededWarning, returning stored gzip bytes', async () => {
    const census = await censusObjects(storage, BUCKET)
    const gz = census.filter(o => o.name.startsWith('snapshots/'))
    expect(gz).toHaveLength(OBJECTS)
    let read: Buffer[] = []
    const warnings = await countListenerWarnings(async () => {
      read = await mapLimit(gz, CONCURRENCY, o => o.read())
    })
    expect(warnings).toBe(0)
    gz.forEach((o, i) => {
      expect(read[i]!.equals(objects.get(o.name)!.bytes)).toBe(true)
    })
  })
})

/**
 * The runners build their buckets; an SDK `storage.bucket()` handed straight
 * to the gate or the pull brings back the SDK stream download and its
 * warnings (#2029: 426 lines in run 38539146918). Each runner must take its
 * bucket from gcsMedia.
 */
describe('pipeline runners read through gcsMedia (#2029)', () => {
  const RUNNERS = [
    'scripts/promotion-content-gate.ts',
    'scripts/date-completeness-gate.ts',
    'scripts/pull-rank-history.ts',
    'scripts/location-census.ts',
  ]
  it.each(RUNNERS)('%s builds no SDK bucket of its own', runner => {
    const src = fs.readFileSync(path.resolve(process.cwd(), runner), 'utf-8')
    expect(src).toMatch(/from '\.\/lib\/gcsMedia\.js'/)
    expect(src).not.toMatch(/\.bucket\(/)
  })
})
