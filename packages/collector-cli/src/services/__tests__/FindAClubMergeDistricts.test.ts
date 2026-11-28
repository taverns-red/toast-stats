/**
 * Which districts `merge-find-a-club` rewrites when given no --districts.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discoverFacMergeDistricts } from '../FindAClubMergeDistricts.js'

let dir: string
const fac = () => join(dir, 'fac')
const snap = () => join(dir, 'snap')

function files(sub: string, ids: string[]): void {
  mkdirSync(join(dir, sub), { recursive: true })
  for (const id of ids) {
    writeFileSync(join(dir, sub, `district_${id}.json`), '{}')
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'fac-merge-districts-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('discoverFacMergeDistricts', () => {
  it('takes the districts with both a FAC file and a snapshot file', async () => {
    files('fac', ['61', '2', 'F'])
    files('snap', ['2', '61', '86'])

    expect(await discoverFacMergeDistricts(fac(), snap())).toEqual(['2', '61'])
  })

  it('leaves out a district the date’s rankings do not name, by exact id (#3331)', async () => {
    const ranked = ['2', '20', '21', '22', '23', '24', '25', '26', '27', '28']
    files('fac', [...ranked, '29', '201', 'F'])
    files('snap', [...ranked, '29', '201', 'F'])
    writeFileSync(
      join(snap(), 'all-districts-rankings.json'),
      JSON.stringify({
        rankings: ['02', ...ranked.slice(1), '29', 'F'].map(districtId => ({
          districtId,
        })),
      })
    )

    expect(await discoverFacMergeDistricts(fac(), snap())).toEqual(
      [...ranked, '29', 'F'].sort()
    )
  })

  it('takes every pair when the rankings name no district', async () => {
    files('fac', ['61', '201'])
    files('snap', ['61', '201'])
    writeFileSync(
      join(snap(), 'all-districts-rankings.json'),
      JSON.stringify({ rankings: [] })
    )

    expect(await discoverFacMergeDistricts(fac(), snap())).toEqual([
      '201',
      '61',
    ])
  })

  it('fails on a rankings file it cannot parse', async () => {
    files('fac', ['61'])
    files('snap', ['61'])
    writeFileSync(join(snap(), 'all-districts-rankings.json'), '{')

    await expect(discoverFacMergeDistricts(fac(), snap())).rejects.toThrow()
  })

  it('is empty when either folder is missing', async () => {
    files('snap', ['61'])

    expect(await discoverFacMergeDistricts(fac(), snap())).toEqual([])
  })
})
