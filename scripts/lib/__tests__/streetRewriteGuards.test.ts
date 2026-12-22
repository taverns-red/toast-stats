/**
 * #3593: one test per guard of the street rewrite, each red when its guard is
 * removed. Synthetic files and an in-memory bucket only.
 */

import { describe, it, expect, afterEach, vi } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import type { StoredObjectMeta, WriteMetadata } from '../stripClubContact.js'
import {
  PROD_BUCKET,
  STAGING_BUCKET,
  type RewriteIo,
} from '../locationRewrite.js'
import {
  currentGate,
  parseStreetArgs,
  rewriteStreetObject,
  runStreetRewrite,
} from '../streetRewrite.js'
import { main as rewriteMain } from '../../street-rewrite.js'
import { main as censusMain } from '../../restore-census.js'

const STREET = 'SENTINEL-12-Hidden-Lane'
const PATH = 'snapshots/2026-10-14/district_61.json'
const STAMP = '20261222T120000Z'
const body = () => ({
  districtId: '61',
  data: { clubs: [{ clubId: '1', address: { street: STREET, city: 'O' } }] },
})
const compact = (v: unknown) => Buffer.from(JSON.stringify(v))
const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64')

function bucket(name: string = PROD_BUCKET, bytes = compact(body())) {
  const calls: string[] = []
  const meta = (): StoredObjectMeta => ({
    name: PATH,
    generation: '1',
    size: String(bytes.length),
    md5Hash: md5(bytes),
    contentType: 'application/json',
    cacheControl: 'public, max-age=3600',
  })
  const io: RewriteIo = {
    bucket: name,
    list: async () => [meta()],
    read: async () => bytes,
    backup: async () => {
      calls.push('backup')
      return meta()
    },
    write: async (_n, out, metadata: WriteMetadata) => {
      calls.push('write')
      return { ...meta(), ...metadata, generation: '2', md5Hash: md5(out) }
    },
  }
  return { io, calls }
}

const run = (
  b: ReturnType<typeof bucket>,
  extra: Partial<Parameters<typeof runStreetRewrite>[1]> = {}
) =>
  runStreetRewrite(b.io, {
    from: null,
    to: null,
    families: 'all',
    dryRun: false,
    backupStamp: STAMP,
    roundCoordinates: false,
    log: () => {},
    ...extra,
  })

const failWith = (code: number) => async () => {
  throw Object.assign(new Error(STREET), { code })
}

describe('each post-check holds on its own (#3593)', () => {
  const outcome = (change: (v: unknown) => unknown) =>
    rewriteStreetObject(
      compact(body()),
      PATH,
      { roundCoordinates: false },
      change
    )

  it('the leaf diff refuses a change the walk should never make', () => {
    expect(
      outcome(() => ({
        districtId: '61',
        data: { clubs: [{ clubId: '1', address: {} }] },
      }))
    ).toEqual({ kind: 'skip', reason: 'unexpected-change' })
  })

  it('a street left in the bytes to be written is refused', () => {
    expect(outcome(v => v)).toEqual({
      kind: 'skip',
      reason: 'post-check-failed',
    })
  })

  it('a new contract issue is refused', () => {
    expect(outcome(() => ({ data: {} }))).toEqual({
      kind: 'skip',
      reason: 'schema-regression',
    })
  })
})

describe('each step of the run is checked (#3593)', () => {
  const only = async (b: ReturnType<typeof bucket>) => (await run(b)).rows[0]!

  it('rewrites when nothing is wrong', async () => {
    expect((await only(bucket())).action).toBe('rewritten')
  })

  it('refuses bytes that differ from the listed md5', async () => {
    const b = bucket()
    b.io.read = async () => compact({ ...body(), extra: 1 })
    expect(await only(b)).toMatchObject({
      action: 'error',
      reason: 'read-md5-mismatch',
    })
    expect(b.calls).toEqual([])
  })

  it('never writes over a backup that differs', async () => {
    const b = bucket()
    const real = b.io.backup
    b.io.backup = async (...a) => ({ ...(await real(...a)), md5Hash: 'x' })
    expect(await only(b)).toMatchObject({
      action: 'backup-failed',
      reason: 'backup-hash-mismatch',
    })
    expect(b.calls).toEqual(['backup'])
  })

  it('records a 412 as not rewritten', async () => {
    const b = bucket()
    b.io.write = failWith(412)
    expect((await only(b)).action).toBe('precondition-failed')
  })

  it.each([
    ['metadata', { contentType: 'text/plain' }, 'written-metadata-differs'],
    ['bytes', { md5Hash: 'x' }, 'written-md5-differs'],
  ])('checks the written %s', async (_l, wrong, reason) => {
    const b = bucket()
    const real = b.io.write
    b.io.write = async (...a) => ({ ...(await real(...a)), ...wrong })
    expect(await only(b)).toMatchObject({ action: 'error', reason })
  })

  it('refuses prod without a backup', async () => {
    const b = bucket()
    await expect(run(b, { backup: false })).rejects.toThrow(/staging/)
    expect(b.calls).toEqual([])
  })

  it('refuses a writing run with no stamp', async () => {
    const b = bucket()
    await expect(run(b, { backupStamp: null })).rejects.toThrow(/stamp/)
    expect(b.calls).toEqual([])
  })

  it('leaves out dates before from', async () => {
    const { summary } = await run(bucket(), {
      dryRun: true,
      from: '2026-10-15',
    })
    expect(summary.objectsInScope).toBe(0)
  })
})

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'street-3593-'))

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
})

