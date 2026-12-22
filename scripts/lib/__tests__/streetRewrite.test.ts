/**
 * #3593: the rewrite that removes `address.street` from past files.
 *
 * Synthetic files and an in-memory bucket only; no real object is read.
 * - only `address.street` changes (plus coordinates, when rounding is on),
 *   checked leaf by leaf; a change to `address.postalCode` fails the check,
 *   because postal codes stay published in full;
 * - a dry run calls neither backup nor write; a real run backs up create
 *   only, then writes with ifGenerationMatch; a re-run finds nothing left;
 * - no value reaches a log line or an output.
 */

import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { StoredObjectMeta, WriteMetadata } from '../stripClubContact.js'
import { PROD_BUCKET, type RewriteIo } from '../locationRewrite.js'
import { runCensus, type CensusSummary } from '../locationCensus.js'
import { planRestore, type ObjectCopy } from '../dataRestorePlan.js'
import {
  FORWARD_ROUNDING_MERGED,
  STREET_BACKUP_PREFIX,
  checkCdn,
  disallowedChanges,
  leafChanges,
  parseStreetArgs,
  rewriteStreetObject,
  runStreetRewrite,
  streetCensusRemaining,
  streetFamilyOf,
} from '../streetRewrite.js'

const STREET = 'SENTINEL-12-Hidden-Lane'
const CLUB = 'SENTINEL Speakers'
const POSTAL = 'K1A 0B1'

const address = () => ({ street: STREET, city: 'Ottawa', postalCode: POSTAL })
const point = () => ({ lat: 45.123456, lng: -75.654321 })

const district = () => ({
  districtId: '61',
  data: {
    clubs: [
      {
        clubId: '1',
        clubName: CLUB,
        address: address(),
        coordinates: point(),
      },
      { clubId: '2', address: { street: STREET } },
      { clubId: '3', address: { city: 'Gatineau' } },
    ],
    clubPerformance: [{ 'Club Number': '1', address: address() }],
  },
})

const districtWithoutStreet = () => ({
  districtId: '61',
  data: {
    clubs: [
      {
        clubId: '1',
        clubName: CLUB,
        address: { city: 'Ottawa', postalCode: POSTAL },
        coordinates: point(),
      },
      { clubId: '2' },
      { clubId: '3', address: { city: 'Gatineau' } },
    ],
    clubPerformance: [
      { 'Club Number': '1', address: { city: 'Ottawa', postalCode: POSTAL } },
    ],
  },
})

const compact = (v: unknown) => Buffer.from(JSON.stringify(v))
const decoded = (b: Buffer): string =>
  (b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b).toString('utf-8')

describe('streetFamilyOf (#3593)', () => {
  const at = (rest: string) => `snapshots/2026-10-14/${rest}`
  it.each([
    ['district_61.json', 'district'],
    ['analytics/district_61_analytics.json', 'analytics'],
    ['revisions/2026-11-04/district_61.json', 'revisions'],
    ['analytics/district_61_clubhealth.json', 'clubhealth'],
    ['analytics/district_61_vulnerable-clubs.json', 'vulnerable-clubs'],
    ['analytics/district_61_club-trends-index.json', 'club-trends-index'],
    ['analytics/district_61_membership.json', 'other-legacy'],
    ['analytics/district_61_year-over-year.json', 'other-legacy'],
    ['clubs-by-region/07.json', 'clubs-by-region'],
  ])('%s is %s', (rest, family) => {
    expect(streetFamilyOf(at(rest))).toBe(family)
  })

  it('leaves other files out', () => {
    expect(streetFamilyOf(at('district_61_reports.json'))).toBeNull()
    expect(streetFamilyOf(at('manifest.json'))).toBeNull()
    expect(streetFamilyOf('time-series/district_61/x.json')).toBeNull()
  })
})

