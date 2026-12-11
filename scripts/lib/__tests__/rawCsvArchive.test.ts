/**
 * #3080: the weekly raw-CSV archive, against an in-memory bucket pair.
 *
 * Pinned here:
 * - which staging dates a run considers (lookback window, or from/to);
 * - the manifest: one entry per object with size, md5, crc32c and source
 *   generation, written last and create only;
 * - a dry run writes nothing;
 * - a fresh copy is verified by the hashes in the copy response, and the
 *   archive is never read back for it;
 * - re-runs skip a date whose manifest exists and matches staging;
 * - no output carries an error message from GCS or anything from a CSV row.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  ARCHIVE_PREFIX,
  buildManifest,
  copyMatches,
  manifestMatchesSource,
  manifestNameOf,
  parseArchiveArgs,
  parseManifest,
  runArchive,
  selectDates,
  type ArchiveIo,
  type ArchiveOptions,
  type ObjectMeta,
} from '../rawCsvArchive.js'

// ── Fake buckets ─────────────────────────────────────────────────────────

/** Text a real failure could carry; it must never reach an output. */
const SECRET = 'Jane Member 555-0100 jane@example.com'

class HttpError extends Error {
  constructor(
    readonly code: number,
    message = SECRET
  ) {
    super(message)
  }
}

interface Stored {
  meta: ObjectMeta
  body?: Buffer
}

let gen = 1000
const meta = (name: string, size: number, tag = name): ObjectMeta => ({
  name,
  generation: String(++gen),
  size: String(size),
  md5Hash: `md5:${tag}`,
  crc32c: `crc:${tag}`,
})

const DATE = '2026-12-09'
const sourceFiles = (date: string, tag = ''): ObjectMeta[] => [
  meta(`raw-csv/${date}/all-districts.csv`, 100, `${date}/all${tag}`),
  meta(`raw-csv/${date}/metadata.json`, 50, `${date}/meta${tag}`),
  meta(
    `raw-csv/${date}/district-61/club-performance.csv`,
    300,
    `${date}/61c${tag}`
  ),
]

class FakeIo implements ArchiveIo {
  source = new Map<string, ObjectMeta[]>()
  archive = new Map<string, Stored>()
  calls: string[] = []
  copyFails = new Map<string, number>()
  corruptCopy = new Set<string>()
  listFails = new Set<string>()

  async listSourceDates(): Promise<string[]> {
    this.calls.push('listSourceDates')
    return [...this.source.keys()]
  }
  async listSource(date: string): Promise<ObjectMeta[]> {
    this.calls.push(`listSource ${date}`)
    if (this.listFails.has(date)) throw new HttpError(500)
    return this.source.get(date) ?? []
  }
  async readManifest(date: string): Promise<Buffer | null> {
    this.calls.push(`readManifest ${date}`)
    return this.archive.get(manifestNameOf(date))?.body ?? null
  }
  async archivedObject(name: string): Promise<ObjectMeta | null> {
    this.calls.push(`archivedObject ${name}`)
    return this.archive.get(name)?.meta ?? null
  }
  async copy(
    sourceName: string,
    generation: string,
    archiveName: string
  ): Promise<ObjectMeta> {
    this.calls.push(`copy ${sourceName} -> ${archiveName}`)
    const status = this.copyFails.get(sourceName)
    if (status !== undefined) throw new HttpError(status)
    if (this.archive.has(archiveName)) throw new HttpError(412)
    const src = [...this.source.values()]
      .flat()
      .find(o => o.name === sourceName && o.generation === generation)
    if (!src) throw new HttpError(404)
    const copy: ObjectMeta = {
      ...src,
      name: archiveName,
      generation: String(++gen),
      md5Hash: this.corruptCopy.has(sourceName) ? 'md5:bad' : src.md5Hash,
    }
    this.archive.set(archiveName, { meta: copy })
    return copy
  }
  async writeManifest(date: string, body: Buffer): Promise<ObjectMeta> {
    const name = manifestNameOf(date)
    this.calls.push(`writeManifest ${name}`)
    if (this.archive.has(name)) throw new HttpError(412)
    const m: ObjectMeta = {
      name,
      generation: String(++gen),
      size: String(body.length),
    }
    this.archive.set(name, { meta: m, body })
    return m
  }
  writes(): string[] {
    return this.calls.filter(c => /^(copy|writeManifest) /.test(c))
  }
}

