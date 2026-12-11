/**
 * #3460: the rewrite that blanks past `location` text.
 *
 * What these prove, on small synthetic files (no prod object is read):
 * - only `location` changes: the rewritten text equals the original with the
 *   location entries edited out by an independent string edit, in every
 *   serialization the pipeline writes (compact, 2 and 4 spaces, with and
 *   without a trailing newline), with or without the gzip layer;
 * - district, analytics and revisions files lose the key in their club rows;
 *   reports files keep it as '' (the contract requires it, #2097);
 * - a dry run calls neither backup nor write;
 * - a real run backs each object up (create only, pinned to the listed
 *   generation, verified by the copy's md5 and crc32c) before it rewrites it
 *   with ifGenerationMatch, and keeps every header and custom metadata key;
 * - a changed generation is counted, never retried; a re-run skips objects
 *   already clean;
 * - no location value or club text reaches a log line, the summary, the
 *   markdown or the CSV, even when a read, parse, backup or write fails with
 *   a message that quotes it.
 */

import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { StoredObjectMeta, WriteMetadata } from '../stripClubContact.js'
import type { CensusSummary } from '../locationCensus.js'
import {
  BACKUP_PREFIX,
  backupObjectName,
  censusRemaining,
  parseFamilies,
  rewriteFamilyOf,
  rewriteLocation,
  runRewrite,
  type RewriteIo,
} from '../locationRewrite.js'

// Sentinels: none of these may ever reach an output.
const SECRET = 'Jane Q. Secretperson, call 555-0199'
const SECRET_QUOTED = 'Ask for "Bob" Ø at the desk \\ back door'
const CLUB_NAME = 'Montréal Sentinel Speakers'
const STREET = '12 Hidden Lane'
const SENTINELS = [SECRET, 'Secretperson', 'Bob', CLUB_NAME, 'Sentinel', STREET]

const district = () => ({
  districtId: '61',
  districtName: 'District 61',
  collectedAt: '2026-10-11T06:00:00.000Z',
  status: 'success',
  data: {
    districtId: '61',
    clubs: [
      {
        clubId: '100',
        clubName: CLUB_NAME,
        location: SECRET,
        address: { street: STREET, city: 'Montréal' },
        meetingDay: 'Tuesday',
      },
      { clubId: '101', clubName: 'B', location: '' },
      { clubId: '102', clubName: 'C', ratio: 1.5, tags: [] },
      { location: SECRET_QUOTED, clubId: '103', online: true },
    ],
    divisionPerformance: [{ division: 'A', clubs: 4 }],
  },
})

const analytics = () => ({
  metadata: { districtId: '61', checksum: 'abc', schemaVersion: '1.0.0' },
  data: {
    allClubs: [
      { clubId: '100', clubName: CLUB_NAME, location: SECRET, membership: 20 },
      { clubId: '101', clubName: 'B', membership: 8 },
      { clubId: '103', location: SECRET_QUOTED, membership: 12 },
    ],
    vulnerableClubs: ['101'],
  },
})

const reports = () => ({
  districtId: '61',
  sections: {
    educationAchievements: {
      records: [
        {
          clubNumber: '100',
          clubName: CLUB_NAME,
          location: SECRET,
          award: 'DTM',
        },
        { clubNumber: '101', clubName: 'B', location: '', award: 'PM1' },
        { location: SECRET_QUOTED, clubNumber: '103', award: 'PM2' },
      ],
    },
    duesRenewals: { records: [] },
  },
})

type Format = { indent: 0 | 2 | 4; newline: boolean }
const FORMATS: Format[] = [
  { indent: 0, newline: false },
  { indent: 0, newline: true },
  { indent: 2, newline: false },
  { indent: 2, newline: true },
  { indent: 4, newline: false },
]

const serialize = (v: unknown, f: Format): string =>
  (f.indent === 0 ? JSON.stringify(v) : JSON.stringify(v, null, f.indent)) +
  (f.newline ? '\n' : '')

