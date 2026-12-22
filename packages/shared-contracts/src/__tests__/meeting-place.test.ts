import { describe, expect, it } from 'vitest'
import { clubMeetingFormat, isPlaceMaybeOnline } from '../meeting/clubFormat.js'
import { countMeetingSlots } from '../meeting/meetingSlots.js'
import {
  ClubStatisticsFileSchema,
  MeetingScheduleEntrySchema,
} from '../schemas/district-statistics-file.schema.js'
import { MeetingTimesDistrictSchema } from '../schemas/meeting-times.schema.js'

const place = {
  clubId: '1',
  allowsVirtualAttendance: true,
  namesMeetingPlace: true,
  meetingSchedule: [{ day: 'Monday' as const, startTime: '19:00' }],
}

describe('clubMeetingFormat (#3458)', () => {
  it.each([
    [[{ mode: 'online' }], 'online'],
    [[{ mode: 'in-person' }], 'in-person'],
    [[{ mode: 'in-person' }, { mode: 'online' }], 'hybrid'],
    [[{ mode: 'online' }, {}], 'unknown'],
    [[], 'unknown'],
    [[{ mode: 'hybrid' }], 'hybrid'],
    [[{ mode: 'hybrid' }, {}], 'hybrid'],
  ] as const)('%j is %s', (entries, format) => {
    expect(clubMeetingFormat(entries)).toBe(format)
  })

  it('reads the published format when there are no entries', () => {
    expect(clubMeetingFormat(undefined, 'online')).toBe('online')
  })
})

describe('isPlaceMaybeOnline (#3458)', () => {
  it('is an unknown format, the virtual flag and a named place', () => {
    expect(isPlaceMaybeOnline(place)).toBe(true)
  })

  it.each([
    { ...place, allowsVirtualAttendance: false },
    { ...place, namesMeetingPlace: false },
    { ...place, namesMeetingPlace: undefined },
    { ...place, meetingSchedule: [{ mode: 'in-person' as const }] },
    { ...place, meetingSchedule: undefined, meetingFormat: 'online' as const },
  ])('is false for %j', club => {
    expect(isPlaceMaybeOnline(club)).toBe(false)
  })
})

describe('countMeetingSlots: a meeting place, may also meet online (#3458)', () => {
  it('counts them apart and leaves the old counts as they were', () => {
    const { namesMeetingPlace: _, ...old } = place
    const before = countMeetingSlots([old], 'in-person')
    const after = countMeetingSlots([place], 'in-person')
    const { place: apart, ...rest } = after

    expect(rest).toEqual(before)
    expect('place' in before).toBe(false)
    expect(apart).toMatchObject({ clubs: 1, modeNotStated: 1 })
    expect(apart?.counts[0]?.[19]).toBe(1)
  })

  it('leaves out a club already counted in person', () => {
    const partial = {
      ...place,
      meetingSchedule: [
        { day: 'Monday' as const, mode: 'in-person' as const },
        { day: 'Friday' as const },
      ],
    }
    expect(countMeetingSlots([partial], 'all').place).toBeUndefined()
  })

  it('counts only the unstated entries of a club that is also online', () => {
    const partial = {
      ...place,
      meetingSchedule: [
        { day: 'Monday' as const, mode: 'online' as const, startTime: '19:00' },
        { day: 'Friday' as const },
      ],
    }
    const { place: apart } = countMeetingSlots([partial], 'all')
    expect(apart).toMatchObject({ clubs: 1, modeNotStated: 0 })
    expect(apart?.counts[0]?.[19]).toBe(0)
    expect(apart?.noTime[4]).toBe(1)
  })

  it('keeps a club out of the cells in its months off', () => {
    const seasonal = {
      ...place,
      meetingSchedule: [
        { day: 'Monday' as const, startTime: '19:00', months: [1] },
      ],
    }
    const { place: apart } = countMeetingSlots([seasonal], 'all', 7)
    expect(apart).toMatchObject({ clubs: 1, modeNotStated: 0 })
    expect(apart?.counts[0]?.[19]).toBe(0)
  })
})

describe('published shapes, old and new (#3458)', () => {
  const club = ClubStatisticsFileSchema.pick({
    namesMeetingPlace: true,
    meetingFormat: true,
  })

  it('reads a club with and without the new fields', () => {
    expect(club.parse({})).toEqual({})
    const added = { namesMeetingPlace: false, meetingFormat: 'online' }
    expect(club.parse(added)).toEqual(added)
  })

  it('reads the new entry fields', () => {
    const entry = {
      day: 'Tuesday',
      weeksFromEnd: [-2, -1],
      label: 'Online in summer',
    }
    expect(MeetingScheduleEntrySchema.parse(entry)).toEqual(entry)
  })

  it('rejects free text as a label', () => {
    const entry = { day: 'Tuesday', label: 'Ask at the desk' }
    expect(MeetingScheduleEntrySchema.safeParse(entry).success).toBe(false)
  })

  it('reads a meeting-times district with and without the separate count', () => {
    const { place: apart, ...old } = countMeetingSlots([place], 'all')
    const grid = {
      counts: old.counts,
      noTime: old.noTime,
      modeNotStated: old.modeNotStated,
    }
    const district = {
      region: null,
      clubs: 1,
      scheduled: 1,
      inPerson: 0,
      onlineCapable: 0,
      modes: { all: grid, 'in-person': grid, online: grid },
    }
    expect(MeetingTimesDistrictSchema.parse(district)).toEqual(district)
    const added = { ...district, placeMaybeOnline: apart }
    expect(MeetingTimesDistrictSchema.parse(added)).toEqual(added)
  })
})
