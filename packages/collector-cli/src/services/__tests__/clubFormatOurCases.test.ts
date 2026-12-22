/**
 * #3458 — cases from the review of the parser on live listings that the
 * shared fixture does not cover. Shapes only; no club's own text is copied.
 */
import { describe, expect, it } from 'vitest'
import { clubMeetingFormat } from '@taverns-red/shared-contracts'
import { carryForwardFac } from '../FindAClubCarryForward.js'
import { mergeFacIntoSnapshot } from '../FindAClubMerger.js'
import { normaliseTiClub } from '../FindAClubService.js'
import {
  parseMeetingFormat,
  parseMeetingSchedule,
  type MeetingScheduleSource,
} from '../FacMeetingSchedule.js'

const parse = (source: MeetingScheduleSource) =>
  parseMeetingSchedule({ meetingDay: 'Tuesday', ...source }) ?? []

const formatOf = (source: MeetingScheduleSource) =>
  clubMeetingFormat(parse(source))

describe('only a meeting platform’s link says online', () => {
  it.each([
    'https://maps.app.goo.gl/AbC123',
    'https://goo.gl/maps/AbC123',
    'https://www.google.com/maps/place/City+Hall',
    'https://forms.gle/AbC123',
    'https://linktr.ee/ourclub',
    'bit.ly/abc123',
  ])('%s gives no signal', location => {
    expect(formatOf({ location })).toBe('unknown')
    expect(
      formatOf({
        location: `Community Centre<br>${location}`,
        allowsVirtualAttendance: false,
      })
    ).toBe('in-person')
    expect(
      formatOf({
        location: `Community Centre<br>${location}`,
        allowsVirtualAttendance: true,
      })
    ).toBe('unknown')
  })
})

describe('a venue and a meeting URL on one line', () => {
  it.each([
    'Community Centre, https://us02web.zoom.us/j/1',
    '123 Main St https://teams.microsoft.com/l/meetup-join/x',
  ])('%j is hybrid', location => {
    expect(formatOf({ location, allowsVirtualAttendance: true })).toBe('hybrid')
  })
})

describe('an exception is not a season or a week', () => {
  it.each([
    'Online, no meetings in summer',
    'Online except the 3rd Tuesday',
    'Online, except in summer',
    'En ligne, sauf en été',
    'Online, closed in summer',
    'Online, off in summer',
    'Online, not in summer',
    'Online, not the 3rd Tuesday',
    'Online but not the 3rd Tuesday',
    'Online unless it is the 3rd Tuesday',
    'En ligne, pas de réunions en été',
    'En ligne, relâche en été',
    'En ligne, fermé en été',
    'En ligne, à l’exception du 3e mardi',
  ])('%j gives no label or week', location => {
    for (const where of [location, `City Hall<br>${location}`]) {
      for (const entry of parse({ location: where })) {
        expect(entry).not.toHaveProperty('label')
        expect(entry).not.toHaveProperty('weeksOfMonth')
      }
    }
    expect(formatOf({ location })).toBe('online')
  })
})

describe('an exception that names a place or "in person"', () => {
  it('"no meetings" beside an address is hybrid', () => {
    expect(
      formatOf({ location: 'Online, no meetings in summer<br>123 Main St' })
    ).toBe('hybrid')
  })

  it('puts "except in person on the 3rd Tuesday" on week 3', () => {
    const entries = parse({
      location: 'Zoom, except in person on the 3rd Tuesday',
    })
    expect(entries.map(e => [e.mode, e.weeksOfMonth])).toHaveLength(2)
    expect(entries.map(e => [e.mode, e.weeksOfMonth])).toEqual(
      expect.arrayContaining([
        ['online', undefined],
        ['in-person', [3]],
      ])
    )
  })
})

// The shared cases have this in Street only.
describe('"Online, <address>" in Location', () => {
  it.each(['Online, 123 Main St', 'En ligne, 123 rue Principale'])(
    '%j is hybrid',
    location => {
      for (const allowsVirtualAttendance of [true, false]) {
        expect(formatOf({ location, allowsVirtualAttendance })).toBe('hybrid')
      }
    }
  )
})