let io: FakeIo
let logs: string[]
const opts = (over: Partial<ArchiveOptions> = {}): ArchiveOptions => ({
  dryRun: false,
  today: '2026-12-11',
  lookbackDays: 14,
  from: null,
  to: null,
  runId: '4242',
  now: () => '2026-12-14T15:30:00Z',
  concurrency: 4,
  log: l => logs.push(l),
  ...over,
})

beforeEach(() => {
  io = new FakeIo()
  logs = []
  io.source.set(DATE, sourceFiles(DATE))
})

const allOutput = (r: Awaited<ReturnType<typeof runArchive>>): string =>
  [
    ...logs,
    r.markdown,
    r.datesCsv,
    JSON.stringify(r.summary),
    JSON.stringify(r.rows),
  ].join('\n')

// ── Dates ────────────────────────────────────────────────────────────────

describe('selectDates (#3080)', () => {
  const all = [
    '2026-11-26',
    '2026-11-27',
    '2026-11-28',
    '2026-12-09',
    '2026-12-11',
    '2026-12-12',
    'not-a-date',
    '2026-13-01',
  ]

  it('takes the lookback window: after today minus N days, up to today', () => {
    expect(
      selectDates(all, {
        today: '2026-12-11',
        lookbackDays: 14,
        from: null,
        to: null,
      })
    ).toEqual(['2026-11-28', '2026-12-09', '2026-12-11'])
  })

  it('uses from/to, inclusive, in place of the window', () => {
    expect(
      selectDates(all, {
        today: '2026-12-11',
        lookbackDays: 14,
        from: '2026-11-26',
        to: '2026-11-27',
      })
    ).toEqual(['2026-11-26', '2026-11-27'])
  })

  it('takes an open end from today when only from is given', () => {
    expect(
      selectDates(all, {
        today: '2026-12-11',
        lookbackDays: 14,
        from: '2026-12-09',
        to: null,
      })
    ).toEqual(['2026-12-09', '2026-12-11'])
  })

  it('ignores folders that are not real dates', () => {
    const got = selectDates(all, {
      today: '2026-12-31',
      lookbackDays: 400,
      from: null,
      to: null,
    })
    expect(got).not.toContain('not-a-date')
    expect(got).not.toContain('2026-13-01')
  })
})

// ── Manifest ─────────────────────────────────────────────────────────────

describe('the manifest (#3080)', () => {
  it('lists every object by its path under the date, with size, md5, crc32c and source generation, sorted', () => {
    const src = sourceFiles(DATE)
    const m = buildManifest(DATE, src, {
      runId: '4242',
      createdAt: '2026-12-14T15:30:00Z',
    })
    expect(m).toMatchObject({
      version: 1,
      date: DATE,
      sourceBucket: 'toast-stats-data-staging',
      sourcePrefix: `raw-csv/${DATE}/`,
      archivePrefix: `${ARCHIVE_PREFIX}${DATE}/`,
      runId: '4242',
      createdAt: '2026-12-14T15:30:00Z',
      objectCount: 3,
      totalBytes: 450,
    })
    expect(m.objects.map(o => o.name)).toEqual([
      'all-districts.csv',
      'district-61/club-performance.csv',
      'metadata.json',
    ])
    const club = src[2]!
    expect(m.objects[1]).toEqual({
      name: 'district-61/club-performance.csv',
      size: '300',
      md5Hash: club.md5Hash,
      crc32c: club.crc32c,
      sourceGeneration: club.generation,
    })
  })

  it('refuses an object with no md5 (the drill checks every md5)', () => {
    const src = sourceFiles(DATE)
    delete src[0]!.md5Hash
    expect(() =>
      buildManifest(DATE, src, { runId: '1', createdAt: 'x' })
    ).toThrow(/md5/)
  })

  it('parses back what it builds', () => {
    const m = buildManifest(DATE, sourceFiles(DATE), {
      runId: '1',
      createdAt: '2026-12-14T15:30:00Z',
    })
    expect(parseManifest(Buffer.from(JSON.stringify(m)), DATE)).toEqual({
      ok: true,
      manifest: m,
    })
  })

  it('rejects garbage, another date, a wrong version and a count that disagrees', () => {
    const m = buildManifest(DATE, sourceFiles(DATE), {
      runId: '1',
      createdAt: '2026-12-14T15:30:00Z',
    })
    const bad = (v: unknown) =>
      parseManifest(Buffer.from(JSON.stringify(v)), DATE).ok
    expect(parseManifest(Buffer.from('{not json'), DATE).ok).toBe(false)
    expect(bad({ ...m, date: '2026-12-08' })).toBe(false)
    expect(bad({ ...m, version: 2 })).toBe(false)
    expect(bad({ ...m, objectCount: 4 })).toBe(false)
    expect(bad({ ...m, objects: [{ name: 'x' }] })).toBe(false)
  })

  it('matches staging only when names, sizes and md5s are all the same', () => {
    const src = sourceFiles(DATE)
    const m = buildManifest(DATE, src, { runId: '1', createdAt: 'x' })
    expect(manifestMatchesSource(m, src)).toBe(true)
    expect(manifestMatchesSource(m, src.slice(1))).toBe(false)
    expect(
      manifestMatchesSource(m, [
        ...src.slice(0, 2),
        { ...src[2]!, md5Hash: 'md5:rescraped' },
      ])
    ).toBe(false)
  })
})

