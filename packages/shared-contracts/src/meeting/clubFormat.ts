/**
 * How a club meets (#3458), the one rule shared with Red District. Every
 * surface that shows or filters on a format asks here: enforced by
 * club-format.test.ts.
 */
import type { MeetingScheduleEntry } from '../types/district-statistics-file.js'

export type ClubMeetingFormat = 'in-person' | 'online' | 'hybrid' | 'unknown'

type Schedule =
  ReadonlyArray<Pick<MeetingScheduleEntry, 'mode'>> | null | undefined

/**
 * All online is online. Online plus in person, or any hybrid entry, is
 * hybrid. All in person is in person. Anything else is unknown.
 */
export function clubMeetingFormat(schedule: Schedule): ClubMeetingFormat {
  const modes = (Array.isArray(schedule) ? schedule : []).map(
    (entry: Pick<MeetingScheduleEntry, 'mode'>) => entry.mode
  )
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
 * The "Can attend online" filter: online and hybrid clubs, plus clubs of
 * unknown format whose listing allows virtual attendance.
 */
export function canAttendOnline(club: {
  meetingSchedule?: Schedule
  allowsVirtualAttendance?: boolean | undefined
}): boolean {
  const format = clubMeetingFormat(club.meetingSchedule)
  if (format === 'unknown') return club.allowsVirtualAttendance === true
  return format !== 'in-person'
}