describe('remote attendance', () => {
  it.each([
    'Aucune participation à distance',
    'Pas d’assistance à distance',
    'Participation à distance non disponible',
  ])('"%s" at a venue is in person', words => {
    expect(
      formatOf({
        location: `Hôtel de ville<br>${words}`,
        allowsVirtualAttendance: true,
      })
    ).toBe('in-person')
  })

  it('"online only" wins over "remote attendance available"', () => {
    expect(
      formatOf({
        meetingDay: 'Tuesday, remote attendance available',
        location: 'Online only',
      })
    ).toBe('online')
  })

  it('at a venue line in the Location is hybrid', () => {
    expect(
      formatOf({ location: 'City Hall, remote attendance available' })
    ).toBe('hybrid')
  })
})

describe('a split entry keeps what the day text says', () => {
  const location = 'Community Centre<br>Online meetings in summer'

  it('keeps "every other"', () => {
    const entries = parse({ meetingDay: 'Every other Tuesday', location })
    expect(entries.map(e => e.cadence)).toEqual(['biweekly', 'biweekly'])
  })

  it('keeps "last Tuesday"', () => {
    const entries = parse({ meetingDay: 'Last Tuesday', location })
    expect(entries).toHaveLength(2)
    for (const entry of entries) {
      expect(entry).toMatchObject({ cadence: 'monthly', lastWeek: true })
    }
  })

  it('keeps the months', () => {
    const entries = parse({
      meetingDay: 'Tuesday, September to June',
      location,
    })
    expect(entries).toHaveLength(2)
    for (const entry of entries) {
      expect(entry.months).toEqual([1, 2, 3, 4, 5, 6, 9, 10, 11, 12])
    }
  })
})

describe('a mode word in a street name is part of the address', () => {
  it.each([
    '12 Rue Virtuelle Exemple',
    '100 Example Teams Parkway',
    '5 rue de la Virtuelle Exemple',
  ])('%s', location => {
    expect(formatOf({ location, allowsVirtualAttendance: false })).toBe(
      'in-person'
    )
    expect(formatOf({ location, allowsVirtualAttendance: true })).toBe(
      'unknown'
    )
  })
})

describe('a listing with no weekday still says how the club meets', () => {
  it.each([
    ['Twice a month', 'Online only', 'online'],
    ['1st and 3rd', 'City Hall<br>Zoom', 'hybrid'],
    [null, null, undefined],
  ])('%j / %j → %j', (meetingDay, location, format) => {
    const source = { meetingDay, location }
    expect(parseMeetingSchedule(source)).toBeUndefined()
    expect(parseMeetingFormat(source)).toBe(format)
  })

  it('publishes it on the club, only when there is no schedule', () => {
    const club = {
      Identification: { Id: { Value: '99999902' }, Name: 'Club' },
    }
    const without = normaliseTiClub({ ...club, Location: 'Online' })
    expect(without?.meetingFormat).toBe('online')
    const withDay = normaliseTiClub({
      ...club,
      Location: 'Online',
      MeetingDay: 'Tuesday',
    })
    expect(withDay).not.toHaveProperty('meetingFormat')
  })

  it('is what the club format reads when there is no schedule', () => {
    expect(clubMeetingFormat(undefined, 'online')).toBe('online')
    expect(clubMeetingFormat([{ mode: 'in-person' }], 'online')).toBe(
      'in-person'
    )
    expect(clubMeetingFormat(undefined, undefined)).toBe('unknown')
  })
})