describe('copyMatches (#3080)', () => {
  const src = meta('raw-csv/x/a.csv', 10)
  it('needs the md5, crc32c and size of the copy to equal the source', () => {
    expect(copyMatches(src, { ...src, name: 'y', generation: '9' })).toBe(true)
    expect(copyMatches(src, { ...src, md5Hash: 'other' })).toBe(false)
    expect(copyMatches(src, { ...src, crc32c: 'other' })).toBe(false)
    expect(copyMatches(src, { ...src, size: '11' })).toBe(false)
  })
  it('fails a copy response with no hash at all', () => {
    expect(
      copyMatches(src, { name: 'y', generation: '9', size: src.size })
    ).toBe(false)
  })
})

// ── Runs ─────────────────────────────────────────────────────────────────

describe('runArchive: dry run (#3080)', () => {
  it('writes nothing, and counts what it would copy', async () => {
    const r = await runArchive(io, opts({ dryRun: true }))
    expect(io.writes()).toEqual([])
    expect(r.rows).toEqual([
      expect.objectContaining({
        date: DATE,
        status: 'planned',
        objects: 3,
        bytes: 450,
        copied: 0,
      }),
    ])
    expect(r.summary).toMatchObject({
      dryRun: true,
      datesConsidered: 1,
      bytesPlanned: 450,
      objectsCopied: 0,
    })
    expect(r.summary.byStatus.planned).toBe(1)
  })
})

describe('runArchive: a writing run (#3080)', () => {
  it('copies every object create-only to raw-csv-archive/<date>/, then writes the manifest last', async () => {
    const r = await runArchive(io, opts())
    const writes = io.writes()
    expect(writes).toHaveLength(4)
    expect(writes[3]).toBe(`writeManifest ${manifestNameOf(DATE)}`)
    expect(writes.slice(0, 3).sort()).toEqual([
      `copy raw-csv/${DATE}/all-districts.csv -> raw-csv-archive/${DATE}/all-districts.csv`,
      `copy raw-csv/${DATE}/district-61/club-performance.csv -> raw-csv-archive/${DATE}/district-61/club-performance.csv`,
      `copy raw-csv/${DATE}/metadata.json -> raw-csv-archive/${DATE}/metadata.json`,
    ])
    expect(r.rows[0]).toMatchObject({ status: 'copied', copied: 3 })
    expect(r.summary).toMatchObject({ objectsCopied: 3, bytesCopied: 450 })
    const stored = io.archive.get(manifestNameOf(DATE))!.body!
    const parsed = parseManifest(stored, DATE)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.manifest.objectCount).toBe(3)
      expect(parsed.manifest.runId).toBe('4242')
    }
  })

  it('verifies each fresh copy by its response hashes, never by reading the archive back', async () => {
    await runArchive(io, opts())
    expect(io.calls.filter(c => c.startsWith('archivedObject'))).toEqual([])
  })

  it('fails the date, and writes no manifest, when a copy response hash differs', async () => {
    io.corruptCopy.add(`raw-csv/${DATE}/all-districts.csv`)
    const r = await runArchive(io, opts())
    expect(r.rows[0]).toMatchObject({
      status: 'failed',
      reason: 'copy-hash-mismatch',
    })
    expect(io.archive.has(manifestNameOf(DATE))).toBe(false)
    expect(r.summary.byStatus.failed).toBe(1)
    expect(r.summary.failures['copy-hash-mismatch']).toBe(1)
  })

  it('reduces a failed copy to its HTTP status, and writes no manifest', async () => {
    io.copyFails.set(`raw-csv/${DATE}/metadata.json`, 503)
    const r = await runArchive(io, opts())
    expect(r.rows[0]).toMatchObject({
      status: 'failed',
      reason: 'copy-http-503',
    })
    expect(io.archive.has(manifestNameOf(DATE))).toBe(false)
  })
})

