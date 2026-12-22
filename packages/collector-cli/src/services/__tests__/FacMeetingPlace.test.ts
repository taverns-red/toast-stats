import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { namesMeetingPlace } from '../FacMeetingPlace.js'
import { normaliseTiClub } from '../FindAClubService.js'
import { mergeFacIntoSnapshot } from '../FindAClubMerger.js'
import { carryForwardFac } from '../FindAClubCarryForward.js'
import type { DistrictSnapshot } from '../../types/findAClub.js'

interface FixtureCase {
  id: string
  fac: {
    Location: string | null
    Street: string | null
    AllowsVirtualAttendance: boolean | null
  }
  expected: { format: string; virtualAttendance: boolean; mapped: boolean }
}

const cases = JSON.parse(
  readFileSync(
    join(__dirname, 'fixtures/club-format/club-format-cases.json'),
    'utf8'
  )
) as FixtureCase[]

describe('namesMeetingPlace against the shared cases (#3458)', () => {
  // With an unknown format, `mapped` is exactly "the listing names a place".
  it.each(cases.filter(c => c.expected.format === 'unknown'))(
    '$id: mapped',
    ({ fac, expected }) => {
      expect(namesMeetingPlace(fac.Location, fac.Street)).toBe(expected.mapped)
    }
  )

  it.each(cases)('$id: virtualAttendance', ({ fac, expected }) => {
    expect(fac.AllowsVirtualAttendance === true).toBe(
      expected.virtualAttendance
    )
  })
})

describe('namesMeetingPlace (#3458)', () => {
  it.each([
    ['Example Public Library', null, true],
    ['Room 4, contact us', null, true],
    ['Contact us', '123 Main St', false],
    ['Hosted by Example', '123 Main St', false],
    ['', '123 Main St', true],
    [null, '123 Main St', true],
    [null, null, false],
    ['Everyone welcome', null, false],
    ['https://example.com/join', null, false],
  ])('%j with street %j is %s', (location, street, named) => {
    expect(namesMeetingPlace(location, street)).toBe(named)
  })
})

const tiClub = {
  Identification: { Id: { Value: '99999903' } },
  Location: 'Example Public Library',
  AllowsVirtualAttendance: true,
}

const snapshot = (): DistrictSnapshot => ({
  data: {
    clubPerformance: [{ 'Club Number': '99999903' }],
    clubs: [{ clubId: '99999903' }],
  },
})

const clubsOf = (s: DistrictSnapshot): Array<Record<string, unknown>> =>
  (s.data?.['clubs'] ?? []) as Array<Record<string, unknown>>

describe('publishing the boolean (#3458)', () => {
  it('reads the raw Location and keeps no text', () => {
    const club = normaliseTiClub(tiClub)
    expect(club?.namesMeetingPlace).toBe(true)
    expect(JSON.stringify(club)).not.toContain('Library')
  })

  it('is absent when the listing has no Location and no Street', () => {
    const club = normaliseTiClub({ ...tiClub, Location: ' ' })
    expect(club).not.toHaveProperty('namesMeetingPlace')
  })

  it('writes it onto clubs[] and carries it onto a rebuilt file', () => {
    const merged = mergeFacIntoSnapshot(snapshot(), { Clubs: [tiClub] })
    expect(clubsOf(merged.snapshot)[0]?.['namesMeetingPlace']).toBe(true)

    const rebuilt = { data: { ...snapshot().data } }
    const carried = carryForwardFac(rebuilt, merged.snapshot)
    expect(clubsOf(carried.snapshot)[0]?.['namesMeetingPlace']).toBe(true)
  })

  it('carries nothing from a file written before the field', () => {
    const prior = snapshot()
    prior.data!['prospectiveClubs'] = []
    const carried = carryForwardFac(snapshot(), prior)
    expect(clubsOf(carried.snapshot)[0]).not.toHaveProperty('namesMeetingPlace')
  })
})