const quiet = () => {
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
}

const exitOf = async (fn: () => Promise<void>): Promise<number> => {
  quiet()
  process.exitCode = undefined
  await fn()
  const code = Number(process.exitCode ?? 0)
  process.exitCode = undefined
  return code
}

const noFetch = async () => {
  throw new Error('no CDN in this test')
}

describe('scripts/street-rewrite.ts exit code and backup (#3593)', () => {
  const STAGING = ['--bucket', 'staging', '--no-backup']
  const WRITE = ['--execute', '--confirm', 'remove street in staging']
  const exit = (b: ReturnType<typeof bucket>, argv: string[] = []) =>
    exitOf(() =>
      rewriteMain([...STAGING, ...argv, '--out-dir', tmp()], {
        io: () => b.io,
        fetchObject: noFetch,
      })
    )

  it('exits 0 on a clean run, and staging takes no backup', async () => {
    const b = bucket(STAGING_BUCKET)
    expect(await exit(b, WRITE)).toBe(0)
    expect(b.calls).toEqual(['write'])
  })

  it('exits 1 when nothing is in scope', async () => {
    const b = bucket(STAGING_BUCKET)
    b.io.list = async () => []
    expect(await exit(b)).toBe(1)
  })

  it('fails the after-check when it read no file', async () => {
    const dir = tmp()
    const census = path.join(dir, 'census.json')
    fs.writeFileSync(
      census,
      JSON.stringify({ errors: 0, objectsInScope: 0, families: {} })
    )
    expect(
      await exitOf(() =>
        rewriteMain(['--check-census', census, '--out-dir', dir])
      )
    ).toBe(1)
  })

  it('exits 1 on a skipped object', async () => {
    const spaced = Buffer.from(`{ "address": {"street":"${STREET}"} }`)
    expect(await exit(bucket(STAGING_BUCKET, spaced))).toBe(1)
  })

  it('exits 1 on a failed read', async () => {
    const b = bucket(STAGING_BUCKET)
    b.io.read = failWith(500)
    expect(await exit(b)).toBe(1)
  })

  it('exits 1 when the generation changed', async () => {
    const b = bucket(STAGING_BUCKET)
    b.io.write = failWith(412)
    expect(await exit(b, WRITE)).toBe(1)
  })

  it('backs prod up through the CLI', async () => {
    const b = bucket()
    const code = await exitOf(() =>
      rewriteMain(
        [
          '--execute',
          '--confirm',
          'remove street in prod',
          '--backup-stamp',
          STAMP,
          '--round-coordinates',
          '--confirm-rounding',
          'round coordinates in prod',
          '--out-dir',
          tmp(),
        ],
        {
          io: () => b.io,
          fetchObject: noFetch,
          gate: {
            forwardRoundingMerged: true,
            checkSince: '2026-12-01',
            autoRestore: 'off',
            today: '2026-12-21',
          },
        }
      )
    )
    expect(code).toBe(0)
    expect(b.calls).toEqual(['backup', 'write'])
  })

  it('fails the after-check when the census could not read a file', async () => {
    const dir = tmp()
    const census = path.join(dir, 'census.json')
    fs.writeFileSync(
      census,
      JSON.stringify({ errors: 1, objectsInScope: 1, families: {} })
    )
    expect(
      await exitOf(() =>
        rewriteMain(['--check-census', census, '--out-dir', dir])
      )
    ).toBe(1)
  })
})

describe('scripts/restore-census.ts exit code and switch (#3593)', () => {
  const object = {
    name: PATH,
    size: 1,
    read: async () => compact(body()),
  }
  const exit = (since: string | null, dates = '2026-10-14') =>
    exitOf(() =>
      censusMain(['--dates', dates, '--out-dir', tmp()], {
        objects: async () => [object],
        since,
      })
    )

  it('exits 1 on a street with the check on, 0 with it off', async () => {
    expect(await exit('2026-12-01')).toBe(1)
    expect(await exit(null)).toBe(0)
  })

  it('refuses a date that does not exist', async () => {
    expect(await exit(null, '2026-13-45')).toBe(2)
  })
})

