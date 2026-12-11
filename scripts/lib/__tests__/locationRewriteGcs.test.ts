/**
 * The location rewrite's backup copy (#3460), through the REAL SDK transport
 * against a local server speaking the JSON API. Nothing leaves the machine.
 *
 * The backup bucket grant is create only (roles/storage.objectCreator on
 * names starting location-3460-), so the copy must:
 * - be a server-side rewrite pinned to the listed source generation;
 * - carry ifGenerationMatch=0 on every call, including a continuation with a
 *   rewriteToken, so it can never overwrite;
 * - hand back the copy's own md5/crc32c from the rewrite response, because
 *   the job may not read the backup back.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createHash } from 'node:crypto'
import { Storage } from '@google-cloud/storage'
import { OAuth2Client } from 'google-auth-library'
import { locationRewriteBucket } from '../gcsMedia.js'

const SRC = 'src-bucket'
const DST = 'backup-bucket'
const NAME = 'snapshots/2026-10-11/district_61.json'
const BACKUP = `location-3460-20261210T120000Z/prod/${NAME}`

interface Obj {
  bytes: Buffer
  generation: number
}
const src = new Map<string, Obj>()
const dst = new Map<string, Obj>()
const rewrites: Array<{ path: string; query: Record<string, string> }> = []
let tokenFirst = false

const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64')
const resource = (bucket: string, name: string, o: Obj) => ({
  kind: 'storage#object',
  bucket,
  name,
  generation: String(o.generation),
  size: String(o.bytes.length),
  md5Hash: md5(o.bytes),
  crc32c: 'AAAAAA==',
  contentType: 'application/json',
  contentEncoding: 'gzip',
})

function handler(req: http.IncomingMessage, res: http.ServerResponse) {
  req.resume()
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (req.method === 'GET' && url.pathname === `/storage/v1/b/${SRC}/o`) {
      json(200, {
        kind: 'storage#objects',
        items: [...src].map(([n, o]) => resource(SRC, n, o)),
      })
      return
    }
    const m = new RegExp(
      `^/storage/v1/b/${SRC}/o/(.+)/rewriteTo/b/([^/]+)/o/(.+)$`
    ).exec(url.pathname)
    if (req.method === 'POST' && m) {
      const query = Object.fromEntries(url.searchParams.entries())
      rewrites.push({ path: url.pathname, query })
      const name = decodeURIComponent(m[1]!)
      const destName = decodeURIComponent(m[3]!)
      const o = src.get(name)
      if (!o || query.sourceGeneration !== String(o.generation)) {
        json(404, { error: { code: 404, message: 'No such object' } })
        return
      }
      if (query.ifGenerationMatch === '0' && dst.has(destName)) {
        json(412, { error: { code: 412, message: 'precondition' } })
        return
      }
      if (tokenFirst && query.rewriteToken === undefined) {
        json(200, {
          kind: 'storage#rewriteResponse',
          done: false,
          rewriteToken: 'tok-1',
        })
        return
      }
      const copy = { bytes: o.bytes, generation: 7 }
      dst.set(destName, copy)
      json(200, {
        kind: 'storage#rewriteResponse',
        done: true,
        resource: resource(m[2]!, destName, copy),
      })
      return
    }
    json(404, { error: { code: 404, message: 'Not Found' } })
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

beforeEach(() => {
  src.clear()
  dst.clear()
  rewrites.length = 0
  tokenFirst = false
  src.set(NAME, { bytes: Buffer.from('{"a":1}'), generation: 123 })
})

describe('locationRewriteBucket (real SDK transport, local JSON API)', () => {
  it('lists crc32c with the generation and md5', async () => {
    const io = locationRewriteBucket(storage, SRC, DST)
    const [meta] = await io.list('snapshots/')
    expect(meta).toMatchObject({
      name: NAME,
      generation: '123',
      md5Hash: md5(Buffer.from('{"a":1}')),
      crc32c: 'AAAAAA==',
    })
  })

  it('copies server-side, pinned to the source generation, create only', async () => {
    const io = locationRewriteBucket(storage, SRC, DST)
    const copy = await io.backup(NAME, '123', BACKUP)
    expect(rewrites).toHaveLength(1)
    expect(rewrites[0]!.path).toBe(
      `/storage/v1/b/${SRC}/o/${encodeURIComponent(NAME)}/rewriteTo/b/${DST}/o/${encodeURIComponent(BACKUP)}`
    )
    expect(rewrites[0]!.query).toMatchObject({
      sourceGeneration: '123',
      ifGenerationMatch: '0',
    })
    expect(copy).toMatchObject({
      name: BACKUP,
      md5Hash: md5(Buffer.from('{"a":1}')),
      crc32c: 'AAAAAA==',
      size: '7',
    })
  })

  it('keeps ifGenerationMatch=0 and the source generation on a continued rewrite', async () => {
    tokenFirst = true
    const io = locationRewriteBucket(storage, SRC, DST)
    await io.backup(NAME, '123', BACKUP)
    expect(rewrites).toHaveLength(2)
    expect(rewrites[1]!.query).toMatchObject({
      sourceGeneration: '123',
      ifGenerationMatch: '0',
      rewriteToken: 'tok-1',
    })
  })

  it('fails with 412 when the backup object exists, and does not overwrite it', async () => {
    dst.set(BACKUP, { bytes: Buffer.from('old'), generation: 1 })
    const io = locationRewriteBucket(storage, SRC, DST)
    await expect(io.backup(NAME, '123', BACKUP)).rejects.toMatchObject({
      code: 412,
    })
    expect(dst.get(BACKUP)!.bytes.toString()).toBe('old')
  })
})
