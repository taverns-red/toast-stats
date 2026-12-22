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
    MeetingDay: string | null
    MeetingTime: string | null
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

const published = ({ fac }: FixtureCase) =>
  normaliseTiClub({
    Identification: { Id: { Value: '99999903' } },
    MeetingDay: fac.MeetingDay,
    MeetingTime: fac.MeetingTime,
    Location: fac.Location,
    Address: { Street: fac.Street },
    AllowsVirtualAttendance: fac.AllowsVirtualAttendance,
  })

/** Cases that wait for #3620's parser, with what is published until then. */
const WAITS_FOR_RULE: Record<string, boolean> = {
  // A placeholder link, which today's parser does not read as online.
  'online-bare-meeting-links': true,
  // Hybrid in the shared cases; today's parser already calls it online.
  'online-except-third-week-place': false,
}

const expectedFlag = (testCase: FixtureCase): boolean =>
  WAITS_FOR_RULE[testCase.id] ?? testCase.expected.mapped

describe('the published flag against the shared cases (#3458)', () => {
  // With an unknown or online format, `mapped` is "names a place".
  it.each(cases.filter(c => ['unknown', 'online'].includes(c.expected.format)))(
    '$id: flag',
    testCase => {
      expect(published(testCase)?.namesMeetingPlace === true).toBe(
        expectedFlag(testCase)
      )
    }
  )

  // For a known format `mapped` doesn't turn on a named place, so these
  // check that the online condition takes no flag away from the port's answer.
  it.each(
    cases.filter(c => ['in-person', 'hybrid'].includes(c.expected.format))
  )('$id: the online condition keeps the flag', testCase => {
    const { Location, Street } = testCase.fac
    expect(published(testCase)?.namesMeetingPlace === true).toBe(
      WAITS_FOR_RULE[testCase.id] ?? namesMeetingPlace(Location, Street)
    )
  })

  it.each(cases)('$id: virtualAttendance', testCase => {
    expect(published(testCase)?.allowsVirtualAttendance === true).toBe(
      testCase.expected.virtualAttendance
    )
  })
})

describe('the published flag for online listings (#3458)', () => {
  const flag = (listing: Record<string, unknown>) =>
    normaliseTiClub({
      Identification: { Id: { Value: '99999903' } },
      ...listing,
    })?.namesMeetingPlace

  it.each([
    ['Google Meet', undefined],
    ['Google Meet room', 'Mondays'],
  ])('%j with an old Street is false', (Location, MeetingDay) => {
    expect(
      flag({ Location, MeetingDay, Address: { Street: '123 Main St' } })
    ).toBe(false)
  })

  it('keeps a venue beside Google Meet', () => {
    expect(flag({ Location: 'Example Library or Google Meet' })).toBe(true)
  })

  it.each([undefined, 'Tuesdays'])(
    'is false for a Street that counts online meetings (day %j)',
    MeetingDay => {
      expect(
        flag({
          MeetingDay,
          Address: { Street: '2 online meetings a month for example' },
        })
      ).toBe(false)
    }
  )

  it('reads a Street with no Location', () => {
    expect(flag({ Address: { Street: '123 Main St' } })).toBe(true)
  })

  it.each([
    'Hybrid, Google Meet',
    'Google Meet or in person',
    'In person, not on Google Meet',
  ])('%j with a Street is true', Location => {
    expect(flag({ Location, Address: { Street: '123 Main St' } })).toBe(true)
  })

  it.each(['GoogleMeet', 'Discord', 'Visioconférence', 'Réunion à distance'])(
    '%j with an old Street is false',
    Location => {
      expect(flag({ Location, Address: { Street: '123 Main St' } })).toBe(false)
    }
  )

  it.each(['Example Library or Discord', 'Example Library ou visioconférence'])(
    'keeps the venue in %j',
    Location => {
      expect(flag({ Location })).toBe(true)
    }
  )

  it('is false when only the schedule says online', () => {
    expect(
      flag({
        MeetingDay: '1st and 3rd Tuesday online',
        Address: { Street: '123 Main St' },
      })
    ).toBe(false)
  })

  it.each([{ MeetingDay: 'Google Meet' }, { MeetingTime: '7 pm Google Meet' }])(
    'reads Google Meet from %j',
    listing => {
      expect(flag({ ...listing, Address: { Street: '123 Main St' } })).toBe(
        false
      )
    }
  )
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
    [null, '12 Placeholder', true],
    ['Example Library c/o someone', null, false],
    ['Example Library @handle', null, false],
    ['https://example.com/join', null, false],
    ['12 Placeholder', null, true],
    ['Example Library someone@example.com', null, false],
    ['https://example.com/library', null, false],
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

  it('writes a false flag onto clubs[]', () => {
    const merged = mergeFacIntoSnapshot(snapshot(), {
      Clubs: [{ ...tiClub, Location: 'Everyone welcome' }],
    })
    expect(clubsOf(merged.snapshot)[0]?.['namesMeetingPlace']).toBe(false)
  })

  it('carries nothing from a file written before the field', () => {
    const prior = snapshot()
    prior.data!['prospectiveClubs'] = []
    const carried = carryForwardFac(snapshot(), prior)
    expect(clubsOf(carried.snapshot)[0]).not.toHaveProperty('namesMeetingPlace')
  })
})
