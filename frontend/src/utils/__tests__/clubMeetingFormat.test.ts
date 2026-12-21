import { describe, expect, it } from 'vitest'
import { buildClubMeetingInfo } from '../clubMeetingInfo'
import {
  FORMAT_NOT_LISTED_NOTE,
  VIRTUAL_ATTENDANCE_NOTE,
} from '../clubFormatWording'

/**
 * #3458 — the club page shows the format the club's own words give. TI's
 * flag only picks the wording of the "unknown" note.
 */
const club = {
  clubId: '3045',
  address: { street: '211 Bronson Ave', city: 'Ottawa' },
  meetingDay: 'Tuesday',
}
const withModes = (...modes: ('in-person' | 'online' | 'hybrid')[]) => ({
  ...club,
  meetingSchedule: modes.map(mode => ({ day: 'Tuesday' as const, mode })),
})

describe('club meeting format on the club page (#3458)', () => {
  it.each([
    [['in-person'], true, 'In person'],
    [['online'], false, 'Online'],
    [['in-person', 'online'], false, 'Hybrid'],
  ] as const)('shows %j (flag %j) as %s', (modes, flag, label) => {
    const info = buildClubMeetingInfo({
      ...withModes(...modes),
      allowsVirtualAttendance: flag,
    })
    expect(info?.mode).toBe(label)
    expect(info?.formatNote).toBeUndefined()
  })

  it.each([
    [true, VIRTUAL_ATTENDANCE_NOTE],
    [false, FORMAT_NOT_LISTED_NOTE],
    [undefined, FORMAT_NOT_LISTED_NOTE],
  ])('shows no label when unknown, only a note (flag %j)', (flag, note) => {
    const info = buildClubMeetingInfo({
      ...club,
      allowsVirtualAttendance: flag,
    })
    expect(info?.mode).toBeNull()
    expect(info?.formatNote).toBe(note)
  })

  it('does not claim a meeting place when no street is listed', () => {
    const info = buildClubMeetingInfo({
      clubId: '1',
      address: { city: 'Ottawa' },
      allowsVirtualAttendance: true,
    })
    expect(info?.formatNote).toBe(FORMAT_NOT_LISTED_NOTE)
  })

  it('is still nothing for a club with no listing data', () => {
    expect(buildClubMeetingInfo({ clubId: '1' })).toBeNull()
  })
})
