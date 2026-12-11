/**
 * #3080: the raw-CSV restore drill, against in-memory buckets.
 *
 * Pinned here (ADR 0025 in taverns-red/ops, and the COO design of
 * 2026-12-11):
 * - it restores the newest manifested date and a few older ones from the
 *   offsite bucket into drill/<run id>/ in the backup bucket, never
 *   anywhere else, each object at the generation its manifest pins;
 * - a pass needs the offsite bucket to hold exactly the manifest's objects
 *   with the same generation, size, md5 and crc32c, and every restored copy
 *   to report the manifest's md5 and size;
 * - it fails when the newest manifest is over 7 days old, and when a
 *   staging date from the last 14 days has no manifest (a count only);
 * - it always deletes what it restored, and fails if anything is left;
 * - it records the restore time;
 * - outputs hold counts only, never an error message.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import type { ObjectMeta } from '../offsiteManifest.js'
import {
  drillObjectName,
  manifestCoverage,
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
const TODAY = '2026-12-10'
const DATES = ['2026-11-30', '2026-12-01', '2026-12-07', '2026-12-08']
const RUN = '777-1'
const RELS = [
  'all-districts.csv',
  'metadata.json',
  'district-61/club-performance.csv',
]

const offsiteFiles = (date: string): ObjectMeta[] =>
  RELS.map((rel, i) => ({
    name: `raw-csv/${date}/${rel}`,
    generation: String(++gen),
    size: String(100 + i),
    md5Hash: `md5:${date}/${rel}`,
    crc32c: `crc:${date}/${rel}`,
  }))

/** The manifest the daily writes (scripts/pipeline/offsite-manifest.jq). */
function manifestFor(date: string, objs: readonly ObjectMeta[]): Buffer {
  const objects = objs
    .map(o => ({
      name: o.name.slice(`raw-csv/${date}/`.length),
      size: o.size!,
      md5Hash: o.md5Hash!,
      crc32c: o.crc32c!,
      sourceGeneration: String(Number(o.generation) - 1000),
      offsiteGeneration: o.generation,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
  return Buffer.from(
    JSON.stringify({
      version: 1,
      date,
      sourceBucket: 'staging',
      offsiteBucket: 'offsite',
      prefix: `raw-csv/${date}/`,
      createdAt: `${date}T10:05:00Z`,
      objectCount: objects.length,
      totalBytes: objects.reduce((n, o) => n + Number(o.size), 0),
      objects,
    })
  )
}

class FakeDrillIo implements DrillIo {
  /** The offsite bucket's raw-csv objects. */
  offsite = new Map<string, ObjectMeta>()
  /** The backup bucket's drill objects. */
  drill = new Map<string, ObjectMeta>()
  manifests = new Map<string, Buffer>()
  sourceDates: string[] = []
  restoreCalls: Array<{ name: string; generation: string; target: string }> = []
  removed: string[] = []
  restoreFails = new Set<string>()
  corruptRestore = new Set<string>()
  keepOnRemove = new Set<string>()
  listFails = false
  sourceListFails = false

  addDate(date: string): void {
    const objs = offsiteFiles(date)
    for (const o of objs) this.offsite.set(o.name, o)
    this.manifests.set(date, manifestFor(date, objs))
    this.sourceDates.push(date)
  }
  async listManifestDates(): Promise<string[]> {
    if (this.listFails) throw new HttpError(503)
    return [...this.manifests.keys()].sort()
  }
  async listSourceDates(): Promise<string[]> {
    if (this.sourceListFails) throw new HttpError(403)
    return [...this.sourceDates].sort()
  }
  async readManifest(date: string): Promise<Buffer | null> {
    return this.manifests.get(date) ?? null
  }
  async listOffsite(date: string): Promise<ObjectMeta[]> {
    const p = `raw-csv/${date}/`
    return [...this.offsite.values()].filter(o => o.name.startsWith(p))
  }
  async restore(
    name: string,
    generation: string,
    target: string
  ): Promise<ObjectMeta> {
    this.restoreCalls.push({ name, generation, target })
    if (this.restoreFails.has(name)) throw new HttpError(500)
    const src = this.offsite.get(name)
    if (!src || src.generation !== generation) throw new HttpError(404)
    if (this.drill.has(target)) throw new HttpError(412)
    const copy = {
      ...src,
      name: target,
      generation: String(++gen),
      md5Hash: this.corruptRestore.has(name) ? 'md5:bad' : src.md5Hash,
    }
    this.drill.set(target, copy)
    return copy
  }
  async remove(name: string, generation: string): Promise<void> {
    this.removed.push(name)
    const o = this.drill.get(name)
    if (!o || o.generation !== generation) throw new HttpError(412)
    if (!this.keepOnRemove.has(name)) this.drill.delete(name)
  }
  async listDrill(prefix: string): Promise<ObjectMeta[]> {
    return [...this.drill.values()].filter(o => o.name.startsWith(prefix))
  }
}

let io: FakeDrillIo
let logs: string[]
let t: number
const opts = (over: Partial<DrillOptions> = {}): DrillOptions => ({
  runId: RUN,
  olderDates: 2,
  today: TODAY,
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

  it('refuses a run id or path that could climb out of drill/', () => {
    expect(() => drillObjectName('../x', '2026-12-08', 'a.csv')).toThrow()
    expect(() => drillObjectName('1', '2026-12-08', '../a.csv')).toThrow()
  })
})

describe('manifestCoverage (#3080)', () => {
  it('is fresh at 7 days and stale at 8', () => {
    expect(manifestCoverage(['2026-12-03'], [], TODAY)).toMatchObject({
      newest: '2026-12-03',
      ageDays: 7,
      stale: false,
    })
    expect(manifestCoverage(['2026-12-02'], [], TODAY)).toMatchObject({
      ageDays: 8,
      stale: true,
    })
  })

  it('is stale with no manifest at all', () => {
    expect(manifestCoverage([], [], TODAY)).toMatchObject({
      newest: null,
      stale: true,
    })
  })

  it('counts staging dates of the last 14 days, today included, that have no manifest', () => {
    const c = manifestCoverage(
      ['2026-12-08'],
      ['2026-11-26', '2026-11-27', '2026-12-08', '2026-12-09', '2026-12-10'],
      TODAY
    )
    // 2026-11-26 is 14 days back: outside. 2026-11-27 is inside.
    expect(c).toMatchObject({ recent: 4, missing: 3 })
  })
})

describe('runDrill: a pass (#3080)', () => {
  it('restores every object of 3 dates from offsite into drill/<run id>/, checks each md5, and deletes the copy', async () => {
    const r = await runDrill(io, opts())
    expect(r.summary).toMatchObject({
      runId: RUN,
      passed: true,
      today: TODAY,
      newestManifest: '2026-12-08',
      newestManifestAgeDays: 2,
      missingManifests: 0,
      datesChecked: 3,
      objectsRestored: 9,
      md5Matched: 9,
      mismatched: 0,
      missing: 0,
      extra: 0,
      cleanupLeft: 0,
    })
    expect(r.summary.dates[0]).toBe('2026-12-08')
    for (const c of io.restoreCalls) {
      expect(c.name.startsWith('raw-csv/')).toBe(true)
      expect(c.target.startsWith(`drill/${RUN}/`)).toBe(true)
    }
    expect(io.removed.sort()).toEqual(io.restoreCalls.map(c => c.target).sort())
    expect(io.drill.size).toBe(0)
  })

  it('restores each object at the offsite generation the manifest pins', async () => {
    await runDrill(io, opts())
    expect(io.restoreCalls).toHaveLength(9)
    for (const c of io.restoreCalls) {
      expect(c.generation).toBe(io.offsite.get(c.name)!.generation)
    }
  })

  it('records the restore time in seconds', async () => {
    const r = await runDrill(io, opts())
    expect(r.summary.restoreSeconds).toBeGreaterThan(0)
  })

  it('never deletes outside drill/', async () => {
    await runDrill(io, opts())
    expect(io.removed.length).toBeGreaterThan(0)
    expect(io.removed.some(n => !n.startsWith('drill/'))).toBe(false)
    expect(io.offsite.size).toBe(12)
  })
})

describe('runDrill: manifest freshness and completeness (#3080)', () => {
  it('fails when the newest manifest is more than 7 days old', async () => {
    const r = await runDrill(io, opts({ today: '2026-12-16' }))
    expect(r.summary.newestManifestAgeDays).toBe(8)
    expect(r.summary.passed).toBe(false)
    expect(r.summary.failures['manifest-stale']).toBe(1)
    expect(r.markdown).toMatch(
      /Newest offsite manifest: 2026-12-08 \(8 days old/
    )
  })

  it('passes at exactly 7 days', async () => {
    const r = await runDrill(io, opts({ today: '2026-12-15' }))
    expect(r.summary.failures['manifest-stale']).toBeUndefined()
    expect(r.summary.passed).toBe(true)
  })

  it('fails when a staging date from the last 14 days has no manifest, as a count', async () => {
    io.sourceDates.push('2026-12-09', '2026-12-10')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.missingManifests).toBe(2)
    expect(r.summary.failures['manifests-missing']).toBe(2)
    expect(r.markdown).toContain(
      'Staging dates in the last 14 days without an offsite manifest: 2 of'
    )
  })

  it('names no missing date anywhere: count only', async () => {
    io.sourceDates.push('2026-12-09')
    const r = await runDrill(io, opts())
    expect(r.summary.missingManifests).toBe(1)
    const out = [...logs, r.markdown, JSON.stringify(r.summary)].join('\n')
    expect(out).not.toContain('2026-12-09')
  })

  it('ignores staging dates older than 14 days without a manifest', async () => {
    io.sourceDates.push('2026-10-01')
    const r = await runDrill(io, opts())
    expect(r.summary.missingManifests).toBe(0)
    expect(r.summary.passed).toBe(true)
  })

  it('fails when the staging dates cannot be listed', async () => {
    io.sourceListFails = true
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.failures['list-source-dates-http-403']).toBe(1)
  })

  it('fails when there is no manifest at all', async () => {
    const empty = new FakeDrillIo()
    const r = await runDrill(empty, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.failures['no-manifest']).toBe(1)
  })
})

describe('runDrill: failures (#3080)', () => {
  it('fails when a restored copy md5 differs from the manifest', async () => {
    io.corruptRestore.add('raw-csv/2026-12-08/all-districts.csv')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.mismatched).toBe(1)
    expect(r.rows.find(x => x.date === '2026-12-08')).toMatchObject({
      passed: false,
      mismatched: 1,
    })
  })

  it('fails when an offsite object has rotted (its listed md5 or crc32c differs)', async () => {
    const a = 'raw-csv/2026-12-08/metadata.json'
    io.offsite.set(a, { ...io.offsite.get(a)!, md5Hash: 'md5:rot' })
    const b = 'raw-csv/2026-12-08/all-districts.csv'
    io.offsite.set(b, { ...io.offsite.get(b)!, crc32c: 'crc:rot' })
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.mismatched).toBe(2)
  })

  it('fails when an offsite object is no longer the pinned generation', async () => {
    const a = 'raw-csv/2026-12-08/metadata.json'
    io.offsite.set(a, { ...io.offsite.get(a)!, generation: '1' })
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.mismatched).toBe(1)
  })

  it('fails when an object in the manifest is missing offsite', async () => {
    io.offsite.delete('raw-csv/2026-12-08/metadata.json')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.missing).toBe(1)
  })

  it('fails when offsite holds an object the manifest does not list', async () => {
    io.offsite.set('raw-csv/2026-12-08/stray.csv', {
      name: 'raw-csv/2026-12-08/stray.csv',
      generation: '1',
      size: '1',
      md5Hash: 'md5:x',
      crc32c: 'crc:x',
    })
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.extra).toBe(1)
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
    io.restoreFails.add('raw-csv/2026-12-08/metadata.json')
    const r = await runDrill(io, opts())
    expect(r.summary.passed).toBe(false)
    expect(r.summary.cleanupLeft).toBe(0)
    expect(io.drill.size).toBe(0)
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
    io.restoreFails.add('raw-csv/2026-12-08/metadata.json')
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
    expect(r2.summary.failures['list-manifests-http-503']).toBe(1)
  })

  it('renders a pass or fail headline with the counts', async () => {
    const r = await runDrill(io, opts())
    expect(r.markdown).toMatch(/Raw-CSV restore drill \(#3080\): PASS/)
    expect(r.markdown).toMatch(/9 objects/)
  })
})
