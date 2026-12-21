/**
 * #2475 phase 1 — the collector keeps every month-end reconciliation
 * revision. After a closing collection is transformed (and enriched) into
 * `snapshots/<monthEnd>/`, `recordRevision` copies its district files,
 * write-once, to `snapshots/<monthEnd>/revisions/<asOf>/` and upserts
 * `revisions/index.json`. Revision 0, the in-month view of the month end
 * the first close overwrites, is taken from the prior copy of the month end
 * (staging's, before this run uploads) while that copy is still pre-close.
 *
 * Fixtures are written to a temp cache dir; nothing touches GCS.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReconciliationRevisionIndexSchema } from '@taverns-red/shared-contracts'
import { recordRevision } from '../services/RevisionStore.js'

const MONTH_END = '2026-10-31'

let tmp: string
let snapshots: string
let prior: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revision-store-'))
  snapshots = path.join(tmp, 'snapshots')
  prior = path.join(tmp, 'prior')
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

interface SnapshotFixture {
  closing?: { collectionDate: string }
  districts?: Record<string, unknown>
  createdAt?: string
  failed?: string[]
  /** Written as all-districts-rankings.json when given (#2475 phase 3). */
  rankings?: unknown
}

/** A snapshot directory as TransformService writes it (metadata + districts). */
function writeSnapshot(dir: string, f: SnapshotFixture = {}): void {
  fs.mkdirSync(dir, { recursive: true })
  const districts = f.districts ?? {
    '61': { districtId: '61', clubs: 'low' },
    F: { districtId: 'F', clubs: 'f' },
  }
  const metadata: Record<string, unknown> = {
    snapshotId: MONTH_END,
    createdAt: f.createdAt ?? '2026-11-01T13:05:00.000Z',
    dataAsOfDate: MONTH_END,
    successfulDistricts: Object.keys(districts),
    failedDistricts: f.failed ?? [],
  }
  if (f.closing) {
    metadata['isClosingPeriodData'] = true
    metadata['collectionDate'] = f.closing.collectionDate
    metadata['logicalDate'] = MONTH_END
  }
  fs.writeFileSync(path.join(dir, 'metadata.json'), JSON.stringify(metadata))
  if (f.rankings !== undefined) {
    fs.writeFileSync(
      path.join(dir, 'all-districts-rankings.json'),
      JSON.stringify(f.rankings)
    )
  }
  for (const [id, body] of Object.entries(districts)) {
    fs.writeFileSync(
      path.join(dir, `district_${id}.json`),
      JSON.stringify(body)
    )
  }
}

const monthEndDir = () => path.join(snapshots, MONTH_END)
const revDir = () => path.join(monthEndDir(), 'revisions')
const readIndex = () =>
  ReconciliationRevisionIndexSchema.parse(
    JSON.parse(fs.readFileSync(path.join(revDir(), 'index.json'), 'utf-8'))
  )
const read = (rel: string) =>
  fs.readFileSync(path.join(monthEndDir(), rel), 'utf-8')