const STRING = String.raw`"(?:[^"\\]|\\.)*"`
/** The original text with every location entry cut out, by string edit. */
const cutLocation = (text: string): string =>
  text
    .replace(new RegExp(String.raw`,\s*"location":\s*${STRING}`, 'g'), '')
    .replace(new RegExp(String.raw`"location":\s*${STRING},\s*`, 'g'), '')
/** The original text with every location value replaced by "". */
const blankLocation = (text: string): string =>
  text.replace(new RegExp(String.raw`("location":\s*)${STRING}`, 'g'), '$1""')

const decoded = (bytes: Buffer): string => {
  let b = bytes
  while (b[0] === 0x1f && b[1] === 0x8b) b = gunzipSync(b)
  return b.toString('utf-8')
}

const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64')

describe('rewriteLocation: only location changes, byte for byte', () => {
  for (const f of FORMATS) {
    for (const gzip of [false, true]) {
      const label = `indent ${f.indent}, newline ${f.newline}, gzip ${gzip}`

      it(`district file loses the key in clubs[] (${label})`, () => {
        const text = serialize(district(), f)
        const stored = Buffer.from(text)
        const out = rewriteLocation(
          gzip ? gzipSync(stored, { level: 9 }) : stored,
          'district'
        )
        expect(out.kind).toBe('rewrite')
        if (out.kind !== 'rewrite') return
        expect(decoded(out.bytes)).toBe(cutLocation(text))
        expect(out.values).toBe(2)
        expect(out.gzipLayers).toBe(gzip ? 1 : 0)
      })

      it(`analytics file loses the key in allClubs[] (${label})`, () => {
        const text = serialize(analytics(), f)
        const stored = Buffer.from(text)
        const out = rewriteLocation(
          gzip ? gzipSync(stored) : stored,
          'analytics'
        )
        expect(out.kind).toBe('rewrite')
        if (out.kind !== 'rewrite') return
        expect(decoded(out.bytes)).toBe(cutLocation(text))
        expect(out.values).toBe(2)
      })

      it(`reports file keeps the key as '' (${label})`, () => {
        const text = serialize(reports(), f)
        const stored = Buffer.from(text)
        const out = rewriteLocation(gzip ? gzipSync(stored) : stored, 'reports')
        expect(out.kind).toBe('rewrite')
        if (out.kind !== 'rewrite') return
        expect(decoded(out.bytes)).toBe(blankLocation(text))
        expect(out.values).toBe(2)
      })
    }
  }

  it('keeps the gzip layer at the original compression level', () => {
    const stored = gzipSync(Buffer.from(JSON.stringify(district(), null, 2)), {
      level: 9,
    })
    const out = rewriteLocation(stored, 'district')
    if (out.kind !== 'rewrite') throw new Error('expected a rewrite')
    // RFC 1952 XFL byte: 2 is maximum compression.
    expect(out.bytes[8]).toBe(stored[8])
    expect(gunzipSync(out.bytes).toString('utf-8')).not.toContain('location')
  })

  it('leaves a file with no location text alone', () => {
    const clean = {
      data: { clubs: [{ clubId: '1', location: '' }, { clubId: '2' }] },
    }
    expect(
      rewriteLocation(Buffer.from(JSON.stringify(clean)), 'district')
    ).toEqual({
      kind: 'clean',
    })
    const reportsClean = { sections: { a: { records: [{ location: '' }] } } }
    expect(
      rewriteLocation(Buffer.from(JSON.stringify(reportsClean)), 'reports')
    ).toEqual({ kind: 'clean' })
  })

  it('refuses a file whose JSON format would not round-trip', () => {
    const text = '{"data": {"clubs": [{"clubId":"1","location":"x"}]}}'
    expect(rewriteLocation(Buffer.from(text), 'district')).toEqual({
      kind: 'skip',
      reason: 'format-not-reproducible',
    })
  })

  it('refuses a file with location text outside the known rows', () => {
    const v = {
      data: { clubs: [{ location: 'x' }], other: [{ location: 'y' }] },
    }
    expect(rewriteLocation(Buffer.from(JSON.stringify(v)), 'district')).toEqual(
      {
        kind: 'skip',
        reason: 'location-outside-known-rows',
      }
    )
  })

  it('refuses a file that is not JSON', () => {
    expect(
      rewriteLocation(Buffer.from(`{"location":"${SECRET}"`), 'district')
    ).toEqual({
      kind: 'skip',
      reason: 'not-json',
    })
  })
})