describe('the leaf diff allows only the street (#3593)', () => {
  const off = { roundCoordinates: false }
  const on = { roundCoordinates: true }
  const bad = (a: unknown, b: unknown, opts = off) =>
    disallowedChanges(leafChanges(a, b), opts).map(c => c.path.join('.'))

  it('allows a removed address.street, and an address emptied by it', () => {
    expect(bad(district(), districtWithoutStreet())).toEqual([])
  })

  it('fails when address.postalCode changes or is removed', () => {
    const before = { address: { street: STREET, postalCode: POSTAL } }
    for (const after of [
      { address: { postalCode: 'K1A' } },
      { address: {} },
      {},
    ]) {
      expect(bad(before, after), JSON.stringify(after)).toContain(
        'address.postalCode'
      )
      expect(bad(before, after, on)).toContain('address.postalCode')
    }
  })

  it('fails a changed or added street', () => {
    expect(
      bad({ address: { street: 'a' } }, { address: { street: '' } })
    ).toEqual(['address.street'])
    expect(bad({ address: {} }, { address: { street: 'a' } })).not.toEqual([])
  })

  it('fails a street key removed outside an address', () => {
    expect(bad({ club: { street: 'a', n: 1 } }, { club: { n: 1 } })).toEqual([
      'club.street',
    ])
  })

  it('fails any other change, a dropped row and a type change', () => {
    expect(bad({ a: 1 }, { a: 2 })).toEqual(['a'])
    expect(bad({ a: [1, 2] }, { a: [1] })).toEqual(['a.1'])
    expect(bad({ a: [] }, { a: {} })).not.toEqual([])
  })

  it('allows rounded coordinates only when the flag is on', () => {
    const before = { coordinates: point() }
    const after = { coordinates: { lat: 45.123, lng: -75.654 } }
    expect(bad(before, after)).toHaveLength(2)
    expect(bad(before, after, on)).toEqual([])
  })

  it('fails a coordinate moved further than the rounding', () => {
    expect(
      bad(
        { coordinates: point() },
        { coordinates: { lat: 45.124, lng: -75.654321 } },
        on
      )
    ).toEqual(['coordinates.lat'])
  })
})

describe('rewriteStreetObject (#3593)', () => {
  for (const indent of [0, 2, 4]) {
    for (const gzip of [false, true]) {
      it(`removes only the street (indent ${indent}, gzip ${gzip})`, () => {
        const text = JSON.stringify(district(), null, indent)
        const raw = Buffer.from(text)
        const out = rewriteStreetObject(
          gzip ? gzipSync(raw) : raw,
          'snapshots/2026-10-14/district_61.json',
          { roundCoordinates: false }
        )
        expect(out.kind).toBe('rewrite')
        if (out.kind !== 'rewrite') return
        expect(decoded(out.bytes)).toBe(
          JSON.stringify(districtWithoutStreet(), null, indent)
        )
        expect(out.streets).toBe(3)
        expect(out.coordinates).toBe(0)
      })
    }
  }

  it('rounds coordinates to 3 decimals only when asked', () => {
    const out = rewriteStreetObject(
      compact(district()),
      'snapshots/2026-10-14/district_61.json',
      { roundCoordinates: true }
    )
    if (out.kind !== 'rewrite') throw new Error('expected a rewrite')
    const after = JSON.parse(decoded(out.bytes))
    expect(after.data.clubs[0].coordinates).toEqual({
      lat: 45.123,
      lng: -75.654,
    })
    expect(after.data.clubs[0].address.postalCode).toBe(POSTAL)
    expect(out.coordinates).toBe(1)
  })

  it('rounds clubs-by-region rows and world points', () => {
    const file = {
      clubs: [{ id: '1', lat: 45.123456, lng: -75.5 }],
      points: [['1', 45.123456, -75.654321, '61', 't']],
    }
    const out = rewriteStreetObject(
      compact(file),
      'snapshots/2026-10-14/clubs-by-region/world-points.json',
      { roundCoordinates: true }
    )
    // The synthetic file is not a real world-points file; the contract check
    // only refuses issues the original did not have.
    if (out.kind !== 'rewrite') throw new Error(`got ${out.kind}`)
    expect(JSON.parse(decoded(out.bytes))).toEqual({
      clubs: [{ id: '1', lat: 45.123, lng: -75.5 }],
      points: [['1', 45.123, -75.654, '61', 't']],
    })
  })

  it('leaves a clean file alone', () => {
    expect(
      rewriteStreetObject(
        compact(districtWithoutStreet()),
        'snapshots/2026-10-14/district_61.json',
        { roundCoordinates: false }
      )
    ).toEqual({ kind: 'clean' })
  })

  it('skips a file whose bytes it cannot reproduce', () => {
    const out = rewriteStreetObject(
      Buffer.from(`{ "address": {"street":"${STREET}"} }`),
      'snapshots/2026-10-14/district_61.json',
      { roundCoordinates: false }
    )
    expect(out).toEqual({ kind: 'skip', reason: 'format-not-reproducible' })
  })
})

