/**
 * #3529: the location rewrite can also clean the staging bucket.
 *
 * Staging (toast-stats-data-staging, public at cdn-staging.taverns.red) holds
 * the same location text as prod. The COO's decision: run the same rewrite
 * there, with no backup, because prod's backup already holds the originals
 * and staging is derived. What these prove:
 * - the CLI defaults to prod, and prod keeps its backup: --no-backup is
 *   refused unless the bucket is staging, and staging is refused without it;
 * - each target has its own confirmation phrase, and neither works for the
 *   other;
 * - a staging writing run never calls backup, still writes with
 *   ifGenerationMatch, and reports the staging bucket;
 * - the library refuses a run with no backup on any bucket but staging.
 */

import { describe, it, expect } from 'vitest'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import type { StoredObjectMeta, WriteMetadata } from '../stripClubContact.js'
import {
  CONFIRM_PHRASE,
  PROD_BUCKET,
  STAGING_BUCKET,
  STAGING_CONFIRM_PHRASE,
  renderMarkdown,
  runRewrite,
  type RewriteIo,
} from '../locationRewrite.js'
import { parseRewriteArgs } from '../locationRewriteArgs.js'
import { locationRewriteBucket } from '../gcsMedia.js'
import type { Storage } from '@google-cloud/storage'

const STAMP = '20261210T120000Z'
const OUT = ['--out-dir', '/tmp/x']

const ok = (argv: string[]) => {
  const r = parseRewriteArgs(argv)
  if (!r.ok) throw new Error(`expected ok, got usage: ${r.usage}`)
  return r.args
}
const refused = (argv: string[]) => {
  const r = parseRewriteArgs(argv)
  expect(r.ok, argv.join(' ')).toBe(false)
  return r.ok ? '' : r.usage
}

describe('the target phrases and buckets (#3529)', () => {
  it('names the staging bucket and a phrase of its own', () => {
    expect(STAGING_BUCKET).toBe('toast-stats-data-staging')
    expect(PROD_BUCKET).toBe('toast-stats-data-ca')
    expect(CONFIRM_PHRASE).toBe('blank location in prod')
    expect(STAGING_CONFIRM_PHRASE).toBe('blank location in staging')
  })
})

describe('parseRewriteArgs: prod keeps its backup (#3529)', () => {
  it('defaults to prod with a backup, as before', () => {
    const a = ok([...OUT])
    expect(a.target).toBe('prod')
    expect(a.bucket).toBe(PROD_BUCKET)
    expect(a.backup).toBe(true)
    expect(a.execute).toBe(false)
    expect(a.backupStamp).toBeNull()
  })

  it('accepts the prod writing run it always did', () => {
    const a = ok([
      ...OUT,
      '--execute',
      '--confirm',
      CONFIRM_PHRASE,
      '--backup-stamp',
      STAMP,
    ])
    expect(a).toMatchObject({
      target: 'prod',
      bucket: PROD_BUCKET,
      backup: true,
      execute: true,
      backupStamp: STAMP,
    })
    expect(ok([...OUT, '--bucket', 'prod']).bucket).toBe(PROD_BUCKET)
  })

  it('refuses --no-backup on prod, dry run or not', () => {
    expect(refused([...OUT, '--no-backup'])).toMatch(/--no-backup/)
    expect(refused([...OUT, '--bucket', 'prod', '--no-backup'])).toMatch(
      /--no-backup/
    )
    expect(
      refused([
        ...OUT,
        '--bucket',
        'prod',
        '--no-backup',
        '--execute',
        '--confirm',
        CONFIRM_PHRASE,
        '--backup-stamp',
        STAMP,
      ])
    ).toMatch(/--no-backup/)
  })

  it('refuses the staging phrase for prod, naming the prod phrase', () => {
    expect(
      refused([
        ...OUT,
        '--execute',
        '--confirm',
        STAGING_CONFIRM_PHRASE,
        '--backup-stamp',
        STAMP,
      ])
    ).toMatch(/--execute on prod needs the confirmation phrase for prod/)
  })

  it('still needs a backup stamp to write prod', () => {
    expect(refused([...OUT, '--execute', '--confirm', CONFIRM_PHRASE])).toMatch(
      /--execute needs --backup-stamp YYYYMMDDTHHMMSSZ/
    )
    expect(
      refused([
        ...OUT,
        '--execute',
        '--confirm',
        CONFIRM_PHRASE,
        '--backup-stamp',
        '2026-12-10',
      ])
    ).toMatch(/--backup-stamp/)
  })

  it('refuses any other bucket name', () => {
    for (const name of [
      'toast-stats-data-ca',
      'toast-stats-data-staging',
      '',
    ]) {
      expect(refused([...OUT, '--bucket', name]), name).toMatch(
        /--bucket must be prod or staging/
      )
    }
    expect(refused([...OUT, '--bucket'])).toMatch(
      /--bucket must be prod or staging/
    )
  })
})