describe('rewriteFamilyOf and inputs', () => {
  it('maps each published family to its rule', () => {
    expect(rewriteFamilyOf('snapshots/2026-10-11/district_61.json')).toEqual({
      family: 'district',
      kind: 'district',
    })
    expect(
      rewriteFamilyOf(
        'snapshots/2026-10-11/analytics/district_61_analytics.json'
      )
    ).toEqual({ family: 'analytics', kind: 'analytics' })
    expect(
      rewriteFamilyOf(
        'snapshots/2026-10-31/revisions/2026-10-30/district_F.json'
      )
    ).toEqual({ family: 'revisions', kind: 'district' })
    expect(
      rewriteFamilyOf('snapshots/2017-06-30/district_61_reports.json')
    ).toEqual({
      family: 'reports',
      kind: 'reports',
    })
    expect(
      rewriteFamilyOf(
        'snapshots/2026-10-11/analytics/district_61_clubhealth.json'
      )
    ).toBeNull()
    expect(rewriteFamilyOf('snapshots/2026-10-11/metadata.json')).toBeNull()
  })

  it('names the backup under the granted prefix, keeping the object path', () => {
    expect(
      backupObjectName(
        '20261210T120000Z',
        'snapshots/2026-10-11/district_61.json'
      )
    ).toBe(
      'location-3460-20261210T120000Z/prod/snapshots/2026-10-11/district_61.json'
    )
    expect(BACKUP_PREFIX).toBe('location-3460-')
    expect(() => backupObjectName('2026-12-10', 'x')).toThrow()
    expect(() => backupObjectName('20261210T120000Z/../x', 'x')).toThrow()
  })

  it('parses the families input', () => {
    expect(parseFamilies('all')).toEqual([
      'district',
      'analytics',
      'revisions',
      'reports',
    ])
    expect(parseFamilies('reports')).toEqual(['reports'])
    expect(parseFamilies('district,analytics')).toEqual([
      'district',
      'analytics',
    ])
    expect(() => parseFamilies('clubhealth')).toThrow()
    expect(() => parseFamilies('')).toThrow()
  })
})

// ── The runner, over an in-memory bucket ─────────────────────────────────

interface Stored {
  bytes: Buffer
  generation: number
  meta: Omit<StoredObjectMeta, 'name' | 'generation' | 'md5Hash' | 'size'>
}

const HEADERS = {
  contentType: 'application/json',
  contentEncoding: 'gzip',
  cacheControl: 'public, max-age=3600, must-revalidate, no-transform',
  contentDisposition: 'inline',
  contentLanguage: 'en',
  metadata: { origin: 'daily', runId: '42' },
}

class FakeBucket implements RewriteIo {
  objects = new Map<string, Stored>()
  backups = new Map<
    string,
    { bytes: Buffer; source: string; generation: string }
  >()
  calls: string[] = []
  nextGeneration = 1000
  /** Hooks a test sets to make a call fail. */
  failBackup: ((name: string) => Error | null) | null = null
  failWrite: ((name: string) => Error | null) | null = null
  corruptBackup = false
  failRead: ((name: string) => Error | null) | null = null

