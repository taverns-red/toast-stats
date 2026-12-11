/**
 * #3080: the archive's and the drill's bucket operations, through the REAL
 * SDK transport against a local server speaking the JSON API. Nothing leaves
 * the machine.
 *
 * The writer's grant is create only under raw-csv-archive/, so every copy
 * and the manifest carry ifGenerationMatch=0 (a continued rewrite included),
 * and a copy hands back its own hashes from the response. The drill deletes
 * only at the generation it restored.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'
import { Storage } from '@google-cloud/storage'
import { OAuth2Client } from 'google-auth-library'
import { rawCsvArchiveBucket, restoreDrillBucket } from '../gcsMedia.js'

const SRC = 'staging-bucket'
const DST = 'backup-bucket'

interface Obj {
  bytes: Buffer
  generation: number
}
const buckets = new Map<string, Map<string, Obj>>()
const requests: Array<{
  method: string
  path: string
  query: Record<string, string>
  body: Buffer
}> = []
let tokenFirst = false
let nextGen = 100

const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64')
const resource = (bucket: string, name: string, o: Obj) => ({
  kind: 'storage#object',
  bucket,
  name,
  generation: String(o.generation),
  size: String(o.bytes.length),
  md5Hash: md5(o.bytes),
  crc32c: `crc-${md5(o.bytes).slice(0, 6)}`,
})
const bucket = (b: string) => {
  if (!buckets.has(b)) buckets.set(b, new Map())
  return buckets.get(b)!
}

function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  const chunks: Buffer[] = []
  req.on('data', c => chunks.push(c as Buffer))
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const query = Object.fromEntries(url.searchParams.entries())
    const body = Buffer.concat(chunks)
    requests.push({ method: req.method ?? '', path: url.pathname, query, body })
    const json = (status: number, b: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(b))
    }
    const err = (code: number) =>
      json(code, { error: { code, message: 'Jane Member says no' } })

    let m = /^\/storage\/v1\/b\/([^/]+)\/o$/.exec(url.pathname)
    if (req.method === 'GET' && m) {
      const b = bucket(m[1]!)
      const prefix = query.prefix ?? ''
      const names = [...b.keys()].filter(n => n.startsWith(prefix)).sort()
      if (query.delimiter === '/') {
        const prefixes = [
          ...new Set(
            names
              .map(n => n.slice(prefix.length))
              .filter(r => r.includes('/'))
              .map(r => prefix + r.slice(0, r.indexOf('/') + 1))
          ),
        ].sort()
        // Two pages: the first prefix alone, then the rest.
        if (query.pageToken === undefined && prefixes.length > 1) {
          json(200, { prefixes: prefixes.slice(0, 1), nextPageToken: 'p2' })
        } else {
          json(200, {
            prefixes: query.pageToken ? prefixes.slice(1) : prefixes,
          })
        }
        return
      }
      const items = names.map(n => resource(m![1]!, n, b.get(n)!))
      if (query.pageToken === undefined && items.length > 1) {
        json(200, { items: items.slice(0, 1), nextPageToken: 'p2' })
      } else {
        json(200, { items: query.pageToken ? items.slice(1) : items })
      }
      return
    }

    m =
      /^\/storage\/v1\/b\/([^/]+)\/o\/([^/]+)\/rewriteTo\/b\/([^/]+)\/o\/(.+)$/.exec(
        url.pathname
      )
    if (req.method === 'POST' && m) {
      const o = bucket(m[1]!).get(decodeURIComponent(m[2]!))
      const destBucket = bucket(m[3]!)
      const destName = decodeURIComponent(m[4]!)
      if (!o || query.sourceGeneration !== String(o.generation)) return err(404)
      if (query.ifGenerationMatch === '0' && destBucket.has(destName))
        return err(412)
      if (tokenFirst && query.rewriteToken === undefined) {
        json(200, { done: false, rewriteToken: 'tok-1' })
        return
      }
      const copy = { bytes: o.bytes, generation: ++nextGen }
      destBucket.set(destName, copy)
      json(200, { done: true, resource: resource(m[3]!, destName, copy) })
      return
    }

    m = /^\/upload\/storage\/v1\/b\/([^/]+)\/o$/.exec(url.pathname)
    if (req.method === 'POST' && m) {
      const b = bucket(m[1]!)
      const name = query.name ?? ''
      if (query.ifGenerationMatch === '0' && b.has(name)) return err(412)
      const o = { bytes: body, generation: ++nextGen }
      b.set(name, o)
      json(200, resource(m[1]!, name, o))
      return
    }

    m = /^\/storage\/v1\/b\/([^/]+)\/o\/(.+)$/.exec(url.pathname)
    if (m) {
      const b = bucket(m[1]!)
      const name = decodeURIComponent(m[2]!)
      const o = b.get(name)
      if (!o) return err(404)
      if (req.method === 'DELETE') {
        if (
          query.ifGenerationMatch !== undefined &&
          query.ifGenerationMatch !== String(o.generation)
        )
          return err(412)
        b.delete(name)
        res.writeHead(204)
        res.end()
        return
      }
      if (query.alt === 'media') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        res.end(o.bytes)
        return
      }
      json(200, resource(m[1]!, name, o))
      return
    }
    err(404)
  })
}

let server: http.Server
let storage: Storage

beforeAll(async () => {
  server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const auth = new OAuth2Client()
  auth.setCredentials({
    access_token: 't',
    expiry_date: Date.now() + 3_600_000,
  })
  storage = new Storage({
    apiEndpoint: `http://127.0.0.1:${port}`,
    projectId: 'test-project',
    authClient: auth,
  })
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
})

const put = (b: string, name: string, text: string) =>
  bucket(b).set(name, { bytes: Buffer.from(text), generation: ++nextGen })

beforeEach(() => {
  buckets.clear()
  requests.length = 0
  tokenFirst = false
  put(SRC, 'raw-csv/2026-12-08/all-districts.csv', 'a,b\n1,2\n')
  put(SRC, 'raw-csv/2026-12-08/metadata.json', '{}')
  put(SRC, 'raw-csv/2026-12-09/all-districts.csv', 'a,b\n3,4\n')
  put(SRC, 'snapshots/2026-12-09/x.json', '{}')
})

describe('rawCsvArchiveBucket (real SDK transport, local JSON API)', () => {
  it('lists the raw-csv date folders across pages', async () => {
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    expect(await io.listSourceDates()).toEqual(['2026-12-08', '2026-12-09'])
  })

  it('lists one date folder with generation, size, md5 and crc32c, across pages', async () => {
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    const got = await io.listSource('2026-12-08')
    expect(got.map(o => o.name)).toEqual([
      'raw-csv/2026-12-08/all-districts.csv',
      'raw-csv/2026-12-08/metadata.json',
    ])
    expect(got[0]).toMatchObject({
      size: '8',
      md5Hash: md5(Buffer.from('a,b\n1,2\n')),
    })
    expect(got[0]!.crc32c).toBeDefined()
    expect(got[0]!.generation).toMatch(/^\d+$/)
  })

  it('copies server side, pinned to the source generation, create only, also on a continued rewrite', async () => {
    tokenFirst = true
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    const src = bucket(SRC).get('raw-csv/2026-12-08/all-districts.csv')!
    const copy = await io.copy(
      'raw-csv/2026-12-08/all-districts.csv',
      String(src.generation),
      'raw-csv-archive/2026-12-08/all-districts.csv'
    )
    const rewrites = requests.filter(r => r.path.includes('/rewriteTo/'))
    expect(rewrites).toHaveLength(2)
    for (const r of rewrites) {
      expect(r.query).toMatchObject({
        sourceGeneration: String(src.generation),
        ifGenerationMatch: '0',
      })
    }
    expect(rewrites[0]!.path).toBe(
      `/storage/v1/b/${SRC}/o/${encodeURIComponent('raw-csv/2026-12-08/all-districts.csv')}/rewriteTo/b/${DST}/o/${encodeURIComponent('raw-csv-archive/2026-12-08/all-districts.csv')}`
    )
    expect(copy).toMatchObject({
      name: 'raw-csv-archive/2026-12-08/all-districts.csv',
      md5Hash: md5(src.bytes),
      size: '8',
    })
  })

  it('fails a copy onto an existing name with 412, without overwriting, and no message', async () => {
    put(DST, 'raw-csv-archive/2026-12-08/all-districts.csv', 'old')
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    const src = bucket(SRC).get('raw-csv/2026-12-08/all-districts.csv')!
    const e: { code?: number; message?: string } = await io
      .copy(
        'raw-csv/2026-12-08/all-districts.csv',
        String(src.generation),
        'raw-csv-archive/2026-12-08/all-districts.csv'
      )
      .then(() => ({}))
      .catch((x: unknown) => x as { code?: number; message?: string })
    expect(e).toMatchObject({ code: 412 })
    expect(String(e?.message)).not.toContain('Jane')
    expect(
      bucket(DST)
        .get('raw-csv-archive/2026-12-08/all-districts.csv')!
        .bytes.toString()
    ).toBe('old')
  })

  it('creates the manifest create-only, as JSON, under raw-csv-archive/<date>/', async () => {
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    await io.writeManifest('2026-12-08', Buffer.from('{"version":1}'))
    const up = requests.find(r => r.path.startsWith('/upload/'))!
    expect(up.query).toMatchObject({
      name: 'raw-csv-archive/2026-12-08/manifest.json',
      ifGenerationMatch: '0',
    })
    await expect(
      io.writeManifest('2026-12-08', Buffer.from('{}'))
    ).rejects.toMatchObject({ code: 412 })
    expect(
      bucket(DST)
        .get('raw-csv-archive/2026-12-08/manifest.json')!
        .bytes.toString()
    ).toBe('{"version":1}')
  })

  it('reads a manifest, or null when there is none', async () => {
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    expect(await io.readManifest('2026-12-08')).toBeNull()
    put(DST, 'raw-csv-archive/2026-12-08/manifest.json', '{"a":1}')
    expect((await io.readManifest('2026-12-08'))!.toString()).toBe('{"a":1}')
  })

  it("reads an archive object's metadata, or null", async () => {
    const io = rawCsvArchiveBucket(storage, SRC, DST)
    expect(await io.archivedObject('raw-csv-archive/x/a.csv')).toBeNull()
    put(DST, 'raw-csv-archive/x/a.csv', 'zz')
    expect(await io.archivedObject('raw-csv-archive/x/a.csv')).toMatchObject({
      size: '2',
      md5Hash: md5(Buffer.from('zz')),
    })
    const media = requests.filter(r => r.query.alt === 'media')
    expect(media).toEqual([])
  })
})

describe('restoreDrillBucket (real SDK transport, local JSON API)', () => {
  beforeEach(() => {
    put(DST, 'raw-csv-archive/2026-12-08/all-districts.csv', 'a,b\n1,2\n')
    put(DST, 'raw-csv-archive/2026-12-08/manifest.json', '{}')
    put(DST, 'raw-csv-archive/2026-12-09/all-districts.csv', 'a,b\n3,4\n')
    put(DST, 'location-3460-x/prod/a.json', '{}')
  })

  it('lists the archive date folders', async () => {
    const io = restoreDrillBucket(storage, DST)
    expect(await io.listArchiveDates()).toEqual(['2026-12-08', '2026-12-09'])
  })

  it('restores inside the bucket, create only, and deletes only at that generation', async () => {
    const io = restoreDrillBucket(storage, DST)
    const src = bucket(DST).get('raw-csv-archive/2026-12-08/all-districts.csv')!
    const copy = await io.restore(
      'raw-csv-archive/2026-12-08/all-districts.csv',
      String(src.generation),
      'drill/9-1/2026-12-08/all-districts.csv'
    )
    const rw = requests.find(r => r.path.includes('/rewriteTo/'))!
    expect(rw.query).toMatchObject({ ifGenerationMatch: '0' })
    expect(rw.path).toContain(`/rewriteTo/b/${DST}/o/`)
    expect(await io.listDrill('drill/9-1/')).toHaveLength(1)
    await io.remove(copy.name, copy.generation)
    const del = requests.find(r => r.method === 'DELETE')!
    expect(del.query).toMatchObject({ ifGenerationMatch: copy.generation })
    expect(await io.listDrill('drill/9-1/')).toEqual([])
  })
})
