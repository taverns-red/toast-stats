/**
 * #3080: the restore drill's bucket operations, through the REAL SDK
 * transport against a local server speaking the JSON API. Nothing leaves
 * the machine.
 *
 * The drill reads staging's date folders and the offsite bucket, and writes
 * only under drill/ in the backup bucket: every restore carries
 * ifGenerationMatch=0 (a continued rewrite included) and hands back its own
 * hashes, and every delete is at the generation it restored.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'
import { Storage } from '@google-cloud/storage'
import { OAuth2Client } from 'google-auth-library'
import { restoreDrillBucket } from '../gcsMedia.js'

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

const OFF = 'offsite-bucket'
const BUCKETS = { source: SRC, offsite: OFF, backup: DST }

describe('restoreDrillBucket (real SDK transport, local JSON API)', () => {
  beforeEach(() => {
    put(OFF, 'raw-csv/2026-12-08/all-districts.csv', 'a,b\n1,2\n')
    put(OFF, 'raw-csv/2026-12-08/metadata.json', '{}')
    put(OFF, 'raw-csv-manifests/2026-12-08.json', '{"m":8}')
    put(OFF, 'raw-csv-manifests/2026-12-09.json', '{"m":9}')
    put(OFF, 'raw-csv-manifests/notes.txt', 'x')
    put(DST, 'location-3460-x/prod/a.json', '{}')
  })

  it('lists the manifest dates in the offsite bucket across pages, and nothing else', async () => {
    const io = restoreDrillBucket(storage, BUCKETS)
    expect(await io.listManifestDates()).toEqual(['2026-12-08', '2026-12-09'])
    const lists = requests.filter(
      r => r.method === 'GET' && r.path === `/storage/v1/b/${OFF}/o`
    )
    expect(lists.length).toBeGreaterThan(1)
    expect(lists[0]!.query.prefix).toBe('raw-csv-manifests/')
  })

  it('lists the staging raw-csv date folders across pages', async () => {
    const io = restoreDrillBucket(storage, BUCKETS)
    expect(await io.listSourceDates()).toEqual(['2026-12-08', '2026-12-09'])
    const lists = requests.filter(r => r.path === `/storage/v1/b/${SRC}/o`)
    expect(lists.length).toBeGreaterThan(1)
    for (const l of lists) {
      expect(l.query).toMatchObject({ prefix: 'raw-csv/', delimiter: '/' })
    }
  })

  it('reads a manifest from the offsite bucket, or null when there is none', async () => {
    const io = restoreDrillBucket(storage, BUCKETS)
    expect((await io.readManifest('2026-12-08'))!.toString()).toBe('{"m":8}')
    expect(await io.readManifest('2026-12-07')).toBeNull()
  })

  it('lists one offsite date with generation, size, md5 and crc32c', async () => {
    const io = restoreDrillBucket(storage, BUCKETS)
    const got = await io.listOffsite('2026-12-08')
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

  it('restores from the offsite bucket into the backup bucket at the pinned generation, create only, also on a continued rewrite', async () => {
    tokenFirst = true
    const io = restoreDrillBucket(storage, BUCKETS)
    const src = bucket(OFF).get('raw-csv/2026-12-08/all-districts.csv')!
    const copy = await io.restore(
      'raw-csv/2026-12-08/all-districts.csv',
      String(src.generation),
      'drill/9-1/2026-12-08/all-districts.csv'
    )
    const rewrites = requests.filter(r => r.path.includes('/rewriteTo/'))
    expect(rewrites).toHaveLength(2)
    for (const r of rewrites) {
      expect(r.query).toMatchObject({
        sourceGeneration: String(src.generation),
        ifGenerationMatch: '0',
      })
      expect(r.path).toBe(
        `/storage/v1/b/${OFF}/o/${encodeURIComponent('raw-csv/2026-12-08/all-districts.csv')}/rewriteTo/b/${DST}/o/${encodeURIComponent('drill/9-1/2026-12-08/all-districts.csv')}`
      )
    }
    expect(copy).toMatchObject({ md5Hash: md5(src.bytes), size: '8' })
    expect(await io.listDrill('drill/9-1/')).toHaveLength(1)
    await io.remove(copy.name, copy.generation)
    const del = requests.find(r => r.method === 'DELETE')!
    expect(del.path.startsWith(`/storage/v1/b/${DST}/o/`)).toBe(true)
    expect(del.query).toMatchObject({ ifGenerationMatch: copy.generation })
    expect(await io.listDrill('drill/9-1/')).toEqual([])
  })

  it('fails a restore onto an existing drill name with 412 and no message', async () => {
    put(DST, 'drill/9-1/2026-12-08/all-districts.csv', 'old')
    const io = restoreDrillBucket(storage, BUCKETS)
    const src = bucket(OFF).get('raw-csv/2026-12-08/all-districts.csv')!
    const e: { code?: number; message?: string } = await io
      .restore(
        'raw-csv/2026-12-08/all-districts.csv',
        String(src.generation),
        'drill/9-1/2026-12-08/all-districts.csv'
      )
      .then(() => ({}))
      .catch((x: unknown) => x as { code?: number; message?: string })
    expect(e).toMatchObject({ code: 412 })
    expect(String(e.message)).not.toContain('Jane')
  })

  it('refuses to restore anything but raw-csv/, into anything but drill/, or to delete or list outside drill/', async () => {
    const io = restoreDrillBucket(storage, BUCKETS)
    expect(() =>
      io.restore('raw-csv-manifests/2026-12-08.json', '1', 'drill/9-1/x')
    ).toThrow()
    expect(() =>
      io.restore('raw-csv/2026-12-08/metadata.json', '1', 'raw-csv/x')
    ).toThrow()
    await expect(
      io.remove('location-3460-x/prod/a.json', '1')
    ).rejects.toThrow()
    await expect(io.listDrill('raw-csv/')).rejects.toThrow()
    expect(requests).toEqual([])
  })
})