  put(name: string, value: unknown, gzip = true, indent: 0 | 2 = 2): void {
    const text =
      indent === 0 ? JSON.stringify(value) : JSON.stringify(value, null, 2)
    this.putRaw(
      name,
      gzip ? gzipSync(Buffer.from(text), { level: 9 }) : Buffer.from(text)
    )
  }

  putRaw(name: string, bytes: Buffer): void {
    this.objects.set(name, {
      bytes,
      generation: this.nextGeneration++,
      meta: { ...HEADERS },
    })
  }

  metaOf(name: string, o: Stored): StoredObjectMeta {
    return {
      name,
      generation: String(o.generation),
      md5Hash: md5(o.bytes),
      crc32c: `crc-${md5(o.bytes)}`,
      size: String(o.bytes.length),
      ...o.meta,
      metadata: { ...(o.meta.metadata ?? {}) },
    }
  }

  async list(prefix: string): Promise<StoredObjectMeta[]> {
    this.calls.push(`list ${prefix}`)
    return [...this.objects.entries()]
      .filter(([n]) => n.startsWith(prefix))
      .map(([n, o]) => this.metaOf(n, o))
  }

  async read(name: string, generation: string): Promise<Buffer> {
    this.calls.push(`read ${name}@${generation}`)
    const err = this.failRead?.(name)
    if (err) throw err
    const o = this.objects.get(name)!
    if (String(o.generation) !== generation)
      throw Object.assign(new Error('gone'), { code: 404 })
    return o.bytes
  }

  async backup(name: string, generation: string, backupName: string) {
    this.calls.push(`backup ${name}@${generation} -> ${backupName}`)
    const err = this.failBackup?.(name)
    if (err) throw err
    if (this.backups.has(backupName)) {
      throw Object.assign(new Error('precondition'), { code: 412 })
    }
    const o = this.objects.get(name)!
    if (String(o.generation) !== generation)
      throw Object.assign(new Error('gone'), { code: 404 })
    this.backups.set(backupName, { bytes: o.bytes, source: name, generation })
    const meta = this.metaOf(backupName, { ...o, generation: 1 })
    return this.corruptBackup ? { ...meta, md5Hash: 'not-the-same' } : meta
  }

  async write(
    name: string,
    bytes: Buffer,
    metadata: WriteMetadata,
    ifGenerationMatch: string
  ): Promise<StoredObjectMeta> {
    this.calls.push(`write ${name} if ${ifGenerationMatch}`)
    const err = this.failWrite?.(name)
    if (err) throw err
    const o = this.objects.get(name)!
    if (String(o.generation) !== ifGenerationMatch) {
      throw Object.assign(new Error('precondition'), { code: 412 })
    }
    const next: Stored = {
      bytes,
      generation: this.nextGeneration++,
      meta: { ...metadata, metadata: { ...(metadata.metadata ?? {}) } },
    }
    this.objects.set(name, next)
    return this.metaOf(name, next)
  }
}

const D = (date: string, id = '61') => `snapshots/${date}/district_${id}.json`
const A = (date: string, id = '61') =>
  `snapshots/${date}/analytics/district_${id}_analytics.json`
const R = (date: string, id = '61') =>
  `snapshots/${date}/district_${id}_reports.json`
const V = (date: string, asOf: string, id = '61') =>
  `snapshots/${date}/revisions/${asOf}/district_${id}.json`

function seed(): FakeBucket {
  const b = new FakeBucket()
  b.put(D('2026-10-11'), district())
  b.put(D('2026-10-12'), district(), false)
  b.put(D('2026-10-12', '62'), { data: { clubs: [{ clubId: '9' }] } })
  b.put(A('2026-10-11'), analytics(), true, 0)
  b.put(V('2026-10-31', '2026-10-30'), district())
  b.put(R('2017-06-30'), reports())
  b.put(R('2026-10-11'), reports(), false)
  b.put(
    'snapshots/2026-10-11/analytics/district_61_clubhealth.json',
    analytics()
  )
  b.put('snapshots/2026-10-11/metadata.json', { location: SECRET })
  return b
}

