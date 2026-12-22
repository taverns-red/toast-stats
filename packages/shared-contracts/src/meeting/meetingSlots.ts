/**
 * The meeting-time counting rule (#1796, #1814) — one definition for the
 * district heatmap and the pipeline's `snapshots/{date}/meeting-times.json`,
 * so a region's grid is exactly the sum of its districts' pages.
 *
 *  - A cell is (weekday, start hour). Its value is the number of DISTINCT
 *    clubs with a meeting that starts in that hour, so a club meeting in
 *    person on the 1st and online on the 2nd Wednesday at 19:30 counts once.
 *  - Mode: `in-person` is an in-person or hybrid meeting, `online` is an
 *    online or hybrid meeting; `all` is any meeting, mode stated or not.
 *  - Nothing is dropped. A club with no parsed schedule is `clubs −
 *    scheduled`; a meeting with a weekday but no well-formed `HH:MM` start
 *    is "time not stated" on that day; in a mode view, a club whose schedule
 *    never states a mode is `modeNotStated`.
 *  - Start hours are the club's local time as listed; never converted.
 *  - Given a month (1-12), a meeting with `months` that leave it out is not
 *    counted, so a seasonal club leaves the grid in its months off and is
 *    `outOfSeason` (#3377, #3389). Absent, empty or unusable `months` mean
 *    all year (ADR 0019), as does no month.
 *
 * Reads only the parsed fields: never free text, a link or a place.
 *
 * @module meeting/meetingSlots
 */
import type { MeetingScheduleEntry } from '../types/district-statistics-file.js'
import type { MeetingTimesMode } from '../schemas/meeting-times.schema.js'
import { MEETING_WEEKDAYS } from '../schemas/district-statistics-file.schema.js'
import { isPlaceMaybeOnline } from './clubFormat.js'

/** The fields the rule reads from a club. */
export interface MeetingSlotClub {
  readonly clubId: string
  readonly meetingSchedule?: readonly MeetingScheduleEntry[] | null
  readonly allowsVirtualAttendance?: boolean
  readonly namesMeetingPlace?: boolean
}

/**
 * Clubs with a meeting place that may also meet online and no in-person
 * entry, counted apart from the mode views (meeting-place.test.ts).
 */
export interface MeetingPlaceCounts {
  clubs: number
  /** Those a mode view also counts in `modeNotStated`. */
  modeNotStated: number
  /** Cells of their meetings that state no mode. */
  counts: number[][]
  noTime: number[]
}

export interface MeetingSlotCounts {
  /** [weekday 0 = Monday][hour 0–23] → distinct clubs. */
  counts: number[][]
  /** Per weekday: clubs with a meeting that day whose time is not stated. */
  noTime: number[]
  clubs: number
  /** Clubs with at least one parsed meeting. */
  scheduled: number
  /** Mode views only: scheduled clubs whose schedule states no mode. */
  modeNotStated: number
  /** Clubs with an in-person or hybrid meeting. */
  inPerson: number
  /** Clubs with an online or hybrid meeting. */
  onlineCapable: number
  /** Scheduled clubs with no meeting in the given month, out of the grid. */
  outOfSeason: number
  /** Absent when no club is one. */
  place?: MeetingPlaceCounts
}

/** The usable months of a meeting, ascending, or null for all year. */
export function meetingEntryMonths(
  e: Pick<MeetingScheduleEntry, 'months'>
): number[] | null {
  if (!Array.isArray(e.months)) return null
  const months = [...new Set(e.months)]
    .filter(m => Number.isInteger(m) && m >= 1 && m <= 12)
    .sort((a, b) => a - b)
  return months.length === 0 || months.length === 12 ? null : months
}

/** Does a meeting run in `month` (1-12)? No month given: always. */
export function meetingEntryMeetsIn(
  e: Pick<MeetingScheduleEntry, 'months'>,
  month?: number | null
): boolean {
  if (month === undefined || month === null) return true
  const months = meetingEntryMonths(e)
  return months === null || months.includes(month)
}

/** Does a meeting belong to a mode view? */
export function meetingEntryMatchesMode(
  e: Pick<MeetingScheduleEntry, 'mode'>,
  mode: MeetingTimesMode
): boolean {
  if (mode === 'all') return true
  if (mode === 'online') return e.mode === 'online' || e.mode === 'hybrid'
  return e.mode === 'in-person' || e.mode === 'hybrid'
}

/** Start hour of a meeting (0–23), or null when the time is not stated. */
export function meetingEntryHour(
  e: Pick<MeetingScheduleEntry, 'startTime'>
): number | null {
  const m = /^(\d{2}):\d{2}$/.exec(e.startTime ?? '')
  return m ? Number(m[1]) : null
}

export function countMeetingSlots(
  clubs: readonly MeetingSlotClub[],
  mode: MeetingTimesMode,
  month?: number | null
): MeetingSlotCounts {
  const days: readonly string[] = MEETING_WEEKDAYS
  const cells = days.map(() =>
    Array.from({ length: 24 }, () => new Set<string>())
  )
  const noTime = days.map(() => new Set<string>())
  const placeCells = days.map(() =>
    Array.from({ length: 24 }, () => new Set<string>())
  )
  const placeNoTime = days.map(() => new Set<string>())
  let placeClubs = 0
  let placeModeNotStated = 0
  let scheduled = 0
  let modeNotStated = 0
  let inPerson = 0
  let onlineCapable = 0
  let outOfSeason = 0

  for (const club of clubs) {
    const entries = Array.isArray(club.meetingSchedule)
      ? club.meetingSchedule
      : []
    if (entries.length === 0) continue
    scheduled++
    if (entries.some(e => meetingEntryMatchesMode(e, 'online'))) onlineCapable++
    const meetsInPerson = entries.some(e =>
      meetingEntryMatchesMode(e, 'in-person')
    )
    if (meetsInPerson) inPerson++
    const place =
      !meetsInPerson &&
      isPlaceMaybeOnline({ ...club, meetingSchedule: entries })
    if (place) placeClubs++
    const meeting = entries.filter(e => meetingEntryMeetsIn(e, month))
    if (meeting.length === 0) {
      outOfSeason++
      continue
    }
    if (mode !== 'all' && entries.every(e => e.mode === undefined))
      modeNotStated++
    if (place) {
      if (entries.every(e => e.mode === undefined)) placeModeNotStated++
      for (const e of meeting) {
        if (e.mode !== undefined) continue
        const d = days.indexOf(e.day)
        if (d < 0) continue
        const h = meetingEntryHour(e)
        if (h === null) placeNoTime[d]!.add(club.clubId)
        else placeCells[d]![h]!.add(club.clubId)
      }
    }
    for (const e of meeting) {
      if (!meetingEntryMatchesMode(e, mode)) continue
      const d = days.indexOf(e.day)
      if (d < 0) continue
      const h = meetingEntryHour(e)
      if (h === null) noTime[d]!.add(club.clubId)
      else cells[d]![h]!.add(club.clubId)
    }
  }

  return {
    counts: cells.map(row => row.map(s => s.size)),
    noTime: noTime.map(s => s.size),
    clubs: clubs.length,
    scheduled,
    modeNotStated,
    inPerson,
    onlineCapable,
    outOfSeason,
    ...(placeClubs > 0 && {
      place: {
        clubs: placeClubs,
        modeNotStated: placeModeNotStated,
        counts: placeCells.map(row => row.map(s => s.size)),
        noTime: placeNoTime.map(s => s.size),
      },
    }),
  }
}