describe('parseRewriteArgs: staging runs with no backup (#3529)', () => {
  it('takes staging with --no-backup, dry run by default', () => {
    const a = ok([...OUT, '--bucket', 'staging', '--no-backup'])
    expect(a).toMatchObject({
      target: 'staging',
      bucket: STAGING_BUCKET,
      backup: false,
      execute: false,
      backupStamp: null,
    })
  })

  it('refuses staging without --no-backup: the backup prefix is prod-only', () => {
    expect(refused([...OUT, '--bucket', 'staging'])).toMatch(/--no-backup/)
  })

  it('writes staging with its own phrase and no backup stamp', () => {
    const a = ok([
      ...OUT,
      '--bucket',
      'staging',
      '--no-backup',
      '--execute',
      '--confirm',
      STAGING_CONFIRM_PHRASE,
    ])
    expect(a).toMatchObject({ execute: true, backup: false, backupStamp: null })
  })

  it('refuses the prod phrase for staging, naming the staging phrase', () => {
    const usage = refused([
      ...OUT,
      '--bucket',
      'staging',
      '--no-backup',
      '--execute',
      '--confirm',
      CONFIRM_PHRASE,
    ])
    expect(usage).toMatch(
      /--execute on staging needs the confirmation phrase for staging/
    )
  })
})

// ── The runner on staging, over an in-memory bucket ──────────────────────

const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64')

class Bucket implements RewriteIo {
  constructor(readonly bucket: string = STAGING_BUCKET) {}
  objects = new Map<string, { bytes: Buffer; generation: number }>()
  calls: string[] = []
  next = 500

  put(name: string, value: unknown): void {
    const bytes = gzipSync(Buffer.from(JSON.stringify(value, null, 2)))
    this.objects.set(name, { bytes, generation: this.next++ })
  }

  meta(name: string, o: { bytes: Buffer; generation: number }) {
    return {
      name,
      generation: String(o.generation),
      md5Hash: md5(o.bytes),
      size: String(o.bytes.length),
      contentType: 'application/json',
      contentEncoding: 'gzip',
    } satisfies StoredObjectMeta
  }

  async list(prefix: string) {
    this.calls.push(`list ${prefix}`)
    return [...this.objects]
      .filter(([n]) => n.startsWith(prefix))
      .map(([n, o]) => this.meta(n, o))
  }

  async read(name: string, generation: string) {
    this.calls.push(`read ${name}@${generation}`)
    return this.objects.get(name)!.bytes
  }

  async backup(name: string): Promise<StoredObjectMeta> {
    this.calls.push(`backup ${name}`)
    throw new Error('staging must never back up')
  }

  async write(
    name: string,
    bytes: Buffer,
    _metadata: WriteMetadata,
    ifGenerationMatch: string
  ) {
    this.calls.push(`write ${name} if ${ifGenerationMatch}`)
    const o = this.objects.get(name)!
    if (String(o.generation) !== ifGenerationMatch) {
      throw Object.assign(new Error('precondition'), { code: 412 })
    }
    const stored = { bytes, generation: this.next++ }
    this.objects.set(name, stored)
    return {
      ...this.meta(name, stored),
      contentType: _metadata.contentType,
      contentEncoding: _metadata.contentEncoding,
    }
  }
}