describe('runArchive: idempotent (#3080)', () => {
  it('skips a date whose manifest exists and matches staging', async () => {
    await runArchive(io, opts())
    io.calls = []
    const r = await runArchive(io, opts())
    expect(io.writes()).toEqual([])
    expect(r.rows[0]).toMatchObject({ status: 'archived', copied: 0 })
  })

  it('keeps the first copy when staging changed later, and says so without failing', async () => {
    await runArchive(io, opts())
    io.source.set(DATE, sourceFiles(DATE, '-rescraped'))
    io.calls = []
    const r = await runArchive(io, opts())
    expect(io.writes()).toEqual([])
    expect(r.rows[0]).toMatchObject({ status: 'source-changed' })
    expect(r.summary.byStatus.failed).toBe(0)
  })

  it('fails a date whose manifest exists but does not parse', async () => {
    io.archive.set(manifestNameOf(DATE), {
      meta: { name: manifestNameOf(DATE), generation: '1' },
      body: Buffer.from('{oops'),
    })
    const r = await runArchive(io, opts())
    expect(io.writes()).toEqual([])
    expect(r.rows[0]).toMatchObject({
      status: 'failed',
      reason: 'manifest-invalid',
    })
  })

  it('finishes a date an earlier run left without a manifest, checking what is there by metadata', async () => {
    const src0 = io.source.get(DATE)![0]!
    const already = `raw-csv-archive/${DATE}/all-districts.csv`
    io.archive.set(already, {
      meta: { ...src0, name: already, generation: '77' },
    })
    const r = await runArchive(io, opts())
    expect(r.rows[0]).toMatchObject({
      status: 'copied',
      copied: 2,
      alreadyPresent: 1,
    })
    expect(io.archive.has(manifestNameOf(DATE))).toBe(true)
  })

  it('fails when an object left by an earlier run differs from staging', async () => {
    const already = `raw-csv-archive/${DATE}/all-districts.csv`
    io.archive.set(already, {
      meta: {
        name: already,
        generation: '77',
        size: '100',
        md5Hash: 'md5:older',
        crc32c: 'crc:older',
      },
    })
    const r = await runArchive(io, opts())
    expect(r.rows[0]).toMatchObject({
      status: 'failed',
      reason: 'exists-differs',
    })
    expect(io.archive.has(manifestNameOf(DATE))).toBe(false)
  })
})

describe('runArchive: dates it leaves alone (#3080)', () => {
  it('skips a date with no metadata.json yet (the upload may be in progress)', async () => {
    io.source.set(
      DATE,
      sourceFiles(DATE).filter(o => !o.name.endsWith('metadata.json'))
    )
    const r = await runArchive(io, opts())
    expect(io.writes()).toEqual([])
    expect(r.rows[0]).toMatchObject({ status: 'incomplete' })
  })

  it('skips an empty date folder', async () => {
    io.source.set(DATE, [])
    const r = await runArchive(io, opts())
    expect(r.rows[0]).toMatchObject({ status: 'empty' })
  })

  it('considers only dates inside the window', async () => {
    io.source.set('2026-10-01', sourceFiles('2026-10-01'))
    const r = await runArchive(io, opts())
    expect(r.rows.map(x => x.date)).toEqual([DATE])
  })
})

