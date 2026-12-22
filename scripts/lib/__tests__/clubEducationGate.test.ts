/**
 * #3619 — the completeness gate: the published files are create-only, so the
 * built set must match what prod already says about the year.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { checkClubEducationDir } from '../clubEducationGate.js'
import {
  DISTRICTS,
  PY,
  writeBuilt,
  writeReference,
} from './fixtures/clubEducation.js'

let tmp: string
let dir: string
let ref: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'club-education-gate-'))
  dir = path.join(tmp, 'built')
  ref = path.join(tmp, 'reference')
  writeBuilt(dir, DISTRICTS, 1000)
  writeReference(ref, DISTRICTS, 1000)
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const gate = () => checkClubEducationDir(dir, PY, ref)

describe('checkClubEducationDir (#3619)', () => {
  it('passes the districts the rollup lists with matching totals', () => {
    expect(gate()).toEqual({ districts: 128, awards: 128_000 })
  })

  it('stops one no-data district, naming it', () => {
    writeBuilt(dir, ['07'], 1000, { status: 'no-data', clubs: {} })
    expect(gate).toThrow(/no awards.*: 07$/m)
  })

  it('stops a short list, even one that is all ok', () => {
    fs.rmSync(dir, { recursive: true })
    writeBuilt(dir, ['01', '02', '03'], 1000)
    expect(gate).toThrow(/missing districts: 04,/)
  })

  it('stops an extra district', () => {
    writeBuilt(dir, ['999'], 1000)
    expect(gate).toThrow(/not in the rollup: 999/)
  })

  it.each([994, 1006])('stops a total of %d against 1000, naming it', count => {
    writeBuilt(dir, ['F'], count)
    expect(gate).toThrow(/totals differ.*F \(built \d+, reports 1000\)/)
  })

  it.each([995, 1005])('allows %d against 1000', count => {
    writeBuilt(dir, ['F'], count)
    expect(gate().districts).toBe(128)
  })

  it('allows a difference of 2 in a small district, not 3', () => {
    writeReference(ref, DISTRICTS, 100)
    writeBuilt(dir, DISTRICTS, 98)
    expect(gate().districts).toBe(128)
    writeBuilt(dir, ['U'], 97)
    expect(gate).toThrow(/totals differ.*U /)
  })

  it('counts the reports file by the same rule as the built file', () => {
    const file = path.join(ref, 'reports/district_01_reports.json')
    const reports = JSON.parse(fs.readFileSync(file, 'utf-8'))
    reports.sections.educationAchievements.records.push(
      { club: '1234', award: '', achievementCount: 500 },
      { club: '', award: 'PM1Level 1', achievementCount: 500 }
    )
    fs.writeFileSync(file, JSON.stringify(reports))
    expect(gate().districts).toBe(128)
  })

  it.each([
    ['is missing', () => fs.rmSync(path.join(ref, 'rollup.json'))],
    [
      'is unreadable',
      () => fs.writeFileSync(path.join(ref, 'rollup.json'), '<html>'),
    ],
    [
      'lists fewer than 128',
      () => writeReference(ref, DISTRICTS.slice(1), 1000),
    ],
  ])('fails closed when the rollup %s', (_label, breakIt) => {
    fs.rmSync(ref, { recursive: true })
    writeReference(ref, DISTRICTS, 1000)
    breakIt()
    expect(gate).toThrow(/rollup/)
  })

  it('stops a district with no published reports file, naming it', () => {
    fs.rmSync(path.join(ref, 'reports/district_61_reports.json'))
    expect(gate).toThrow(/no readable reports file.*61/)
  })
})