describe('a shape the census does not recognise is never passed (#3593)', () => {
  const PATH_61 = 'snapshots/2026-10-14/district_61.json'
  const outcome = (body: unknown, roundCoordinates = false) =>
    rewriteStreetObject(compact(body), PATH_61, { roundCoordinates })

  it.each([
    ['Address.Street', { a: { Address: { Street: STREET } } }],
    ['street beside a flat address', { a: { address: 'x', street: STREET } }],
    ['a street that is not text', { a: { address: { street: [STREET] } } }],
    [
      'one of each beside a readable street',
      { a: { address: { street: STREET } }, b: { streetName: STREET } },
    ],
  ])('skips %s', (_label, body) => {
    expect(outcome(body)).toEqual({
      kind: 'skip',
      reason: 'unrecognised-street',
    })
  })

  it('skips an unreadable coordinate only when rounding', () => {
    const body = { a: { latitude: 45.12345, address: { street: STREET } } }
    expect(outcome(body, true)).toEqual({
      kind: 'skip',
      reason: 'unrecognised-coordinate',
    })
    expect(outcome(body).kind).toBe('rewrite')
  })
})

// The restore planner is unchanged; these pin what it does with a rewritten
// object, which the runbook's "after a restore" steps rest on.
describe('the restore planner and a rewritten object (#3593)', () => {
  const RUN = '2026-12-23T12:00:00.000Z'
  const REWRITE = '2026-12-24T12:00:00.000Z'
  const copy = (
    generation: string,
    timeCreated: string,
    softDeleteTime?: string
  ): ObjectCopy => ({
    name: 'snapshots/2026-10-14/district_61.json',
    bucket: PROD_BUCKET,
    generation,
    timeCreated,
    ...(softDeleteTime ? { softDeleteTime } : {}),
  })
  const plan = (since: string, until: string, soft: ObjectCopy[]) =>
    planRestore({
      live: [copy('3', REWRITE)],
      softDeleted: soft,
      since,
      until,
      paths: ['snapshots/2026-10-14/district_61.json'],
      now: Date.parse('2026-12-26T00:00:00Z'),
    }).entries[0]
  const original = copy('1', '2026-10-14T12:00:00.000Z', RUN)
  const fromRun = copy('2', RUN, REWRITE)

  it('refuses it when the bad window ended before the rewrite', () => {
    const entry = plan('2026-12-23T11:00:00Z', '2026-12-23T13:00:00Z', [
      original,
      fromRun,
    ])
    expect(entry).toMatchObject({ action: 'refuse' })
  })

  it('leaves it when the bad run began after the rewrite', () => {
    const entry = plan('2026-12-25T00:00:00Z', '2026-12-25T01:00:00Z', [
      original,
      fromRun,
    ])
    expect(entry).toMatchObject({ action: 'noop' })
  })

  it('picks the pre-rewrite generation when the window spans the rewrite', () => {
    const entry = plan('2026-12-23T11:00:00Z', '2026-12-24T13:00:00Z', [
      original,
      fromRun,
    ])
    expect(entry).toMatchObject({ action: 'restore', generation: '1' })
  })
})

// ── The run ──────────────────────────────────────────────────────────────

