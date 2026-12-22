import { describe, expect, it } from 'vitest'
import {
  buildMeetingHeatmap,
  clubsForSelection,
  clubsInSlot,
  matchesMeetingFilter,
  type MeetingClub,
} from '../meetingHeatmap'
import {
  aggregateMeetingTimes,
  parseMeetingTimes,
  scopeMeetingTimes,
  type MeetingTimesView,
} from '../meetingTimesRollup'
import { buildClubMeetingInfo } from '../clubMeetingInfo'
import recorded from '../../__tests__/fixtures/meeting-times-2026-10-19.recorded.json'

/* #3458 — "Has a meeting place, may also meet online": an unknown format,
   the virtual-attendance flag and the published `namesMeetingPlace`. */

const slot = { day: 'Monday' as const, hour: 19 }

const place: MeetingClub = {
  clubId: '1',
  clubName: 'Place',
  allowsVirtualAttendance: true,
  namesMeetingPlace: true,
  meetingSchedule: [{ day: 'Monday', startTime: '19:00' }],
}

const without = (club: MeetingClub): MeetingClub => {
  const { namesMeetingPlace: _, ...rest } = club
  return rest
}

describe('the district heatmap', () => {
  it('includes the club in the In person view', () => {
    const map = buildMeetingHeatmap([place], 'in-person')
    expect(map.counts[0]![19]).toBe(1)
    expect(map.inPerson).toBe(1)
    expect(map.placeClubs).toBe(1)
    expect(map.modeNotStated).toEqual([])
    expect(clubsInSlot([place], slot, 'in-person')).toEqual([place])
    expect(clubsForSelection([place], 'nomode', 'in-person')).toEqual([])
  })

  it('leaves it out of the Online view without calling it not stated', () => {
    const map = buildMeetingHeatmap([place], 'online')
    expect(map.counts[0]![19]).toBe(0)
    expect(map.modeNotStated).toEqual([])
    expect(map.placeLeftOut).toBe(1)
  })

  it('matches the map filter for in person only', () => {
    expect(matchesMeetingFilter(place, 'mon-19-inperson')).toBe(true)
    expect(matchesMeetingFilter(place, 'mon-19-online')).toBe(false)
  })

  it('behaves as before for a file without the field', () => {
    const map = buildMeetingHeatmap([without(place)], 'in-person')
    expect(map.counts[0]![19]).toBe(0)
    expect(map.inPerson).toBe(0)
    expect(map.placeClubs).toBe(0)
    expect(map.modeNotStated).toEqual([without(place)])
    expect(matchesMeetingFilter(without(place), 'mon-19-inperson')).toBe(false)
  })

  it('does not count a club twice when one entry is already in person', () => {
    const partial: MeetingClub = {
      ...place,
      meetingSchedule: [
        { day: 'Monday', startTime: '19:00', mode: 'in-person' },
        { day: 'Friday', startTime: '19:00' },
      ],
    }
    const map = buildMeetingHeatmap([partial], 'in-person')
    expect(map.inPerson).toBe(1)
    expect(map.placeClubs).toBe(0)
    expect(map.counts[4]![19]).toBe(0)
  })
})

describe('a place club with one online and one unstated meeting', () => {
  const mixed: MeetingClub = {
    ...place,
    meetingSchedule: [
      { day: 'Monday', startTime: '19:00', mode: 'online' },
      { day: 'Friday', startTime: '19:00' },
    ],
  }

  it('puts only the unstated meeting in the In person grid', () => {
    const map = buildMeetingHeatmap([mixed], 'in-person')
    expect(map.counts[0]![19]).toBe(0)
    expect(map.counts[4]![19]).toBe(1)
  })

  it('is not left out of the Online view', () => {
    const map = buildMeetingHeatmap([mixed], 'online')
    expect(map.counts[0]![19]).toBe(1)
    expect(map.placeLeftOut).toBe(0)
  })
})

describe('the region and world heatmaps', () => {
  const view = parseMeetingTimes(recorded) as MeetingTimesView
  const raw = structuredClone(recorded) as unknown as {
    districts: Record<
      string,
      {
        modes: Record<string, { modeNotStated: number }>
        placeMaybeOnline?: unknown
      }
    >
  }
  const first = Object.values(raw.districts)[0]!
  // As published, the mode views still count these two as not stating a mode.
  first.modes['in-person']!.modeNotStated += 2
  first.modes['online']!.modeNotStated += 2
  const world = (value: unknown) =>
    scopeMeetingTimes(parseMeetingTimes(value)!, { kind: 'world' }).districts
  const districts = world(structuredClone(raw))
  const counts = view.districts[0]!.modes.all.counts.map(row =>
    row.map(() => 0)
  )
  counts[0]![19] = 2
  first.placeMaybeOnline = {
    clubs: 3,
    modeNotStated: 2,
    counts,
    noTime: [0, 0, 0, 0, 0, 0, 0],
  }
  const added = world(raw)

  it('adds the separate count and cells to In person', () => {
    const before = aggregateMeetingTimes(districts, 'in-person')
    const after = aggregateMeetingTimes(added, 'in-person')
    expect(after.inPerson).toBe(before.inPerson + 3)
    expect(after.counts[0]![19]).toBe(before.counts[0]![19]! + 2)
    expect(after.modeNotStated).toBe(before.modeNotStated - 2)
    expect(after.placeClubs).toBe(3)
  })

  it('leaves the All and Online cells alone', () => {
    for (const mode of ['all', 'online'] as const) {
      expect(aggregateMeetingTimes(added, mode).counts).toEqual(
        aggregateMeetingTimes(districts, mode).counts
      )
    }
  })

  it.each([-1, '3', undefined])(
    'ignores a block whose clubs value is %j',
    clubs => {
      const bad = structuredClone(raw)
      Object.assign(Object.values(bad.districts)[0]!.placeMaybeOnline!, {
        clubs,
      })
      const after = aggregateMeetingTimes(world(bad), 'in-person')
      expect(after.placeClubs).toBe(0)
      expect(after.counts).toEqual(
        aggregateMeetingTimes(districts, 'in-person').counts
      )
    }
  )

  it('reads a recorded file, which has no such count, as before', () => {
    expect(aggregateMeetingTimes(districts, 'in-person').placeClubs).toBe(0)
  })
})

describe('the club page', () => {
  const club = {
    clubId: '1',
    allowsVirtualAttendance: true,
    namesMeetingPlace: true,
  }

  it('says the club lists a meeting place', () => {
    expect(buildClubMeetingInfo(club)?.mode).toBe(
      'This club lists a meeting place, and its listing says you can also ' +
        'attend online. Ask the club how.'
    )
  })

  it.each([
    { namesMeetingPlace: false },
    { namesMeetingPlace: undefined },
    { meetingFormat: 'online' as const },
  ])('keeps the old line for %j', extra => {
    expect(buildClubMeetingInfo({ ...club, ...extra })?.mode).toBe(
      'Online or hybrid'
    )
  })
})

describe('the club page for a street that is only a meeting link', () => {
  it('still says the club meets online', () => {
    const info = buildClubMeetingInfo({
      clubId: '1',
      allowsVirtualAttendance: true,
      namesMeetingPlace: true,
      address: { street: 'https://us02web.zoom.us/j/0000000000' },
    })
    expect(info?.mode).toBe('Meets online')
  })
})
