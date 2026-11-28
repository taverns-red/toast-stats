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

  it('is empty when either folder is missing', async () => {
    files('snap', ['61'])

    expect(await discoverFacMergeDistricts(fac(), snap())).toEqual([])
  })
})
