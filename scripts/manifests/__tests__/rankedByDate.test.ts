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
