/**
 * #3080: reading the offsite raw-CSV manifest that the daily writes
 * (scripts/pipeline/offsite-manifest.jq). The shell side is pinned in
 * offsiteRawCsv.test.ts, including a manifest it wrote parsing here.
 */

import { describe, it, expect } from 'vitest'
import {
  addDays,
  daysBetween,
  manifestDateOf,
  manifestNameOf,
  parseManifest,
} from '../offsiteManifest.js'

const DATE = '2026-12-08'
const good = () => ({
  version: 1,
  date: DATE,
  sourceBucket: 'toast-stats-data-staging',
  offsiteBucket: 'toast-stats-raw-csv-offsite',
  prefix: `raw-csv/${DATE}/`,
  createdAt: '2026-12-08T10:05:00Z',
  objectCount: 2,
  totalBytes: 30,
  objects: [
    {
      name: 'all-districts.csv',
      size: '10',
      md5Hash: 'bWQ1',
      crc32c: 'Y3Jj',
      sourceGeneration: '1',
      offsiteGeneration: '2',
    },
    {
      name: 'metadata.json',
      size: '20',
      md5Hash: 'bWQ2',
      crc32c: 'Y3Jk',
      sourceGeneration: '3',
      offsiteGeneration: '4',
    },
  ],
})
const parse = (v: unknown, date = DATE) =>
  parseManifest(Buffer.from(JSON.stringify(v)), date)

describe('parseManifest (#3080)', () => {
  it('accepts the manifest the daily writes', () => {
    const r = parse(good())
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.manifest.objects[1]!.offsiteGeneration).toBe('4')
  })

  it('refuses text that is not JSON', () => {
    expect(parseManifest('{oops', DATE)).toEqual({
      ok: false,
      reason: 'not-json',
    })
  })

  it.each([
    ['version', { version: 2 }],
    ['date', { date: '2026-12-09' }],
    ['prefix', { prefix: 'raw-csv/2026-12-09/' }],
    ['shape', { offsiteBucket: 7 }],
    ['count', { objectCount: 3 }],
    ['bytes', { totalBytes: 31 }],
    ['empty', { objects: [], objectCount: 0, totalBytes: 0 }],
  ])('refuses a wrong %s', (reason, patch) => {
    expect(parse({ ...good(), ...patch })).toEqual({ ok: false, reason })
  })

  it('refuses an entry without its offsite generation', () => {
    const m = good()
    delete (m.objects[0] as Partial<(typeof m.objects)[0]>).offsiteGeneration
    expect(parse(m)).toEqual({ ok: false, reason: 'entry' })
  })

  it('refuses the same object twice', () => {
    const m = good()
    m.objects[1]!.name = 'all-districts.csv'
    expect(parse(m)).toEqual({ ok: false, reason: 'duplicate' })
  })
})

describe('manifest names and dates (#3080)', () => {
  it('names a manifest raw-csv-manifests/<date>.json and reads the date back', () => {
    expect(manifestNameOf(DATE)).toBe('raw-csv-manifests/2026-12-08.json')
    expect(manifestDateOf('raw-csv-manifests/2026-12-08.json')).toBe(DATE)
  })

  it('reads no date from any other name', () => {
    expect(manifestDateOf('raw-csv-manifests/2026-13-08.json')).toBeNull()
    expect(manifestDateOf('raw-csv-manifests/2026-12-08.txt')).toBeNull()
    expect(manifestDateOf('raw-csv/2026-12-08.json')).toBeNull()
    expect(manifestDateOf('raw-csv-manifests/x/2026-12-08.json')).toBeNull()
  })

  it('counts days between dates', () => {
    expect(daysBetween('2026-12-01', '2026-12-08')).toBe(7)
    expect(addDays('2026-12-01', -1)).toBe('2026-11-30')
  })
})