const STAMP = '20261222T120000Z'
const md5 = (b: Buffer) => createHash('md5').update(b).digest('base64')
const PATH = 'snapshots/2026-10-14/district_61.json'
const TRENDS =
  'snapshots/2026-10-14/analytics/district_61_club-trends-index.json'
const SHARD = 'snapshots/2026-10-14/clubs-by-region/07.json'

function bucket(files: Record<string, unknown>) {
  const store = new Map<string, { bytes: Buffer; generation: number }>()
  for (const [name, body] of Object.entries(files)) {
    store.set(name, { bytes: gzipSync(compact(body)), generation: 1 })
  }
  const calls: string[] = []
  const meta = (name: string): StoredObjectMeta => {
    const o = store.get(name)!
    return {
      name,
      generation: String(o.generation),
      size: String(o.bytes.length),
      md5Hash: md5(o.bytes),
      contentType: 'application/json',
      contentEncoding: 'gzip',
      cacheControl: 'public, max-age=3600',
    }
  }
  const io: RewriteIo = {
    bucket: PROD_BUCKET,
    list: async prefix =>
      [...store.keys()].filter(n => n.startsWith(prefix)).map(meta),
    read: async name => store.get(name)!.bytes,
    backup: async (name, generation, backupName) => {
      calls.push(`backup ${name}@${generation} -> ${backupName}`)
      return meta(name)
    },
    write: async (name, bytes, metadata: WriteMetadata, ifGenerationMatch) => {
      calls.push(`write ${name} if ${ifGenerationMatch}`)
      const o = store.get(name)!
      if (String(o.generation) !== ifGenerationMatch) {
        throw Object.assign(new Error(STREET), { code: 412 })
      }
      store.set(name, { bytes, generation: o.generation + 1 })
      return { ...meta(name), ...metadata }
    },
  }
  return { io, calls, store }
}

const run = async (
  b: ReturnType<typeof bucket>,
  extra: Partial<Parameters<typeof runStreetRewrite>[1]> = {}
) => {
  const logs: string[] = []
  const result = await runStreetRewrite(b.io, {
    from: null,
    to: null,
    families: 'all',
    dryRun: false,
    backupStamp: STAMP,
    roundCoordinates: false,
    log: line => logs.push(line),
    ...extra,
  })
  return { ...result, logs }
}

const files = () => ({
  [PATH]: district(),
  [TRENDS]: { data: { a: { address: address() } } },
  [SHARD]: { clubs: [{ id: '1', lat: 45.123456, lng: -75.5 }] },
})

