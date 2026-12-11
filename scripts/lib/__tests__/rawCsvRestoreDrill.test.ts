/**
 * #3080: the raw-CSV restore drill, against an in-memory backup bucket.
 *
 * Pinned here (ADR 0025 in taverns-red/ops):
 * - it restores the newest archived date and a few older ones into
 *   drill/<run id>/, never anywhere else;
 * - a pass needs every restored object's md5 and size to match the manifest,
 *   and the archive to hold exactly the manifest's objects;
 * - it always deletes what it restored, and fails if anything is left;
 * - it records the restore time;
 * - outputs hold counts only, never an error message.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import {
  buildManifest,
  manifestNameOf,
  type ObjectMeta,
} from '../offsiteManifest.js'
import {
  drillObjectName,
  pickDrillDates,
  runDrill,
  type DrillIo,
  type DrillOptions,
} from '../rawCsvRestoreDrill.js'

const SECRET = 'Jane Member 555-0100 jane@example.com'
class HttpError extends Error {
  constructor(readonly code: number) {
    super(SECRET)
  }
}

let gen = 5000
const DATES = ['2026-11-30', '2026-12-01', '2026-12-07', '2026-12-08']
const RUN = '777-1'

const files = (date: string): ObjectMeta[] =>
  [
    'all-districts.csv',
    'metadata.json',
    'district-61/club-performance.csv',
  ].map((rel, i) => ({
    name: `raw-csv-archive/${date}/${rel}`,
    generation: String(++gen),
    size: String(100 + i),
    md5Hash: `md5:${date}/${rel}`,
    crc32c: `crc:${date}/${rel}`,
  }))

class FakeDrillIo implements DrillIo {
  objects = new Map<string, ObjectMeta>()
  manifests = new Map<string, Buffer>()
  restored: string[] = []
  removed: string[] = []
  restoreFails = new Set<string>()
  corruptRestore = new Set<string>()
  keepOnRemove = new Set<string>()
  listFails = false

  addDate(date: string): ObjectMeta[] {
    const objs = files(date)
    for (const o of objs) this.objects.set(o.name, o)
    const source = objs.map(o => ({
      ...o,
      name: o.name.replace('raw-csv-archive/', 'raw-csv/'),
    }))
    const m = buildManifest(date, source, {
      runId: '1',
      createdAt: '2026-12-14T15:30:00Z',
    })
    const body = Buffer.from(JSON.stringify(m))
    this.manifests.set(date, body)
    this.objects.set(manifestNameOf(date), {
      name: manifestNameOf(date),
      generation: String(++gen),
      size: String(body.length),
      md5Hash: 'md5:manifest',
      crc32c: 'crc:manifest',
    })
    return objs
  }
  async listArchiveDates(): Promise<string[]> {
    if (this.listFails) throw new HttpError(503)
    return [...this.manifests.keys()].sort()
  }
  async readManifest(date: string): Promise<Buffer | null> {
    return this.manifests.get(date) ?? null
  }
  async listArchive(date: string): Promise<ObjectMeta[]> {
    const p = `raw-csv-archive/${date}/`
    return [...this.objects.values()].filter(o => o.name.startsWith(p))
  }
  async restore(
    archiveName: string,
    generation: string,
    drillName: string
  ): Promise<ObjectMeta> {
    this.restored.push(drillName)
    if (this.restoreFails.has(archiveName)) throw new HttpError(500)
    const src = this.objects.get(archiveName)
    if (!src || src.generation !== generation) throw new HttpError(404)
    if (this.objects.has(drillName)) throw new HttpError(412)
    const copy = {
      ...src,
      name: drillName,
      generation: String(++gen),
      md5Hash: this.corruptRestore.has(archiveName) ? 'md5:bad' : src.md5Hash,
    }
    this.objects.set(drillName, copy)
    return copy
  }
  async remove(drillName: string, generation: string): Promise<void> {
    this.removed.push(drillName)
    const o = this.objects.get(drillName)
    if (!o || o.generation !== generation) throw new HttpError(412)
    if (!this.keepOnRemove.has(drillName)) this.objects.delete(drillName)
  }
  async listDrill(prefix: string): Promise<ObjectMeta[]> {
    return [...this.objects.values()].filter(o => o.name.startsWith(prefix))
  }
}

let io: FakeDrillIo
let logs: string[]
let t: number
const opts = (over: Partial<DrillOptions> = {}): DrillOptions => ({
  runId: RUN,
  olderDates: 2,
  clock: () => (t += 1500),
  concurrency: 4,
  log: l => logs.push(l),
  ...over,
})

beforeEach(() => {
  io = new FakeDrillIo()
  logs = []
  t = 0
  for (const d of DATES) io.addDate(d)
})

describe('pickDrillDates (#3080)', () => {
  it('always takes the newest date, then N distinct older ones', () => {
    const got = pickDrillDates(DATES, 2, 'seed')
    expect(got[0]).toBe('2026-12-08')
    expect(got).toHaveLength(3)
    expect(new Set(got).size).toBe(3)
    for (const d of got) expect(DATES).toContain(d)
  })

  it('is the same for the same seed', () => {
    expect(pickDrillDates(DATES, 2, 'run-1')).toEqual(
      pickDrillDates(DATES, 2, 'run-1')
    )
  })

  it('takes what there is when there are fewer dates', () => {
    expect(pickDrillDates(['2026-12-08'], 2, 's')).toEqual(['2026-12-08'])
    expect(pickDrillDates([], 2, 's')).toEqual([])
  })
})

describe('drillObjectName (#3080)', () => {
  it('puts every restored object under drill/<run id>/<date>/', () => {
    expect(drillObjectName(RUN, '2026-12-08', 'district-61/a.csv')).toBe(
      'drill/777-1/2026-12-08/district-61/a.csv'
    )
  })

  it('refuses a run id that could climb out of drill/', () => {
    expect(() => drillObjectName('../x', '2026-12-08', 'a.csv')).toThrow()
    expect(() => drillObjectName('1', '2026-12-08', '../a.csv')).toThrow()
  })
})

describe('runDrill: a pass (#3080)', () => {
  it('restores every object of 3 dates into drill/<run id>/, checks each md5, and deletes the copy', async () => {
    const r = await runDrill(io, opts())
    expect(r.summary).toMatchObject({
      runId: RUN,
      passed: true,
      datesChecked: 3,
      objectsRestored: 9,
      md5Matched: 9,
      mismatched: 0,
      missing: 0,
      extra: 0,
      cleanupLeft: 0,
    })
    expect(r.summary.dates[0]).toBe('2026-12-08')
    for (const n of io.restored)
      expect(n.startsWith(`drill/${RUN}/`)).toBe(true)
    expect(io.removed.sort()).toEqual([...io.restored].sort())
    expect([...io.objects.keys()].some(k => k.startsWith('drill/'))).toBe(false)
  })

  it('records the restore time in seconds', async () => {
    const r = await runDrill(io, opts())
    expect(r.summary.restoreSeconds).toBeGreaterThan(0)
  })

  it('never restores the manifest itself, and never touches raw-csv-archive/', async () => {
    await runDrill(io, opts())
    expect(io.restored.some(n => n.endsWith('/manifest.json'))).toBe(false)
    expect(io.removed.some(n => !n.startsWith('drill/'))).toBe(false)
  })
})

describe('runDrill: failures (#3080)', () => {
  it('fails when a restored copy md5 differs from the manifest', async () => {
    io.corruptRestore.add('raw-csv-archive/2026-12-08/all-districts.csv')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.mismatched).toBe(1)
    expect(r.rows.find(x => x.date === '2026-12-08')).toMatchObject({
      passed: false,
      mismatched: 1,
    })
  })

  it('fails when an archived object has rotted (its listed md5 differs from the manifest)', async () => {
    const name = 'raw-csv-archive/2026-12-08/metadata.json'
    io.objects.set(name, { ...io.objects.get(name)!, md5Hash: 'md5:rot' })
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.mismatched).toBeGreaterThan(0)
  })

  it('fails when an object in the manifest is missing from the archive', async () => {
    io.objects.delete('raw-csv-archive/2026-12-08/metadata.json')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.missing).toBe(1)
  })

  it('fails when the archive holds an object the manifest does not list', async () => {
    io.objects.set('raw-csv-archive/2026-12-08/stray.csv', {
      name: 'raw-csv-archive/2026-12-08/stray.csv',
      generation: '1',
      size: '1',
      md5Hash: 'md5:x',
      crc32c: 'crc:x',
    })
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.extra).toBe(1)
  })

  it('fails when there is nothing archived to restore', async () => {
    const empty = new FakeDrillIo()
    const r = await runDrill(empty, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.failures['no-archive']).toBe(1)
  })

  it('fails a date whose manifest does not parse', async () => {
    io.manifests.set('2026-12-08', Buffer.from('{oops'))
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.rows.find(x => x.date === '2026-12-08')).toMatchObject({
      passed: false,
      reason: 'manifest-invalid',
    })
  })

  it('still deletes what it restored after a failure', async () => {
    io.restoreFails.add('raw-csv-archive/2026-12-08/metadata.json')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.cleanupLeft).toBe(0)
    expect([...io.objects.keys()].some(k => k.startsWith('drill/'))).toBe(false)
  })

  it('fails when a restored copy is left behind', async () => {
    io.keepOnRemove.add(drillObjectName(RUN, '2026-12-08', 'all-districts.csv'))
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.cleanupLeft).toBe(1)
  })
})

describe('runDrill: outputs hold counts only (#3080)', () => {
  it('never lets an error message reach a log, the summary or the markdown', async () => {
    io.restoreFails.add('raw-csv-archive/2026-12-08/metadata.json')
    const r = await runDrill(io, opts())
    const failing = new FakeDrillIo()
    failing.listFails = true
    const r2 = await runDrill(failing, opts())
    const out = [
      ...logs,
      r.markdown,
      JSON.stringify(r.summary),
      JSON.stringify(r.rows),
      r2.markdown,
      JSON.stringify(r2.summary),
    ].join('\n')
    expect(out).not.toContain('Jane')
    expect(out).not.toContain('555-0100')
    expect(out).not.toContain('example.com')
    expect(r2.summary.failures['list-dates-http-503']).toBe(1)
  })

  it('renders a pass or fail headline with the counts', async () => {
    const r = await runDrill(io, opts())
    expect(r.markdown).toMatch(/Raw-CSV restore drill \(#3080\): PASS/)
    expect(r.markdown).toMatch(/9 objects/)
  })
})