describe('recordRevision (#2475)', () => {
  it('copies the closing snapshot’s district files to revisions/<asOf>/ and indexes them', async () => {
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
    })

    expect(r.recorded).toBe(true)
    expect(r.revisionZero).toBe('no-prior')
    expect(r.written).toEqual([
      'revisions/2026-11-01/district_61.json',
      'revisions/2026-11-01/district_F.json',
      'revisions/index.json',
    ])
    expect(read('revisions/2026-11-01/district_61.json')).toBe(
      read('district_61.json')
    )
    expect(readIndex()).toEqual({
      schemaVersion: 1,
      monthEnd: MONTH_END,
      dataMonth: '2026-10',
      revisions: [
        {
          asOf: '2026-11-01',
          collectedAt: '2026-11-01T13:05:00.000Z',
          closing: true,
          successfulDistricts: ['61', 'F'],
        },
      ],
      final: null,
    })
  })

  it('captures revision 0 from a pre-close prior copy of the month end', async () => {
    writeSnapshot(prior, {
      createdAt: '2026-10-31T13:05:00.000Z',
      districts: { '61': { districtId: '61', clubs: 'in-month' } },
    })
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
      priorSnapshotDir: prior,
    })

    expect(r.revisionZero).toBe('recorded')
    expect(r.written[0]).toBe(`revisions/${MONTH_END}/district_61.json`)
    expect(JSON.parse(read(`revisions/${MONTH_END}/district_61.json`))).toEqual(
      { districtId: '61', clubs: 'in-month' }
    )
    expect(readIndex().revisions.map(x => [x.asOf, x.closing])).toEqual([
      [MONTH_END, false],
      ['2026-11-01', true],
    ])
    expect(readIndex().revisions[0]!.collectedAt).toBe(
      '2026-10-31T13:05:00.000Z'
    )
  })

  // #3593: staging's in-month copy may predate the collector dropping the
  // street, and the promotion gate holds the whole run over one.
  it('takes revision 0 without the club street, every other value unchanged', async () => {
    const district = (address?: Record<string, unknown>) => ({
      districtId: '61',
      data: {
        clubs: [
          { clubId: '1', ...(address && { address }), membershipCount: 9 },
          { clubId: '2', address: { city: 'Kingston' } },
        ],
        clubPerformance: [{ 'Club Number': '1', ...(address && { address }) }],
      },
    })
    writeSnapshot(prior, {
      createdAt: '2026-10-31T13:05:00.000Z',
      districts: {
        '61': district({ street: '12 Example St', city: 'Ottawa' }),
        F: district({ Street: '12 Example St' }),
      },
    })
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
      priorSnapshotDir: prior,
    })

    expect(r.revisionZero).toBe('recorded')
    const zero = (id: string) =>
      JSON.parse(read(`revisions/${MONTH_END}/district_${id}.json`)) as unknown
    expect(zero('61')).toEqual(district({ city: 'Ottawa' }))
    // An address holding only the street goes with it.
    expect(zero('F')).toEqual(district())
  })

  // #3593: the same for a point finer than 3 decimals.
  it('takes revision 0 with rounded points; an unchanged file keeps its bytes', async () => {
    const district = (lat: number, lng: number) => ({
      districtId: '61',
      data: {
        clubs: [{ clubId: '1', coordinates: { lat, lng }, membershipCount: 9 }],
      },
    })
    writeSnapshot(prior, {
      createdAt: '2026-10-31T13:05:00.000Z',
      districts: {
        '61': district(45.42197, -75.69486),
        F: district(45.422, -75.695),
      },
    })
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })

    await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
      priorSnapshotDir: prior,
    })

    const zero = (id: string) =>
      read(`revisions/${MONTH_END}/district_${id}.json`)
    expect(JSON.parse(zero('61'))).toEqual(district(45.422, -75.695))
    expect(zero('F')).toBe(
      fs.readFileSync(path.join(prior, 'district_F.json'), 'utf-8')
    )
  })

  it('does not take revision 0 from a prior copy that is already a close', async () => {
    writeSnapshot(prior, { closing: { collectionDate: '2026-11-01' } })
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-02' } })

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-02',
      priorSnapshotDir: prior,
    })

    expect(r.revisionZero).toBe('prior-is-closing')
    expect(fs.existsSync(path.join(revDir(), MONTH_END))).toBe(false)
  })

  it('upserts an existing (hydrated) index in as-of order, keeping earlier revisions', async () => {
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })
    await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
    })
    // The next daily: only the index came back from staging, not the files.
    fs.rmSync(path.join(revDir(), '2026-11-01'), { recursive: true })
    writeSnapshot(monthEndDir(), {
      closing: { collectionDate: '2026-11-02' },
      createdAt: '2026-11-02T13:05:00.000Z',
      districts: { '61': { districtId: '61', clubs: 'active' } },
    })

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-02',
    })

    expect(r.written).toEqual([
      'revisions/2026-11-02/district_61.json',
      'revisions/index.json',
    ])
    expect(readIndex().revisions.map(x => x.asOf)).toEqual([
      '2026-11-01',
      '2026-11-02',
    ])
    expect(readIndex().revisions[1]!.successfulDistricts).toEqual(['61'])
  })

  it('is write-once: an as-of the index already lists is refused and nothing changes', async () => {
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })
    await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
    })
    const before = read('revisions/2026-11-01/district_61.json')
    const indexBefore = read('revisions/index.json')
    // A rebuild of the same close with different output.
    writeSnapshot(monthEndDir(), {
      closing: { collectionDate: '2026-11-01' },
      districts: { '61': { districtId: '61', clubs: 'rebuilt' } },
    })

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-01',
    })

    expect(r.recorded).toBe(false)
    expect(r.refused).toMatch(/already recorded/)
    expect(r.written).toEqual([])
    expect(read('revisions/2026-11-01/district_61.json')).toBe(before)
    expect(read('revisions/index.json')).toBe(indexBefore)
  })

  it('refuses to overwrite a different revision file the index does not list', async () => {
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-01' } })
    const stray = path.join(revDir(), '2026-11-01', 'district_61.json')
    fs.mkdirSync(path.dirname(stray), { recursive: true })
    fs.writeFileSync(stray, '{"other":true}')

    await expect(
      recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
      })
    ).rejects.toThrow(/write-once/)
    expect(fs.readFileSync(stray, 'utf-8')).toBe('{"other":true}')
    expect(fs.existsSync(path.join(revDir(), 'index.json'))).toBe(false)
  })

  describe('fails closed', () => {
    it('on a month end that is not closing data', async () => {
      writeSnapshot(monthEndDir())
      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: MONTH_END,
          asOf: '2026-11-01',
        })
      ).rejects.toThrow(/not closing-period data/)
    })

    it('on a collection date that disagrees with the snapshot’s', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })
      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: MONTH_END,
          asOf: '2026-11-02',
        })
      ).rejects.toThrow(/collectionDate 2026-11-01/)
    })

    it('on a date that is not a month end', async () => {
      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: '2026-10-30',
          asOf: '2026-11-01',
        })
      ).rejects.toThrow(/not a month end/)
    })

    it('on a malformed existing index', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })
      fs.mkdirSync(revDir(), { recursive: true })
      fs.writeFileSync(path.join(revDir(), 'index.json'), '{"nope":1}')
      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: MONTH_END,
          asOf: '2026-11-01',
        })
      ).rejects.toThrow(/index/)
    })

    it('on a successful district whose file is missing', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })
      fs.rmSync(path.join(monthEndDir(), 'district_F.json'))
      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: MONTH_END,
          asOf: '2026-11-01',
        })
      ).rejects.toThrow(/district_F\.json/)
    })

    it('on a district id that would leave the snapshot directory', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })
      const meta = JSON.parse(read('metadata.json'))
      meta.successfulDistricts = ['../../x']
      fs.writeFileSync(
        path.join(monthEndDir(), 'metadata.json'),
        JSON.stringify(meta)
      )
      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: MONTH_END,
          asOf: '2026-11-01',
        })
      ).rejects.toThrow()
    })
  })

  describe('revision 0 is independent of the closing revision (PR #2483 review, fix 2)', () => {
    it('a prior copy missing a district file still records the closing revision', async () => {
      writeSnapshot(prior, { districts: { '61': { v: 'in-month' } } })
      fs.rmSync(path.join(prior, 'district_61.json'))
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })

      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
        priorSnapshotDir: prior,
      })

      expect(r.recorded).toBe(true)
      expect(r.revisionZero).toBe('failed')
      expect(r.revisionZeroError).toMatch(/district_61\.json/)
      expect(fs.existsSync(path.join(revDir(), MONTH_END))).toBe(false)
      expect(readIndex().revisions.map(x => x.asOf)).toEqual(['2026-11-01'])
    })

    it('unparseable prior metadata still records the closing revision', async () => {
      fs.mkdirSync(prior, { recursive: true })
      fs.writeFileSync(path.join(prior, 'metadata.json'), '\x1f\x8b garbage')
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })

      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
        priorSnapshotDir: prior,
      })

      expect(r.recorded).toBe(true)
      expect(r.revisionZero).toBe('failed')
      expect(r.revisionZeroError).toBeTruthy()
    })

    it('a clean result reports no revision 0 error', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })
      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
      })
      expect(r.revisionZeroError).toBeNull()
    })
  })

  describe('a partial close is not recorded (PR #2483 review, fix 4)', () => {
    it('refuses the closing revision when the snapshot has failed districts', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
        failed: ['F'],
        districts: { '61': { districtId: '61' } },
      })

      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
      })

      expect(r.recorded).toBe(false)
      expect(r.refused).toMatch(/partial.*F/)
      expect(r.written).toEqual([])
      expect(fs.existsSync(revDir())).toBe(false)
    })

    it('still captures revision 0, which this run is about to overwrite', async () => {
      writeSnapshot(prior, { districts: { '61': { v: 'in-month' } } })
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
        failed: ['F'],
        districts: { '61': { districtId: '61' } },
      })

      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
        priorSnapshotDir: prior,
      })

      expect(r.recorded).toBe(false)
      expect(r.revisionZero).toBe('recorded')
      expect(r.written).toEqual([
        `revisions/${MONTH_END}/district_61.json`,
        'revisions/index.json',
      ])
      expect(readIndex().revisions.map(x => [x.asOf, x.closing])).toEqual([
        [MONTH_END, false],
      ])
    })

    it('revisionZeroOnly (a manual district subset) records revision 0 and refuses the closing revision', async () => {
      writeSnapshot(prior, { districts: { '61': { v: 'in-month' } } })
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
      })

      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
        priorSnapshotDir: prior,
        revisionZeroOnly: true,
      })

      expect(r.recorded).toBe(false)
      expect(r.refused).toMatch(/district subset/)
      expect(r.revisionZero).toBe('recorded')
      expect(fs.existsSync(path.join(revDir(), '2026-11-01'))).toBe(false)
      expect(readIndex().revisions.map(x => x.asOf)).toEqual([MONTH_END])
    })
  })

  // #2475 phase 3: a revision also keeps the month end's rankings file, so
  // What Changed can compare district rankings across reconciliation days.
  describe('the rankings file (#2475 phase 3)', () => {
    const closingRankings = { metadata: { v: 'close' }, rankings: [] }
    const inMonthRankings = { metadata: { v: 'in-month' }, rankings: [] }
    const flags = () =>
      readIndex().revisions.map(x => [
        x.asOf,
        (x as Record<string, unknown>)['rankings'],
      ])

    it('copies all-districts-rankings.json with the closing revision and flags it', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
        rankings: closingRankings,
      })

      const r = await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
      })

      expect(r.written).toEqual([
        'revisions/2026-11-01/district_61.json',
        'revisions/2026-11-01/district_F.json',
        'revisions/2026-11-01/all-districts-rankings.json',
        'revisions/index.json',
      ])
      expect(read('revisions/2026-11-01/all-districts-rankings.json')).toBe(
        read('all-districts-rankings.json')
      )
      expect(flags()).toEqual([['2026-11-01', true]])
    })

    it('copies revision 0’s rankings from the prior copy', async () => {
      writeSnapshot(prior, {
        districts: { '61': { v: 'in-month' } },
        rankings: inMonthRankings,
      })
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
        rankings: closingRankings,
      })

      await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
        priorSnapshotDir: prior,
      })

      expect(
        JSON.parse(read(`revisions/${MONTH_END}/all-districts-rankings.json`))
      ).toEqual(inMonthRankings)
      expect(flags()).toEqual([
        [MONTH_END, true],
        ['2026-11-01', true],
      ])
    })

    it('without a rankings file, records the districts and leaves the flag off', async () => {
      writeSnapshot(prior, { districts: { '61': { v: 'in-month' } } })
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
        rankings: closingRankings,
      })

      await recordRevision({
        snapshotsDir: snapshots,
        date: MONTH_END,
        asOf: '2026-11-01',
        priorSnapshotDir: prior,
      })

      expect(
        fs.existsSync(
          path.join(revDir(), MONTH_END, 'all-districts-rankings.json')
        )
      ).toBe(false)
      expect(flags()).toEqual([
        [MONTH_END, undefined],
        ['2026-11-01', true],
      ])
    })

    it('is write-once for the rankings file too', async () => {
      writeSnapshot(monthEndDir(), {
        closing: { collectionDate: '2026-11-01' },
        rankings: closingRankings,
      })
      const stray = path.join(
        revDir(),
        '2026-11-01',
        'all-districts-rankings.json'
      )
      fs.mkdirSync(path.dirname(stray), { recursive: true })
      fs.writeFileSync(stray, '{"other":true}')

      await expect(
        recordRevision({
          snapshotsDir: snapshots,
          date: MONTH_END,
          asOf: '2026-11-01',
        })
      ).rejects.toThrow(/write-once/)
      expect(fs.readFileSync(stray, 'utf-8')).toBe('{"other":true}')
    })
  })
})