describe('runStreetRewrite (#3593)', () => {
  it('writes nothing in a dry run', async () => {
    const b = bucket(files())
    const { summary } = await run(b, { dryRun: true, backupStamp: null })
    expect(b.calls).toEqual([])
    expect(summary.total).toMatchObject({ planned: 2, streets: 4 })
  })

  it('backs each object up before writing it, pinned to its generation', async () => {
    const b = bucket(files())
    const { summary, rows } = await run(b, { concurrency: 1 })
    expect(STREET_BACKUP_PREFIX).toBe('street-3593-')
    expect(b.calls).toEqual([
      `backup ${TRENDS}@1 -> street-3593-${STAMP}/prod/${TRENDS}`,
      `write ${TRENDS} if 1`,
      `backup ${PATH}@1 -> street-3593-${STAMP}/prod/${PATH}`,
      `write ${PATH} if 1`,
    ])
    expect(summary.total).toMatchObject({ rewritten: 2, errors: 0 })
    expect(rows.find(r => r.path === PATH)!.oldMd5).not.toBe('')
  })

  it('finds nothing left on a second run', async () => {
    const b = bucket(files())
    await run(b)
    b.calls.length = 0
    const { summary } = await run(b)
    expect(b.calls).toEqual([])
    expect(summary.total).toMatchObject({ clean: 3, rewritten: 0 })
  })

  it('never writes when the backup fails', async () => {
    const b = bucket(files())
    b.io.backup = async () => {
      throw Object.assign(new Error(STREET), { code: 412 })
    }
    const { summary } = await run(b)
    expect(b.calls).toEqual([])
    expect(summary.total.backupFailed).toBe(2)
  })

  it('honours the families and date inputs', async () => {
    const b = bucket(files())
    const one = await run(b, { dryRun: true, families: 'club-trends-index' })
    expect(one.summary.objectsInScope).toBe(1)
    const none = await run(b, { dryRun: true, to: '2026-10-13' })
    expect(none.summary.objectsInScope).toBe(0)
  })

  it('reads clubs-by-region either way, and plans it only when rounding', async () => {
    const b = bucket(files())
    const off = await run(b, { dryRun: true })
    expect(off.summary).toMatchObject({ objectsInScope: 3 })
    expect(off.summary.total.planned).toBe(2)
    const on = await run(b, { dryRun: true, roundCoordinates: true })
    expect(on.summary.total.planned).toBe(3)
  })

  it.each(['world.json', 'world-points.json', '07.json'])(
    'covers clubs-by-region/%s',
    file => {
      expect(
        streetFamilyOf(`snapshots/2026-10-14/clubs-by-region/${file}`)
      ).toBe('clubs-by-region')
    }
  )

  it('reports what it found in the census layout, to compare directly', async () => {
    const b = bucket({
      ...files(),
      'snapshots/2026-10-14/revisions/2026-11-04/district_61.json': district(),
    })
    const { markdown } = await run(b, { dryRun: true })
    const census = await runCensus(
      (await b.io.list('snapshots/')).map(m => ({
        name: m.name,
        size: Number(m.size),
        read: () => b.io.read(m.name, m.generation),
      })),
      {
        bucket: PROD_BUCKET,
        scope: 'all',
        from: null,
        to: null,
        concurrency: 1,
        log: () => {},
      }
    )
    const table = (text: string) =>
      text
        .split('### Street and coordinates (#3593)')[1]!
        .split('\n')
        .filter(l => l.startsWith('|'))
    expect(table(markdown)).toEqual(table(census.markdown))
    expect(table(markdown).join('\n')).toContain('revisions:district')
    expect(markdown).toContain(
      '3 files with a street, 3 with a coordinate over 3 decimals'
    )
  })

  it('outputs no value', async () => {
    const b = bucket(files())
    const r = await run(b)
    const out = [r.markdown, r.objectsCsv, JSON.stringify(r.summary), ...r.logs]
    expect(out.join('\n')).not.toMatch(/SENTINEL|K1A|45\.123/)
  })
})

describe('a file that is not valid UTF-8 (#3593)', () => {
  it('is skipped, not rewritten with replacement characters', () => {
    const bytes = Buffer.concat([
      Buffer.from('{"name":"'),
      Buffer.from([0xff]),
      Buffer.from(`","address":{"street":"${STREET}","city":"O"}}`),
    ])
    expect(
      rewriteStreetObject(bytes, 'snapshots/2026-10-14/district_61.json', {
        roundCoordinates: false,
      })
    ).toEqual({ kind: 'skip', reason: 'format-not-reproducible' })
  })
})

