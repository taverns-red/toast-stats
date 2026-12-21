/**
 * How a club meets (#3458), the one rule shared with Red District.
 */
import type { MeetingScheduleEntry } from '../types/district-statistics-file.js'

export type ClubMeetingFormat = 'in-person' | 'online' | 'hybrid' | 'unknown'

type Schedule =
  ReadonlyArray<Pick<MeetingScheduleEntry, 'mode'>> | null | undefined

/**
 * All online is online. Online plus in person, or any hybrid entry, is
 * hybrid. All in person is in person. Anything else is unknown. With no
 * entries, `published` (the club's `meetingFormat`, set when the listing
 * names no weekday) is the answer. Tested by clubFormatOurCases.test.ts.
 */
export function clubMeetingFormat(
  schedule: Schedule,
  published?: Exclude<ClubMeetingFormat, 'unknown'>
): ClubMeetingFormat {
  const modes = (Array.isArray(schedule) ? schedule : []).map(
    (entry: Pick<MeetingScheduleEntry, 'mode'>) => entry.mode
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
