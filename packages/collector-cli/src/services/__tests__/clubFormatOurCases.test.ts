/**
 * #3458 — cases from the review of the parser on live listings, ours until
 * Red District adds them to the shared fixture. Shapes only; no club's own
 * text is copied.
 */
import { describe, expect, it } from 'vitest'
import { clubMeetingFormat } from '@taverns-red/shared-contracts'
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

// Red District's answers, 2026-12-21.
describe('"Online, <address>" in Street', () => {
  const street = 'Online, 123 Main St'

  it('is hybrid when there is no Location', () => {
    expect(formatOf({ street, allowsVirtualAttendance: true })).toBe('hybrid')
  })

  it('stays online beside an online Location', () => {
    expect(
      formatOf({
        location: 'Online',
        street: '123 Main St',
        allowsVirtualAttendance: true,
      })
    ).toBe('online')
  })
})

describe('a venue and a meeting URL on one line', () => {
  it.each([
    'Community Centre, https://us02web.zoom.us/j/1',
    '123 Main St https://teams.microsoft.com/l/meetup-join/x',
    'City Hall [link]',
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
  ])('%j is online, with no label or week', location => {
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
  it.each([
    'Online except the 3rd Tuesday at City Hall',
    'Online except the 3rd Tuesday, in person',
    'Online, no meetings in summer<br>123 Main St',
    'Zoom, except in person on the 3rd Tuesday',
  ])('%j is hybrid', location => {
    expect(formatOf({ location })).toBe('hybrid')
  })
})

describe('remote attendance', () => {
  it('"no remote attendance" at a venue is in person', () => {
    expect(
      formatOf({
        meetingDay: 'Tuesday, no remote attendance',
        location: 'City Hall',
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
  it.each(['12 Rue Virtuelle', '100 Teams Parkway', '5 rue de la Virtuelle'])(
    '%s',
    location => {
      expect(formatOf({ location, allowsVirtualAttendance: false })).toBe(
        'in-person'
      )
      expect(formatOf({ location, allowsVirtualAttendance: true })).toBe(
        'unknown'
      )
    }
  )
})

describe('a listing with no weekday still says how the club meets', () => {
  it.each([
    [null, 'Hybrid', 'hybrid'],
    [null, 'Online', 'online'],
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
      Identification: { Id: { Value: '00001399' }, Name: 'Club' },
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