const STAMP = '20261210T120000Z'
const logLines = () => {
  const lines: string[] = []
  return { lines, log: (l: string) => void lines.push(l) }
}

const ALL = ['district', 'analytics', 'revisions', 'reports'] as const

describe('runRewrite: dry run writes nothing', () => {
  it('reads and counts, and never calls backup or write', async () => {
    const b = seed()
    const before = new Map([...b.objects].map(([k, v]) => [k, v.generation]))
    const { lines, log } = logLines()
    const { summary, rows } = await runRewrite(b, {
      from: null,
      to: null,
      families: ALL,
      dryRun: true,
      backupStamp: null,
      log,
    })
    expect(b.calls.filter(c => /^(backup|write)/.test(c))).toEqual([])
    expect(b.backups.size).toBe(0)
    expect(new Map([...b.objects].map(([k, v]) => [k, v.generation]))).toEqual(
      before
    )

    expect(summary.dryRun).toBe(true)
    expect(summary.backupPrefix).toBeNull()
    expect(summary.objectsInScope).toBe(7)
    expect(summary.byFamily['district']).toMatchObject({
      objects: 3,
      clean: 1,
      planned: 2,
      rewritten: 0,
      values: 4,
      dates: 2,
      firstDate: '2026-10-11',
      lastDate: '2026-10-12',
    })
    expect(summary.byFamily['analytics']).toMatchObject({
      objects: 1,
      planned: 1,
      values: 2,
    })
    expect(summary.byFamily['revisions']).toMatchObject({
      objects: 1,
      planned: 1,
      values: 2,
    })
    expect(summary.byFamily['reports']).toMatchObject({
      objects: 2,
      planned: 2,
      values: 4,
      firstDate: '2017-06-30',
      lastDate: '2026-10-11',
    })
    const plannedBytes = rows
      .filter(r => r.action === 'planned')
      .reduce((n, r) => n + r.bytes, 0)
    expect(summary.total.bytes).toBe(plannedBytes)
    expect(plannedBytes).toBeGreaterThan(0)
    expect(summary.total.planned).toBe(6)
    expect(lines.join('\n')).toMatch(/dry run/i)
  })

  it('limits the scope by date range and family', async () => {
    const b = seed()
    const { log } = logLines()
    const { summary } = await runRewrite(b, {
      from: '2026-10-11',
      to: '2026-10-11',
      families: ['district', 'reports'],
      dryRun: true,
      backupStamp: null,
      log,
    })
    expect(summary.objectsInScope).toBe(2)
    expect(summary.byFamily['district']).toMatchObject({
      objects: 1,
      planned: 1,
    })
    expect(summary.byFamily['reports']).toMatchObject({
      objects: 1,
      planned: 1,
    })
    expect(summary.byFamily['analytics']).toBeUndefined()
    // A one-date run lists only that date's prefix.
    expect(b.calls.filter(c => c.startsWith('list'))).toEqual([
      'list snapshots/2026-10-11/',
    ])
  })

  it('refuses a real run without a valid backup stamp', async () => {
    const { log } = logLines()
    await expect(
      runRewrite(seed(), {
        from: null,
        to: null,
        families: ALL,
        dryRun: false,
        backupStamp: null,
        log,
      })
    ).rejects.toThrow()
  })
})