describe('parseStreetArgs (#3593)', () => {
  const base = ['--out-dir', 'o']
  const writing = [
    ...base,
    '--execute',
    '--confirm',
    'remove street in prod',
    '--backup-stamp',
    STAMP,
  ]
  const ok = (argv: string[], merged = false) =>
    parseStreetArgs(argv, {
      forwardRoundingMerged: merged,
      checkSince: '2026-12-01',
      autoRestore: 'off',
      today: '2026-12-21',
    }).ok

  it('is a dry run without rounding by default', () => {
    const p = parseStreetArgs(base)
    expect(p.ok && p.args).toMatchObject({
      target: 'prod',
      execute: false,
      roundCoordinates: false,
      families: 'all',
    })
  })

  it('writes only with the phrase for the target', () => {
    const rounded = [
      ...writing,
      '--round-coordinates',
      '--confirm-rounding',
      'round coordinates in prod',
    ]
    expect(ok(rounded, true)).toBe(true)
    expect(ok([...base, '--execute', '--backup-stamp', STAMP], true)).toBe(
      false
    )
    expect(ok([...rounded, '--bucket', 'staging', '--no-backup'], true)).toBe(
      false
    )
  })

  it('refuses dates that do not exist', () => {
    for (const date of ['2026-13-45', '2026-02-30', '2026-00-10']) {
      expect(ok([...base, '--from', date]), date).toBe(false)
      expect(ok([...base, '--to', date]), date).toBe(false)
    }
    expect(ok([...base, '--from', '2028-02-29'])).toBe(true)
  })

  it('backs up prod and not staging', () => {
    expect(ok([...base, '--no-backup'])).toBe(false)
    expect(ok([...base, '--bucket', 'staging'])).toBe(false)
    expect(ok([...base, '--bucket', 'staging', '--no-backup'])).toBe(true)
  })

  it('takes rounding now that the forward rounding change is merged', () => {
    expect(FORWARD_ROUNDING_MERGED).toBe(true)
    expect(parseStreetArgs([...base, '--round-coordinates']).ok).toBe(true)
    expect(ok([...base, '--round-coordinates'])).toBe(false)
  })

  it('then needs the separate rounding phrase to write', () => {
    const argv = [...writing, '--round-coordinates']
    expect(ok(argv, true)).toBe(false)
    expect(
      ok([...argv, '--confirm-rounding', 'round coordinates in prod'], true)
    ).toBe(true)
    // Counting is allowed without rounding; writing has nothing to do.
    expect(ok([...base, '--families', 'clubs-by-region'])).toBe(true)
    expect(
      ok([
        ...base,
        '--bucket',
        'staging',
        '--no-backup',
        '--families',
        'clubs-by-region',
        '--execute',
        '--confirm',
        'remove street in staging',
      ])
    ).toBe(false)
  })
})

describe('streetCensusRemaining (#3593)', () => {
  const census = {
    errors: 0,
    families: {
      'snapshot:district': {
        objectsWithStreet: 1,
        objectsWithCoordinatesOver3dp: 5,
      },
      'snapshot:other': {
        objectsWithStreet: 2,
        objectsWithCoordinatesOver3dp: 0,
      },
    },
  } as unknown as CensusSummary

  it('counts every family on an all run', () => {
    expect(streetCensusRemaining(census, 'all', false).objects).toBe(3)
    expect(streetCensusRemaining(census, 'all', true).objects).toBe(8)
  })

  it('is not clean while a key is unrecognised', () => {
    const unread = {
      errors: 0,
      families: {
        'snapshot:district': {
          objectsWithStreet: 0,
          objectsWithCoordinatesOver3dp: 0,
          unrecognisedStreet: 2,
          unrecognisedCoordinate: 3,
        },
      },
    } as unknown as CensusSummary
    expect(streetCensusRemaining(unread, 'all', false).unrecognised).toBe(2)
    expect(streetCensusRemaining(unread, 'all', true).unrecognised).toBe(5)
  })

  it('counts only the chosen family otherwise', () => {
    expect(streetCensusRemaining(census, 'district', false).objects).toBe(1)
    expect(streetCensusRemaining(census, 'analytics', false).objects).toBe(0)
  })
})

describe('checkCdn (#3593)', () => {
  const csv = [
    'path,family,action,newGeneration',
    `${PATH},district,rewritten,7`,
  ].join('\n')
  const serve = (body: unknown, generation: string) => async (url: string) => {
    expect(url).toBe(`https://cdn.example/${PATH}`)
    return { status: 200, generation, bytes: compact(body) }
  }
  const check = (body: unknown, generation = '7') =>
    checkCdn(csv, 'https://cdn.example', serve(body, generation))

  it('passes a served object with no street at the new generation', async () => {
    expect(await check(districtWithoutStreet())).toMatchObject({
      checked: 1,
      failed: 0,
    })
  })

  it('fails a served street or an old generation', async () => {
    expect((await check(district())).failed).toBe(1)
    expect((await check(districtWithoutStreet(), '6')).failed).toBe(1)
  })
})