describe('a season for the whole club stays on both split entries', () => {
  const summerOff = [1, 2, 3, 4, 5, 6, 9, 10, 11, 12]
  const two = '1st Tuesday in person<br>3rd Tuesday online'
  it.each([
    `${two}<br>No meetings in July and August`,
    `${two}<br>September to June`,
    `${two}<br>Pas de réunions en juillet et août`,
    `${two}<br>De septembre à juin`,
    '1st Tuesday in person<br>Online 3rd Tuesday, except July and August',
    '1er mardi en personne<br>3e mardi en ligne, sauf juillet et août',
  ])('%j', location => {
    const entries = parse({ location })
    expect(entries.map(e => [e.mode, e.months]).sort()).toEqual([
      ['in-person', summerOff],
      ['online', summerOff],
    ])
  })

  it('keeps a venue’s own break off the online entry', () => {
    const entries = parse({
      location:
        '1st Tuesday at City Hall, except July and August<br>Online 3rd Tuesday',
    })
    expect(entries.map(e => [e.mode, e.months]).sort()).toEqual([
      ['in-person', summerOff],
      ['online', undefined],
    ])
  })
})

describe('declined remote attendance is not an online word', () => {
  it.each([
    'City Hall<br>Remote attendance is not available',
    'City Hall, remote attendance unavailable',
    'In person only. Remote attendance not available',
  ])('%j is in person', location => {
    for (const allowsVirtualAttendance of [true, false]) {
      expect(formatOf({ location, allowsVirtualAttendance })).toBe('in-person')
    }
  })
})

describe('a venue and an online word on one line', () => {
  it.each([
    'City Hall and Zoom',
    'City Hall, Zoom',
    'City Hall (also on Zoom)',
    '123 Main St and Zoom',
    'Online - 12 Main Street',
    'Centre communautaire et en ligne',
  ])('%j is hybrid', location => {
    expect(formatOf({ location, allowsVirtualAttendance: true })).toBe('hybrid')
  })

  it.each([
    'Online via Zoom',
    'Zoom, contact us',
    'Zoom (waiting room)',
    'Online, virtual meeting room',
  ])('%j stays online', location => {
    expect(formatOf({ location })).toBe('online')
  })
})

describe('other ways of saying "not online"', () => {
  it.each([
    'no longer online',
    'we do not meet online',
    'Zoom not available',
    'without Zoom',
    'sans Zoom',
    'aucune réunion en ligne',
    'pas de rencontre virtuelle',
    'pas sur Zoom',
    'pas par Zoom',
  ])('%j at a venue is in person', words => {
    expect(
      formatOf({
        location: `City Hall<br>${words}`,
        allowsVirtualAttendance: true,
      })
    ).toBe('in-person')
  })
})

describe('a mode word in a building name is part of the place', () => {
  it.each([
    'Teams Tower, 5th floor',
    'Virtual Way Community Centre',
    '12 bis rue Virtuelle',
    'In person: Teams Building, 2nd floor',
  ])('%j is in person', location => {
    expect(formatOf({ location, allowsVirtualAttendance: false })).toBe(
      'in-person'
    )
  })
})

describe('more words for the two ways of meeting', () => {
  it.each([
    ['En présence et en ligne', 'hybrid'],
    ['En présentiel et à distance', 'hybrid'],
    ['Visioconférence', 'online'],
    ['Google Meet', 'online'],
    ['Réunions sur Google Meet', 'online'],
  ])('%j is %s', (location, format) => {
    expect(formatOf({ location })).toBe(format)
  })

  it('never reads "meet" alone as online', () => {
    expect(
      formatOf({
        location: 'City Hall<br>Come and meet us',
        allowsVirtualAttendance: false,
      })
    ).toBe('in-person')
  })
})

describe('a Location with nothing in it is blank', () => {
  it.each(['-', 'N/A', '<br>', '<br /> - <br>'])(
    'reads Street when Location is %j',
    location => {
      expect(formatOf({ location, street: 'Online, 123 Main St' })).toBe(
        'hybrid'
      )
    }
  )
})