// #2475 phase 3 (review of PR #3070): once a non-closing daily stamped the
// index `final`, the close is over. A later closing revision would make
// `final` disagree with the month end, so it is refused, loudly (the
// pipeline warns on any refusal that is not "already recorded").
describe('recordRevision after the close is final (#2475 phase 3)', () => {
  const putFinalIndex = () => {
    fs.mkdirSync(revDir(), { recursive: true })
    fs.writeFileSync(
      path.join(revDir(), 'index.json'),
      JSON.stringify({
        schemaVersion: 1,
        monthEnd: MONTH_END,
        dataMonth: '2026-10',
        revisions: [
          {
            asOf: '2026-11-01',
            collectedAt: '2026-11-01T13:05:00.000Z',
            closing: true,
            successfulDistricts: ['61', 'F'],
          },
        ],
        final: '2026-11-01',
      })
    )
  }

  it('refuses a closing revision and writes nothing', async () => {
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-04' } })
    putFinalIndex()
    const before = fs.readFileSync(path.join(revDir(), 'index.json'), 'utf-8')

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-04',
    })

    expect(r.recorded).toBe(false)
    expect(r.written).toEqual([])
    expect(r.refused).toMatch(/final.*2026-11-01.*2026-11-04 not recorded/)
    expect(r.refused).not.toMatch(/already recorded/)
    expect(fs.existsSync(path.join(revDir(), '2026-11-04'))).toBe(false)
    expect(fs.readFileSync(path.join(revDir(), 'index.json'), 'utf-8')).toBe(
      before
    )
  })

  it('takes no revision 0 either', async () => {
    writeSnapshot(monthEndDir(), { closing: { collectionDate: '2026-11-04' } })
    writeSnapshot(prior)
    putFinalIndex()

    const r = await recordRevision({
      snapshotsDir: snapshots,
      date: MONTH_END,
      asOf: '2026-11-04',
      priorSnapshotDir: prior,
    })

    expect(r.written).toEqual([])
    expect(readIndex().revisions.map(x => x.asOf)).toEqual(['2026-11-01'])
  })
})