describe('runRewrite: real run backs up, then rewrites conditionally', () => {
  const execute = (b: FakeBucket, log = logLines().log) =>
    runRewrite(b, {
      from: null,
      to: null,
      families: ALL,
      dryRun: false,
      backupStamp: STAMP,
      concurrency: 1,
      log,
    })

  it('backs each object up before it writes it, pinned to the listed generation', async () => {
    const b = seed()
    const gen = String(b.objects.get(D('2026-10-11'))!.generation)
    const original = b.objects.get(D('2026-10-11'))!.bytes
    const { summary } = await execute(b)
    const backupAt = b.calls.indexOf(
      `backup ${D('2026-10-11')}@${gen} -> location-3460-${STAMP}/prod/${D('2026-10-11')}`
    )
    const writeAt = b.calls.indexOf(`write ${D('2026-10-11')} if ${gen}`)
    expect(backupAt).toBeGreaterThan(-1)
    expect(writeAt).toBeGreaterThan(backupAt)
    expect(
      b.backups
        .get(`location-3460-${STAMP}/prod/${D('2026-10-11')}`)!
        .bytes.equals(original)
    ).toBe(true)
    expect(summary.total.rewritten).toBe(6)
    expect(summary.backupPrefix).toBe(`location-3460-${STAMP}/prod/`)
    // Nothing outside the families is touched.
    expect(
      b.calls.some(c => c.includes('clubhealth') && !c.startsWith('list'))
    ).toBe(false)
    expect(
      b.calls.some(c => c.includes('metadata.json') && !c.startsWith('list'))
    ).toBe(false)
  })

  it('keeps every header and custom metadata key of the original', async () => {
    const b = seed()
    await execute(b)
    for (const name of [D('2026-10-11'), A('2026-10-11'), R('2017-06-30')]) {
      expect(b.objects.get(name)!.meta).toEqual(HEADERS)
    }
  })

  it('leaves no location text and keeps the reports key as ""', async () => {
    const b = seed()
    await execute(b)
    const d = decoded(b.objects.get(D('2026-10-11'))!.bytes)
    expect(d).not.toContain('"location"')
    const r = JSON.parse(decoded(b.objects.get(R('2017-06-30'))!.bytes))
    expect(
      r.sections.educationAchievements.records.map(
        (x: { location: string }) => x.location
      )
    ).toEqual(['', '', ''])
  })

  it('does not write when the backup copy does not match the source', async () => {
    const b = seed()
    b.corruptBackup = true
    const { summary } = await execute(b)
    expect(b.calls.filter(c => c.startsWith('write'))).toEqual([])
    expect(summary.total.backupFailed).toBe(6)
    expect(summary.total.rewritten).toBe(0)
  })

  it('does not write when the backup object already exists', async () => {
    const b = seed()
    b.backups.set(`location-3460-${STAMP}/prod/${D('2026-10-11')}`, {
      bytes: Buffer.from('x'),
      source: '',
      generation: '1',
    })
    const { rows } = await execute(b)
    const row = rows.find(r => r.path === D('2026-10-11'))!
    expect(row.action).toBe('backup-failed')
    expect(
      b.calls.some(
        c => c === `write ${D('2026-10-11')} if ${row.oldGeneration}`
      )
    ).toBe(false)
  })

  it('counts a changed generation once and never retries or overwrites it', async () => {
    const b = seed()
    const name = D('2026-10-11')
    // A writer lands between the listing and our write.
    const realBackup = b.backup.bind(b)
    b.backup = async (n, g, bn) => {
      const meta = await realBackup(n, g, bn)
      if (n === name) b.objects.get(name)!.generation = 99_999
      return meta
    }
    const { rows, summary } = await execute(b)
    expect(rows.find(r => r.path === name)!.action).toBe('precondition-failed')
    expect(summary.total.preconditionFailed).toBe(1)
    expect(b.calls.filter(c => c.startsWith(`write ${name} `))).toHaveLength(1)
    expect(b.objects.get(name)!.generation).toBe(99_999)
  })

  it('is idempotent: a second run finds every object clean', async () => {
    const b = seed()
    await execute(b)
    b.calls.length = 0
    const { summary } = await runRewrite(b, {
      from: null,
      to: null,
      families: ALL,
      dryRun: false,
      backupStamp: '20261210T130000Z',
      log: logLines().log,
    })
    expect(b.calls.filter(c => /^(backup|write)/.test(c))).toEqual([])
    expect(summary.total.clean).toBe(7)
    expect(summary.total.rewritten).toBe(0)
  })
})