describe('the online-only flag needs every entry to say online', () => {
  const merged = (listing: Record<string, unknown>) => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '99',
        data: {
          clubPerformance: [{ 'Club Number': '99999903' }],
          clubs: [{ clubId: '99999903' }],
        },
      },
      {
        Clubs: [
          {
            Identification: { Id: { Value: '99999903' } },
            Address: {
              City: 'Sampleton',
              Coordinates: { Latitude: 45.4, Longitude: -75.7 },
            },
            AllowsVirtualAttendance: true,
            ...listing,
          },
        ],
      }
    )
    return (result.snapshot.data?.['clubs'] as Record<string, unknown>[])[0]!
  }

  it('is set when every entry is online', () => {
    expect(merged({ MeetingDay: 'Tuesday', Location: 'Online' })).toMatchObject(
      {
        meetsOnline: true,
      }
    )
  })

  it('is not set when one entry has no mode', () => {
    const club = merged({
      MeetingDay: '1st Tuesday online, 3rd Tuesday',
      Location: 'City Hall',
    })
    expect(club).not.toHaveProperty('meetsOnline')
    expect(club).toHaveProperty('coordinates')
  })

  it('does not come from a city of "Online"', () => {
    const club = merged({
      MeetingDay: 'Tuesday',
      Location: 'City Hall',
      Address: { City: 'Online' },
    })
    expect(club).not.toHaveProperty('meetsOnline')
  })

  it('reads online beside an entry with no mode as unknown', () => {
    expect(clubMeetingFormat([{ mode: 'online' }, {}])).toBe('unknown')
  })
})

describe('an audience after an online word is not a venue', () => {
  it.each([
    'Online, open to the whole community',
    'Online - open to university students',
    'En ligne, ouvert aux étudiants de l’université',
  ])('%j is online', location => {
    expect(formatOf({ location, allowsVirtualAttendance: true })).toBe('online')
  })
})

describe('"Hybrid" before a building word still says hybrid', () => {
  it.each([
    'Hybrid Community Centre',
    'Hybrid<br>Community Centre',
    'Hybrid\nCommunity Centre',
    'Zoom\nCommunity Hall',
  ])('%j', location => {
    expect(formatOf({ location, allowsVirtualAttendance: true })).toBe('hybrid')
  })
})

describe('Street words count for a bare venue with the flag on', () => {
  it.each([
    ['In person at 123 Main St', 'in-person'],
    ['Hybrid, 123 Main St', 'hybrid'],
    ['123 Main St', 'unknown'],
  ])('%j → %s', (street, format) => {
    expect(
      formatOf({
        location: 'City Hall',
        street,
        allowsVirtualAttendance: true,
      })
    ).toBe(format)
  })
})

describe('"a distance of" and "a distance from" are not online', () => {
  it.each(['of two blocks', 'from the station'])('a distance %s', rest => {
    expect(
      formatOf({
        location: `City Hall<br>a distance ${rest}`,
        allowsVirtualAttendance: false,
      })
    ).toBe('in-person')
  })
})

describe('a line that names a weekday applies to that day only', () => {
  it.each([
    '1st Monday in person<br>Wednesday online',
    '1st Monday in person / Wednesday online',
  ])('%j', location => {
    const entries = parse({ meetingDay: 'Monday and Wednesday', location })
    expect(entries.map(e => [e.day, e.mode, e.weeksOfMonth])).toEqual([
      ['Monday', 'in-person', [1]],
      ['Wednesday', 'online', undefined],
    ])
  })
})

describe('meetingFormat is carried forward over a rebuild', () => {
  it('keeps it on the rebuilt club', () => {
    const club = { clubId: '99999904' }
    const prior = {
      districtId: '99',
      data: {
        clubs: [{ ...club, meetingFormat: 'online' }],
        clubPerformance: [],
        prospectiveClubs: [],
      },
    }
    const rebuilt = {
      districtId: '99',
      data: { clubs: [{ ...club }], clubPerformance: [] },
    }
    const out = carryForwardFac(rebuilt as never, prior as never).snapshot
    expect((out.data as { clubs: unknown[] }).clubs[0]).toMatchObject({
      meetingFormat: 'online',
    })
  })
})
