/**
 * readSnapshotSourceCsvDate (#3484): which raw a published month-end came
 * from. prune-daily-snapshots.ts keeps every closing date of a month when
 * this returns null, so every unreadable case must return null, not throw.
 *
 * Runs the real Storage client and transport against a local server that
 * answers `?alt=media` with headers recorded from staging
 * (fixtures/gcs-media/response-headers.json), as gcsMediaListeners does.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import * as http from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { Storage } from '@google-cloud/storage'
import { OAuth2Client } from 'google-auth-library'
import { readSnapshotSourceCsvDate } from '../gcsHelpers.js'

const RECORDED = JSON.parse(
  fs.readFileSync(
    path.resolve(__dirname, 'fixtures/gcs-media/response-headers.json'),
    'utf-8'
  )
) as Record<
  'gzipStored' | 'identityStored',
  { headers: Record<string, string> }
>

const BUCKET = 'source-date-test-bucket'
const objects = new Map<string, { bytes: Buffer; gzip: boolean }>()

function rankingsPath(date: string): string {
  return `snapshots/${date}/all-districts-rankings.json`
}

function serve(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const match = /\/b\/([^/]+)\/o\/(.+)$/.exec(url.pathname)
  const stored = match ? objects.get(decodeURIComponent(match[2]!)) : undefined
  if (!stored || url.searchParams.get('alt') !== 'media') {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { code: 404, message: 'Not Found' } }))
    return
  }
  const recorded = stored.gzip
    ? RECORDED.gzipStored.headers
    : RECORDED.identityStored.headers
  const headers: Record<string, string> = {
    ...recorded,
    'x-goog-stored-content-length': String(stored.bytes.length),
    'content-length': String(stored.bytes.length),
  }
  delete headers['x-goog-hash']
  res.writeHead(200, headers)
  res.end(stored.bytes)
}

let server: http.Server
let storage: Storage

beforeAll(async () => {
  const rankings = (sourceCsvDate: unknown) =>
    Buffer.from(JSON.stringify({ metadata: { sourceCsvDate }, rankings: [] }))

  objects.set(rankingsPath('2025-11-30'), {
    bytes: gzipSync(rankings('2025-12-03')),
    gzip: true,
  })
  objects.set(rankingsPath('2025-10-31'), {
    bytes: rankings('2025-11-04'),
    gzip: false,
  })
  objects.set(rankingsPath('2025-09-30'), {
    bytes: Buffer.from('{"metadata": {"sourceCsvDate": '),
    gzip: false,
  })
  objects.set(rankingsPath('2025-08-31'), {
    bytes: rankings('last Tuesday'),
    gzip: false,
  })
  objects.set(rankingsPath('2025-07-31'), {
    bytes: Buffer.from(JSON.stringify({ rankings: [] })),
    gzip: false,
  })

  server = http.createServer(serve)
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

describe('readSnapshotSourceCsvDate', () => {
  it('reads sourceCsvDate from a gzip-stored rankings file', async () => {
    await expect(
      readSnapshotSourceCsvDate(storage, BUCKET, '2025-11-30')
    ).resolves.toBe('2025-12-03')
  })

  it('reads sourceCsvDate from an identity-stored rankings file', async () => {
    await expect(
      readSnapshotSourceCsvDate(storage, BUCKET, '2025-10-31')
    ).resolves.toBe('2025-11-04')
  })

  it('returns null when the rankings file is missing', async () => {
    await expect(
      readSnapshotSourceCsvDate(storage, BUCKET, '2025-06-30')
    ).resolves.toBeNull()
  })

  it('returns null for malformed JSON', async () => {
    await expect(
      readSnapshotSourceCsvDate(storage, BUCKET, '2025-09-30')
    ).resolves.toBeNull()
  })

  it('returns null when sourceCsvDate is not a YYYY-MM-DD date', async () => {
    await expect(
      readSnapshotSourceCsvDate(storage, BUCKET, '2025-08-31')
    ).resolves.toBeNull()
  })

  it('returns null when metadata has no sourceCsvDate', async () => {
    await expect(
      readSnapshotSourceCsvDate(storage, BUCKET, '2025-07-31')
    ).resolves.toBeNull()
  })
})