describe('runRewrite: no value reaches any output', () => {
  const leaky = (msg = `failed on ${SECRET} at ${CLUB_NAME} ${STREET}`) =>
    Object.assign(new Error(msg), { code: 'ESECRET', stack: msg })

  it('holds no location, club or street text in logs, summary, markdown or CSV', async () => {
    const b = seed()
    // Not JSON, quoting a value.
    b.putRaw(D('2026-10-13'), Buffer.from(`{"location":"${SECRET}",`))
    // Location text outside the known rows.
    b.put(D('2026-10-14'), { data: { clubs: [], extra: { location: SECRET } } })
    // A format that does not round-trip.
    b.putRaw(
      D('2026-10-15'),
      Buffer.from(`{"data": {"clubs": [{"location":"${SECRET}"}]}}`)
    )
    b.put(D('2026-10-16'), district())
    b.put(D('2026-10-17'), district())
    b.put(D('2026-10-18'), district())
    b.failRead = n => (n === D('2026-10-16') ? leaky() : null)
    b.failBackup = n => (n === D('2026-10-17') ? leaky() : null)
    b.failWrite = n => (n === D('2026-10-18') ? leaky() : null)

    for (const dryRun of [true, false]) {
      const { lines, log } = logLines()
      const result = await runRewrite(b, {
        from: null,
        to: null,
        families: ALL,
        dryRun,
        backupStamp: dryRun ? null : STAMP,
        concurrency: 2,
        log,
      })
      const outputs = [
        lines.join('\n'),
        JSON.stringify(result.summary),
        JSON.stringify(result.rows),
        result.markdown,
        result.objectsCsv,
      ].join('\n')
      for (const s of SENTINELS) expect(outputs, s).not.toContain(s)
      expect(outputs).not.toContain('ESECRET')
      const reasons = result.rows.map(r => r.reason).filter(Boolean)
      expect(reasons.length).toBeGreaterThan(0)
    }
  })

  it('never reads an error message or stack in the library or the CLI', () => {
    for (const f of [
      'scripts/lib/locationRewrite.ts',
      'scripts/location-rewrite.ts',
    ]) {
      const p = path.resolve(process.cwd(), f)
      const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : ''
      expect(text, f).not.toBe('')
      expect(text, f).not.toMatch(/\.message\b|\.stack\b/)
      // stdout carries the summary only (R4); logs go to stderr.
      expect(text, f).not.toMatch(/console\.log\(/)
    }
  })
})

describe('censusRemaining: the after-check reads the census counts', () => {
  const family = (objectsWithLocationNonEmpty: number, errors = 0) => ({
    objectsWithLocationNonEmpty,
    errors,
  })
  const census = (families: Record<string, ReturnType<typeof family>>) =>
    ({ errors: 0, families }) as unknown as CensusSummary

  it('counts only the families in scope, plus the legacy ones', () => {
    const c = census({
      'snapshot:district': family(0),
      'snapshot:analytics': family(3),
      'snapshot:reports': family(0),
      'revisions:district': family(1),
      'snapshot:clubhealth-legacy': family(0),
    })
    expect(censusRemaining(c, ['district', 'reports']).objects).toBe(0)
    expect(censusRemaining(c, ['analytics']).objects).toBe(3)
    expect(censusRemaining(c, ALL).objects).toBe(4)
    expect(censusRemaining(c, ALL).byFamily).toEqual({
      'snapshot:analytics': 3,
      'revisions:district': 1,
    })
    const legacy = census({ 'snapshot:vulnerable-clubs-legacy': family(2) })
    expect(censusRemaining(legacy, ['reports']).objects).toBe(2)
  })

  it('reports census read failures', () => {
    const c = { ...census({ 'snapshot:district': family(0, 2) }), errors: 2 }
    expect(censusRemaining(c, ALL).errors).toBe(2)
  })
})
