/**
 * How a club meets (#3458), the one rule shared with Red District.
 */
import type { MeetingScheduleEntry } from '../types/district-statistics-file.js'

export type ClubMeetingFormat = 'in-person' | 'online' | 'hybrid' | 'unknown'

type Modes = ReadonlyArray<Pick<MeetingScheduleEntry, 'mode'>>
type Schedule = Modes | null | undefined

/**
 * All online is online. Online plus in person, or any hybrid entry, is
 * hybrid. All in person is in person. Anything else is unknown. With no
 * entries, `published` (the club's `meetingFormat`, set when the listing
 * names no weekday) is the answer. Tested by meeting-place.test.ts.
 */
export function clubMeetingFormat(
  schedule: Schedule,
  published?: Exclude<ClubMeetingFormat, 'unknown'>
): ClubMeetingFormat {
  const modes = (Array.isArray(schedule) ? (schedule as Modes) : []).map(
    entry => entry.mode
  )
  if (modes.length === 0) return published ?? 'unknown'
  if (
    modes.includes('hybrid') ||
    (modes.includes('online') && modes.includes('in-person'))
  ) {
    return 'hybrid'
  }
  const [first] = modes
  return first !== undefined && modes.every(mode => mode === first)
    ? first
    : 'unknown'
}

/**
 * "Has a meeting place, may also meet online": the format is unknown, the
 * listing allows virtual attendance and it names a meeting place. A file
 * without `namesMeetingPlace` never is (meeting-place.test.ts).
 */
export function isPlaceMaybeOnline(club: {
  meetingSchedule?: Schedule
  meetingFormat?: Exclude<ClubMeetingFormat, 'unknown'>
  allowsVirtualAttendance?: boolean
  namesMeetingPlace?: boolean
}): boolean {
  return (
    club.allowsVirtualAttendance === true &&
    club.namesMeetingPlace === true &&
    clubMeetingFormat(club.meetingSchedule, club.meetingFormat) === 'unknown'
  )
}