describe('the gate reads this run (#3593)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each(['execute', 'off'])('reads DATA_AUTO_RESTORE=%s', mode => {
    vi.stubEnv('DATA_AUTO_RESTORE', mode)
    expect(currentGate().autoRestore).toBe(mode)
  })
})

describe('each script runs when started through a symlink (#3593)', () => {
  it.each(['street-rewrite.ts', 'restore-census.ts'])(
    '%s exits with its usage error, not 0',
    script => {
      const link = path.join(tmp(), 'scripts')
      fs.symlinkSync(path.join(process.cwd(), 'scripts'), link)
      const run = spawnSync(
        process.execPath,
        ['--import', 'tsx', path.join(link, script)],
        { encoding: 'utf-8' }
      )
      expect(run.status).toBe(2)
    }
  )
})

describe('the rounding after-checks (#3593)', () => {
  const LONG = {
    a: { coordinates: { lat: 45.12345, lng: -75.5 } },
  }

  it('the coordinate post-check refuses a coordinate left long', () => {
    const withBoth = {
      a: { coordinates: LONG.a.coordinates, address: { street: STREET } },
    }
    expect(
      rewriteStreetObject(
        compact(withBoth),
        'snapshots/2026-10-14/analytics/district_61_analytics.json',
        { roundCoordinates: true },
        () => ({ a: { coordinates: LONG.a.coordinates, address: {} } })
      )
    ).toEqual({ kind: 'skip', reason: 'post-check-failed' })
  })

  it('the census after-check counts long coordinates when rounding', async () => {
    const dir = tmp()
    const census = path.join(dir, 'census.json')
    fs.writeFileSync(
      census,
      JSON.stringify({
        errors: 0,
        objectsInScope: 1,
        families: {
          'snapshot:district': {
            objectsWithStreet: 0,
            objectsWithCoordinatesOver3dp: 1,
          },
        },
      })
    )
    const check = (extra: string[]) =>
      exitOf(() =>
        rewriteMain(['--check-census', census, '--out-dir', dir, ...extra])
      )
    expect(await check(['--round-coordinates'])).toBe(1)
    expect(await check([])).toBe(0)
  })

  it('the CDN check fails a long coordinate when rounding', async () => {
    const dir = tmp()
    const csv = path.join(dir, 'objects.csv')
    fs.writeFileSync(
      csv,
      `path,family,action,newGeneration\n${PATH},district,rewritten,7\n`
    )
    const check = (extra: string[]) =>
      exitOf(() =>
        rewriteMain(['--check-cdn', csv, '--out-dir', dir, ...extra], {
          io: () => bucket().io,
          fetchObject: async () => ({
            status: 200,
            generation: '7',
            bytes: compact(LONG),
          }),
        })
      )
    expect(await check(['--round-coordinates'])).toBe(1)
    expect(await check([])).toBe(0)
  })
})

describe('the default gate (#3593)', () => {
  afterEach(() => vi.useRealTimers())

  it('takes today from the clock', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2031-02-03T12:00:00Z'))
    expect(currentGate().today).toBe('2031-02-03')
  })

  it('refuses a confirmed prod write today', () => {
    const parsed = parseStreetArgs([
      '--out-dir',
      'o',
      '--execute',
      '--confirm',
      'remove street in prod',
      '--backup-stamp',
      STAMP,
      '--round-coordinates',
      '--confirm-rounding',
      'round coordinates in prod',
    ])
    expect(!parsed.ok && parsed.usage).toContain('post-restore check is off')
  })

  it('refuses 2026-02-30 as a go-live date', () => {
    const argv = ['--out-dir', 'o', '--execute', '--round-coordinates']
    const parsed = parseStreetArgs(argv, {
      ...currentGate(),
      checkSince: '2026-02-30',
    })
    expect(!parsed.ok && parsed.usage).toContain('not a past date')
  })
})

describe('a failure prints the error name and nothing else (#3593)', () => {
  it.each([
    ['street-rewrite.ts', '--check-census'],
    ['restore-census.ts', '--plan'],
  ])('%s', (script, flag) => {
    const dir = tmp()
    const bad = path.join(dir, 'bad.json')
    fs.writeFileSync(bad, 'SENTINEL not json')
    const run = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        path.join(process.cwd(), 'scripts', script),
        flag,
        bad,
        '--out-dir',
        dir,
      ],
      { encoding: 'utf-8' }
    )
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('SyntaxError')
    expect(run.stderr + run.stdout).not.toContain('SENTINEL')
  })
})