const DISTRICT = 'snapshots/2026-10-11/district_61.json'
const seed = (bucket: string = STAGING_BUCKET) => {
  const b = new Bucket(bucket)
  b.put(DISTRICT, {
    data: { clubs: [{ clubId: '1', location: 'a person' }] },
  })
  return b
}
const log = () => undefined

describe('runRewrite on staging: no backup (#3529)', () => {
  it('rewrites with ifGenerationMatch and never calls backup', async () => {
    const b = seed()
    const gen = String(b.objects.get(DISTRICT)!.generation)
    const { summary, rows } = await runRewrite(b, {
      from: null,
      to: null,
      families: ['district'],
      dryRun: false,
      backupStamp: null,
      bucket: STAGING_BUCKET,
      backup: false,
      log,
    })
    expect(b.calls.filter(c => c.startsWith('backup'))).toEqual([])
    expect(b.calls).toContain(`write ${DISTRICT} if ${gen}`)
    expect(summary.total.rewritten).toBe(1)
    expect(summary.bucket).toBe(STAGING_BUCKET)
    expect(summary.backupPrefix).toBeNull()
    expect(rows[0]!.backupObject).toBe('')
    expect(renderMarkdown(summary)).toContain(STAGING_BUCKET)
    expect(renderMarkdown(summary)).toMatch(/no backup/i)
  })

  it('logs the bucket it works on', async () => {
    const lines: string[] = []
    await runRewrite(seed(), {
      from: null,
      to: null,
      families: ['district'],
      dryRun: true,
      backupStamp: null,
      bucket: STAGING_BUCKET,
      backup: false,
      log: l => void lines.push(l),
    })
    expect(lines[0]).toContain(`gs://${STAGING_BUCKET}`)
  })

  it('refuses a run with no backup on the prod io, labelled or not', async () => {
    for (const bucket of [PROD_BUCKET, undefined]) {
      const b = seed(PROD_BUCKET)
      await expect(
        runRewrite(b, {
          from: null,
          to: null,
          families: ['district'],
          dryRun: false,
          backupStamp: STAMP,
          bucket,
          backup: false,
          log,
        })
      ).rejects.toThrow()
      expect(b.calls).toEqual([])
    }
  })
})

describe('runRewrite: the no-backup guard reads the io bucket (#3529)', () => {
  it('refuses a staging-labelled run whose io points at prod, dry run or not', async () => {
    for (const dryRun of [true, false]) {
      const b = seed(PROD_BUCKET)
      await expect(
        runRewrite(b, {
          from: null,
          to: null,
          families: ['district'],
          dryRun,
          backupStamp: null,
          bucket: STAGING_BUCKET,
          backup: false,
          log,
        }),
        `dryRun=${dryRun}`
      ).rejects.toThrow()
      expect(b.calls, `dryRun=${dryRun}`).toEqual([])
    }
  })

  it('refuses a run with no backup when the io names no bucket', async () => {
    const b = seed()
    const io: RewriteIo = {
      list: p => b.list(p),
      read: (n, g) => b.read(n, g),
      backup: n => b.backup(n),
      write: (n, x, m, g) => b.write(n, x, m, g),
    }
    for (const dryRun of [true, false]) {
      await expect(
        runRewrite(io, {
          from: null,
          to: null,
          families: ['district'],
          dryRun,
          backupStamp: null,
          backup: false,
          log,
        })
      ).rejects.toThrow()
    }
    expect(b.calls).toEqual([])
  })

  it('takes the bucket from the io when the label is left out', async () => {
    const { summary } = await runRewrite(seed(), {
      from: null,
      to: null,
      families: ['district'],
      dryRun: false,
      backupStamp: null,
      backup: false,
      log,
    })
    expect(summary.bucket).toBe(STAGING_BUCKET)
    expect(summary.total.rewritten).toBe(1)
  })

  it('the GCS io names the bucket it was built for', () => {
    const storage = { bucket: () => ({}) } as unknown as Storage
    expect(locationRewriteBucket(storage, STAGING_BUCKET, 'b').bucket).toBe(
      STAGING_BUCKET
    )
    expect(locationRewriteBucket(storage, PROD_BUCKET, 'b').bucket).toBe(
      PROD_BUCKET
    )
  })
})