describe('runArchive: outputs hold counts and paths only (#3080)', () => {
  it('never lets an error message reach a log, the summary, the markdown or the CSV', async () => {
    io.copyFails.set(`raw-csv/${DATE}/all-districts.csv`, 500)
    io.source.set('2026-12-10', sourceFiles('2026-12-10'))
    io.listFails.add('2026-12-10')
    const r = await runArchive(io, opts())
    const out = allOutput(r)
    expect(out).not.toContain('Jane')
    expect(out).not.toContain('555-0100')
    expect(out).not.toContain('example.com')
    expect(r.rows.find(x => x.date === '2026-12-10')).toMatchObject({
      status: 'failed',
      reason: 'list-http-500',
    })
  })

  it('writes a manifest of names and hashes only', async () => {
    await runArchive(io, opts())
    const body = io.archive.get(manifestNameOf(DATE))!.body!.toString()
    const parsed = JSON.parse(body) as Record<string, unknown>
    expect(Object.keys(parsed).sort()).toEqual([
      'archivePrefix',
      'createdAt',
      'date',
      'objectCount',
      'objects',
      'runId',
      'sourceBucket',
      'sourcePrefix',
      'totalBytes',
      'version',
    ])
  })

  it('renders a markdown summary and one CSV line per date', async () => {
    const r = await runArchive(io, opts({ dryRun: true }))
    expect(r.markdown).toMatch(/Raw-CSV archive \(#3080\)/)
    expect(r.markdown).toMatch(/dry run/i)
    expect(r.datesCsv.trim().split('\n')).toEqual([
      'date,status,objects,bytes,copied,already_present,reason',
      `${DATE},planned,3,450,0,0,`,
    ])
  })
})

// ── Arguments ────────────────────────────────────────────────────────────

describe('parseArchiveArgs (#3080)', () => {
  it('defaults to a dry run over the lookback window', () => {
    expect(parseArchiveArgs(['--out-dir', '/tmp/o', '--run-id', '12'])).toEqual(
      {
        ok: true,
        args: {
          outDir: '/tmp/o',
          execute: false,
          from: null,
          to: null,
          lookbackDays: 14,
          today: null,
          runId: '12',
        },
      }
    )
  })

  it('takes --execute, dates and a lookback', () => {
    const p = parseArchiveArgs([
      '--out-dir',
      'o',
      '--run-id',
      '12-2',
      '--execute',
      '--from',
      '2026-01-01',
      '--to',
      '2026-02-01',
      '--lookback-days',
      '30',
    ])
    expect(p).toMatchObject({
      ok: true,
      args: {
        execute: true,
        from: '2026-01-01',
        to: '2026-02-01',
        lookbackDays: 30,
        runId: '12-2',
      },
    })
  })

  it('treats empty --from/--to as open', () => {
    const p = parseArchiveArgs([
      '--out-dir',
      'o',
      '--run-id',
      '1',
      '--from',
      '',
      '--to',
      '',
    ])
    expect(p).toMatchObject({ ok: true, args: { from: null, to: null } })
  })

  it('refuses a bad date, a bad run id, an unknown flag and a missing out dir', () => {
    const base = ['--out-dir', 'o', '--run-id', '1']
    expect(parseArchiveArgs([...base, '--from', '2026-1-1']).ok).toBe(false)
    expect(parseArchiveArgs(['--out-dir', 'o', '--run-id', '../x']).ok).toBe(
      false
    )
    expect(parseArchiveArgs([...base, '--delete']).ok).toBe(false)
    expect(parseArchiveArgs(['--run-id', '1']).ok).toBe(false)
    expect(parseArchiveArgs([...base, '--lookback-days', '0']).ok).toBe(false)
    expect(
      parseArchiveArgs([...base, '--from', '2026-02-01', '--to', '2026-01-01'])
        .ok
    ).toBe(false)
  })
})
