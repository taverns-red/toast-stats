/**
 * `--rankings-dir` input for build-snapshot-index.ts (#3322): a directory of
 * `<date>/all-districts-rankings.json` or flat `<date>.json` files read into
 * date → ranked ids.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  rankedByDateFromDir,
  mergeSnapshotIndex,
  mergeSnapshotIndexAndRankings,
  snapshotIndexFromListing,
  snapshotIndexFromListingAndRankings,
} from '../snapshotIndex'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ranked-by-date-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function writeRankings(date: string, ids: string[]): void {
  mkdirSync(join(dir, date), { recursive: true })
  writeFileSync(
    join(dir, date, 'all-districts-rankings.json'),
    JSON.stringify({ rankings: ids.map(districtId => ({ districtId })) })
  )
}

describe('rankedByDateFromDir', () => {
  it('reads each date’s ranked district ids', () => {
    writeRankings('2026-06-30', ['2', '20', '29'])
    writeRankings('2026-07-26', ['2', '201'])

    expect(rankedByDateFromDir(dir)).toEqual({
      '2026-06-30': ['2', '20', '29'],
      '2026-07-26': ['2', '201'],
    })
  })

  it('skips a folder that is not a date or has no rankings file', () => {
    writeRankings('2026-06-30', ['2'])
    mkdirSync(join(dir, '2026-07-01'))
    mkdirSync(join(dir, 'tmp'))

    expect(rankedByDateFromDir(dir)).toEqual({ '2026-06-30': ['2'] })
  })

  it('reads the flat <date>.json files pull-rank-history.ts writes (#3331)', () => {
    writeFileSync(
      join(dir, '2026-06-30.json'),
      JSON.stringify({ rankings: [{ districtId: '2' }, { districtId: 'F' }] })
    )
    writeFileSync(join(dir, 'notes.json'), '{}')

    expect(rankedByDateFromDir(dir)).toEqual({ '2026-06-30': ['2', 'F'] })
  })

  it('skips a ranking whose districtId is missing or not a string (#3322)', () => {
    mkdirSync(join(dir, '2026-06-30'))
    writeFileSync(
      join(dir, '2026-06-30', 'all-districts-rankings.json'),
      JSON.stringify({
        rankings: [{ districtId: '2' }, {}, { districtId: 20 }, null],
      })
    )

    expect(rankedByDateFromDir(dir)).toEqual({ '2026-06-30': ['2'] })
    expect(() =>
      snapshotIndexFromListing(
        'gs://b/snapshots/2026-06-30/district_2.json',
        AT,
        {
          '2026-06-30': rankedByDateFromDir(dir)['2026-06-30']!,
        }
      )
    ).not.toThrow()
  })

  it('fails on a flat rankings file it cannot parse (#3331)', () => {
    writeFileSync(join(dir, '2026-06-30.json'), '{')

    expect(() => rankedByDateFromDir(dir)).toThrow()
  })

  it('fails on a rankings file it cannot parse', () => {
    mkdirSync(join(dir, '2026-06-30'))
    writeFileSync(join(dir, '2026-06-30', 'all-districts-rankings.json'), '{')

    expect(() => rankedByDateFromDir(dir)).toThrow()
  })
})

const AT = '2026-11-28T00:00:00.000Z'
const LISTING = ['2', '20', '201', 'F']
  .flatMap(id => [
    `gs://b/snapshots/2026-06-30/district_${id}.json`,
    `gs://b/snapshots/2026-07-26/district_${id}.json`,
  ])
  .join('\n')

describe('snapshotIndexFromListingAndRankings (#3331)', () => {
  const unscoped = snapshotIndexFromListing(LISTING, AT).json

  it('an empty rankings dir builds exactly the unscoped index', () => {
    const built = snapshotIndexFromListingAndRankings(LISTING, AT, dir)

    expect(built.json).toBe(unscoped)
    expect(built.mode).toBe('unscoped (no rankings)')
  })

  it('a missing rankings dir builds exactly the unscoped index', () => {
    const built = snapshotIndexFromListingAndRankings(
      LISTING,
      AT,
      join(dir, 'never-created')
    )

    expect(built.json).toBe(unscoped)
    expect(built.mode).toBe('unscoped (no rankings)')
  })

  it('no --rankings-dir at all is unscoped', () => {
    const built = snapshotIndexFromListingAndRankings(LISTING, AT, undefined)

    expect(built.json).toBe(unscoped)
    expect(built.mode).toBe('unscoped (no rankings)')
  })

  it('scopes only the dates that have rankings, and says how many', () => {
    writeRankings('2026-06-30', ['2', '20', 'F'])

    const built = snapshotIndexFromListingAndRankings(LISTING, AT, dir)

    const districts = JSON.parse(built.json).districts
    expect(districts['201']).toEqual(['2026-07-26'])
    expect(districts['2']).toEqual(['2026-06-30', '2026-07-26'])
    expect(built.mode).toBe('scoped (1 dates with rankings)')
  })

  it('a rankings file that names no district does not count as scoped', () => {
    writeRankings('2026-06-30', [])

    const built = snapshotIndexFromListingAndRankings(LISTING, AT, dir)

    expect(built.json).toBe(unscoped)
    expect(built.mode).toBe('unscoped (no rankings)')
  })
})

describe('mergeSnapshotIndexAndRankings: the daily merge drops orphans (#3322)', () => {
  const stale = JSON.stringify({
    generatedAt: '',
    districts: {
      '2': ['2026-06-30'],
      '20': ['2026-06-30'],
      '201': ['2026-06-30', '2026-07-26'],
      '231': ['2026-06-30'],
      F: ['2026-06-30'],
    },
  })

  it('removes a date a district is not ranked on, keeping its other dates', () => {
    writeRankings('2026-06-30', ['2', '20', 'F'])
    writeRankings('2026-07-26', ['2', '20', '201', 'F'])

    const built = mergeSnapshotIndexAndRankings(
      stale,
      '2026-07-27',
      '2,201',
      AT,
      dir
    )

    const districts = JSON.parse(built.json).districts
    expect(districts['201']).toEqual(['2026-07-26', '2026-07-27'])
    expect(districts['231']).toBeUndefined()
    expect(districts['2']).toEqual(['2026-06-30', '2026-07-27'])
    expect(districts['20']).toEqual(['2026-06-30'])
    expect(districts['F']).toEqual(['2026-06-30'])
    expect(built.mode).toBe('scoped (2 dates with rankings)')
  })

  it('without rankings it is the plain merge', () => {
    const plain = mergeSnapshotIndex(stale, '2026-07-27', '2,201', AT)

    const built = mergeSnapshotIndexAndRankings(
      stale,
      '2026-07-27',
      '2,201',
      AT,
      dir
    )

    expect(built.json).toBe(plain.json)
    expect(built.mode).toBe('unscoped (no rankings)')
  })
})
