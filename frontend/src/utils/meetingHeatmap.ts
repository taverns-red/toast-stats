/**
 * Meeting-time heatmap (#1796, epic #1781) — pure layer, no React.
 *
 * Reads the parsed `meetingSchedule[]` that #1789 publishes on every club
 * (FAC MeetingDay / MeetingTime / Location). Rules:
 *
 *  - A cell is (weekday, start hour). Its value is the number of DISTINCT
 *    clubs with a meeting that starts in that hour, so a club meeting in
 *    person on the 1st and online on the 2nd Wednesday at 19:30 counts once.
 *  - Mode: "in-person" is an in-person or hybrid meeting, or an unstated one
 *    of a club isPlaceClub accepts; "online" is an online or hybrid
 *    meeting; "all" is any meeting, mode stated or not
 *    (meetingPlace.test.ts).
 *  - Nothing is dropped. A club with no parsed schedule is `unknown`; a
 *    meeting with a weekday but no time is "time not stated" on that day;
 *    in a mode view, a club whose schedule never states a mode is
 *    `modeNotStated`, not a silent zero.
 *
 * The map's `?meets=` filter uses the same predicate (`matchesMeetingFilter`),
 * so "Show on the map" lands on exactly the clubs the cell lists.
 *
 * Given the viewed date's month (R3: from the page), a seasonal club counts
 * only in the months it meets; in its months off it is `outOfSeason`, listed
 * rather than dropped (#3377).
 *
 * Privacy: only the parsed fields are read. Never the free-text day, time or
 * location, never a link, email or phone.
 */
import {
  isPlaceMaybeOnline,
  type MeetingScheduleEntry,
  type MeetingWeekday,
} from '@taverns-red/shared-contracts'
import { HOLIDAY_NOTE, describeSeason, entryMeetsIn } from './meetingSeason'

export const WEEKDAYS: readonly MeetingWeekday[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const

export type MeetingMode = 'all' | 'in-person' | 'online'
export const MEETING_MODES: readonly MeetingMode[] = [
  'all',
  'in-person',
  'online',
]

export const MEETING_MODE_LABELS: Record<MeetingMode, string> = {
  all: 'All meetings',
  'in-person': 'In person',
  online: 'Online',
}

/** The fields the heatmap reads from a ClubTrend. */
export interface MeetingClub {
  clubId: string
  clubName: string
  divisionId?: string
  divisionName?: string
  areaId?: string
  areaName?: string
  meetingSchedule?: MeetingScheduleEntry[] | null
  meetingFormat?: 'in-person' | 'online' | 'hybrid'
  allowsVirtualAttendance?: boolean
  namesMeetingPlace?: boolean
}

export const PLACE_LABEL = 'Has a meeting place, may also meet online'

/** A cell: weekday and start hour (0–23), or `null` = time not stated. */
export interface MeetingSlot {
  day: MeetingWeekday
  hour: number | null
}

/** A selection: a cell, or the unknown-schedule, no-mode or off-season list. */
export type MeetingSelection = MeetingSlot | 'unknown' | 'nomode' | 'offseason'

/** The viewed month, 1-12; absent or null counts every club all year. */
type Month = number | null | undefined

export interface MeetingHeatmap {
  /** [weekday 0 = Monday][hour 0–23] → distinct clubs. */
  counts: number[][]
  /** Per weekday: clubs with a meeting that day whose time is not stated. */
  noTime: number[]
  /** The busiest cell (0 when no club has a parsed time). */
  max: number
  totalClubs: number
  /** Clubs with at least one parsed meeting. */
  scheduled: number
  /** Clubs with no parsed schedule. */
  unknown: MeetingClub[]
  /** Mode views only: scheduled clubs whose schedule states no mode at all. */
  modeNotStated: MeetingClub[]
  /** Scheduled clubs with no meeting in the viewed month, out of the grid. */
  outOfSeason: MeetingClub[]
  /** Clubs with an online or hybrid meeting. */
  onlineCapable: number
  /** Clubs with an in-person or hybrid meeting, plus `placeClubs`. */
  inPerson: number
  /** Scheduled clubs labelled {@link PLACE_LABEL} (#3458). */
  placeClubs: number
  /** Those of them the Online view leaves out in this month. */
  placeLeftOut: number
  /** Weekdays where no club (in this mode) starts 17:00–21:59. */
  eveningGaps: MeetingWeekday[]
}

export const EVENING_START_HOUR = 17
export const EVENING_END_HOUR = 22

export function parseMeetingMode(raw: string | null): MeetingMode {
  return raw === 'in-person' || raw === 'online' ? raw : 'all'
}

function entryMatchesMode(e: MeetingScheduleEntry, mode: MeetingMode) {
  if (mode === 'all') return true
  if (mode === 'online') return e.mode === 'online' || e.mode === 'hybrid'
  return e.mode === 'in-person' || e.mode === 'hybrid'
}

/** Start hour of an entry, or null when the time is not stated. */
export function entryHour(e: MeetingScheduleEntry): number | null {
  const m = /^(\d{2}):\d{2}$/.exec(e.startTime ?? '')
  return m ? Number(m[1]) : null
}

const schedule = (c: MeetingClub): MeetingScheduleEntry[] =>
  Array.isArray(c.meetingSchedule) ? c.meetingSchedule : []

/**
 * A meeting place and maybe online, with no meeting already stated as in
 * person: the same clubs `countMeetingSlots` counts apart, so a district's
 * grid matches its region's (meetingPlace.test.ts).
 */
export const isPlaceClub = (c: MeetingClub): boolean =>
  isPlaceMaybeOnline(c) &&
  !schedule(c).some(e => entryMatchesMode(e, 'in-person'))

/** The In person view also takes a place club's unstated meetings. */
const clubEntryMatches = (
  c: MeetingClub,
  e: MeetingScheduleEntry,
  mode: MeetingMode
): boolean =>
  entryMatchesMode(e, mode) ||
  (mode === 'in-person' && e.mode === undefined && isPlaceClub(c))

const statesNoMode = (c: MeetingClub): boolean =>
  schedule(c).every(e => e.mode === undefined)

/** The club's meetings that run in the viewed month. */
const inSeason = (c: MeetingClub, month: Month): MeetingScheduleEntry[] =>
  schedule(c).filter(e => entryMeetsIn(e, month))

const isOutOfSeason = (c: MeetingClub, month: Month) =>
  schedule(c).length > 0 && inSeason(c, month).length === 0

const entryInSlot = (
  c: MeetingClub,
  e: MeetingScheduleEntry,
  slot: MeetingSlot,
  mode: MeetingMode
) =>
  e.day === slot.day &&
  entryHour(e) === slot.hour &&
  clubEntryMatches(c, e, mode)

/** Weekdays where no club starts 17:00–21:59 in a [day][hour] grid. */
export function eveningGapsOf(
  counts: readonly (readonly number[])[]
): MeetingWeekday[] {
  return WEEKDAYS.filter((_, d) =>
    counts[d]!.slice(EVENING_START_HOUR, EVENING_END_HOUR).every(n => n === 0)
  )
}

export function buildMeetingHeatmap(
  clubs: readonly MeetingClub[],
  mode: MeetingMode,
  month?: Month
): MeetingHeatmap {
  const cells = WEEKDAYS.map(() =>
    Array.from({ length: 24 }, () => new Set<string>())
  )
  const noTime = WEEKDAYS.map(() => new Set<string>())
  const unknown: MeetingClub[] = []
  const modeNotStated: MeetingClub[] = []
  const outOfSeason: MeetingClub[] = []
  let scheduled = 0
  let onlineCapable = 0
  let inPerson = 0
  let placeClubs = 0
  let placeLeftOut = 0

  for (const club of clubs) {
    const entries = schedule(club)
    if (entries.length === 0) {
      unknown.push(club)
      continue
    }
    scheduled++
    if (entries.some(e => entryMatchesMode(e, 'online'))) onlineCapable++
    const place = isPlaceClub(club)
    if (place) placeClubs++
    if (place || entries.some(e => entryMatchesMode(e, 'in-person'))) inPerson++
    const meeting = inSeason(club, month)
    if (meeting.length === 0) {
      outOfSeason.push(club)
      continue
    }
    if (place && statesNoMode(club)) placeLeftOut++
    else if (mode !== 'all' && statesNoMode(club)) modeNotStated.push(club)
    for (const e of meeting) {
      if (!clubEntryMatches(club, e, mode)) continue
      const d = WEEKDAYS.indexOf(e.day)
      if (d < 0) continue
      const h = entryHour(e)
      if (h === null) noTime[d]!.add(club.clubId)
      else cells[d]![h]!.add(club.clubId)
    }
  }

  const counts = cells.map(row => row.map(s => s.size))
  const max = Math.max(0, ...counts.flat())
  const eveningGaps = eveningGapsOf(counts)
  return {
    counts,
    noTime: noTime.map(s => s.size),
    max,
    totalClubs: clubs.length,
    scheduled,
    unknown,
    modeNotStated,
    outOfSeason,
    onlineCapable,
    inPerson,
    placeClubs,
    placeLeftOut,
    eveningGaps,
  }
}

/** Shade step of a cell: 0 = empty, 1–4 = quartile of the busiest cell. */
export function intensityLevel(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0
  return Math.min(4, Math.max(1, Math.ceil((count / max) * 4)))
}

const byName = (a: MeetingClub, b: MeetingClub) =>
  a.clubName.localeCompare(b.clubName, undefined, { sensitivity: 'base' })

/** The clubs a cell counts, by name. */
export function clubsInSlot<C extends MeetingClub>(
  clubs: readonly C[],
  slot: MeetingSlot,
  mode: MeetingMode,
  month?: Month
): C[] {
  return clubs
    .filter(c => inSeason(c, month).some(e => entryInSlot(c, e, slot, mode)))
    .sort(byName)
}

/** The clubs a selection lists. */
export function clubsForSelection<C extends MeetingClub>(
  clubs: readonly C[],
  selection: MeetingSelection,
  mode: MeetingMode,
  month?: Month
): C[] {
  if (selection === 'unknown')
    return clubs.filter(c => schedule(c).length === 0).sort(byName)
  if (selection === 'offseason')
    return clubs.filter(c => isOutOfSeason(c, month)).sort(byName)
  if (selection === 'nomode')
    return mode === 'all'
      ? []
      : clubs
          .filter(
            c =>
              inSeason(c, month).length > 0 &&
              statesNoMode(c) &&
              !isPlaceClub(c)
          )
          .sort(byName)
  return clubsInSlot(clubs, selection, mode, month)
}

/** The entries of a club that put it in a slot (for the list's detail). */
export function entriesInSlot(
  club: MeetingClub,
  slot: MeetingSlot,
  mode: MeetingMode,
  month?: Month
): MeetingScheduleEntry[] {
  return inSeason(club, month).filter(e => entryInSlot(club, e, slot, mode))
}

const pad = (h: number) => String(h).padStart(2, '0')

/** `?slot=` value: `tue-19`, `tue-notime`. */
export function slotKey(slot: MeetingSlot): string {
  const day = DAY_KEYS[WEEKDAYS.indexOf(slot.day)]!
  return `${day}-${slot.hour === null ? 'notime' : pad(slot.hour)}`
}

function parseDayHour(day: string, hour: string): MeetingSlot | null {
  const d = (DAY_KEYS as readonly string[]).indexOf(day)
  if (d < 0) return null
  if (hour === 'notime') return { day: WEEKDAYS[d]!, hour: null }
  if (!/^\d{2}$/.test(hour) || Number(hour) > 23) return null
  return { day: WEEKDAYS[d]!, hour: Number(hour) }
}

/** `?slot=` is URL-seedable: whitelisted here, garbage → null. */
export function parseMeetingSlot(raw: string | null): MeetingSelection | null {
  if (raw === 'unknown' || raw === 'nomode' || raw === 'offseason') return raw
  const m = /^([a-z]{3})-([a-z0-9]+)$/.exec(raw ?? '')
  return m ? parseDayHour(m[1]!, m[2]!) : null
}

const MODE_SUFFIX: Record<Exclude<MeetingMode, 'all'>, string> = {
  'in-person': 'inperson',
  online: 'online',
}

/** The map's `?meets=` value for a cell in a mode: `tue-19-online`. */
export function meetingFilterToken(
  slot: MeetingSlot,
  mode: MeetingMode
): string {
  return mode === 'all'
    ? slotKey(slot)
    : `${slotKey(slot)}-${MODE_SUFFIX[mode]}`
}

interface MeetingFilter {
  day: MeetingWeekday
  /** undefined = any time that day. */
  hour?: number | null
  mode: MeetingMode
}

function parseMeetingFilter(token: string): MeetingFilter | null {
  const m = /^([a-z]{3})(?:-([a-z0-9]+))?(?:-(online|inperson))?$/.exec(token)
  if (!m) return null
  const mode: MeetingMode =
    m[3] === 'online' ? 'online' : m[3] === 'inperson' ? 'in-person' : 'all'
  if (m[2] === undefined) {
    const d = (DAY_KEYS as readonly string[]).indexOf(m[1]!)
    return d < 0 ? null : { day: WEEKDAYS[d]!, mode }
  }
  const slot = parseDayHour(m[1]!, m[2])
  return slot ? { ...slot, mode } : null
}

/** Does a club match a map `?meets=` token? Garbage matches nothing. */
export function matchesMeetingFilter(
  club: MeetingClub,
  token: string,
  month?: Month
): boolean {
  const f = parseMeetingFilter(token)
  if (!f) return false
  return inSeason(club, month).some(
    e =>
      e.day === f.day &&
      (f.hour === undefined || entryHour(e) === f.hour) &&
      clubEntryMatches(club, e, f.mode)
  )
}

/** Human label for a `?meets=` token ("Tuesday 19:00–19:59 · Online"). */
export function describeMeetingFilter(token: string): string | null {
  const f = parseMeetingFilter(token)
  if (!f) return null
  const time =
    f.hour === undefined
      ? ''
      : f.hour === null
        ? ', time not stated'
        : ` ${hourRangeLabel(f.hour)}`
  const mode = f.mode === 'all' ? '' : ` · ${MEETING_MODE_LABELS[f.mode]}`
  return `${f.day}${time}${mode}`
}

/** "19:00–19:59". */
export function hourRangeLabel(hour: number): string {
  return `${pad(hour)}:00–${pad(hour)}:59`
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th']

const MODE_TEXT: Record<NonNullable<MeetingScheduleEntry['mode']>, string> = {
  'in-person': 'In person',
  online: 'Online',
  hybrid: 'Hybrid',
}

/** "Wednesday 19:30 · 1st & 3rd of the month · In person · September to
 *  May · Not on holidays". */
export function describeMeetingEntry(e: MeetingScheduleEntry): string {
  const time = e.startTime
    ? ` ${e.startTime}${e.endTime ? `–${e.endTime}` : ''}`
    : ', time not stated'
  const parts = [`${e.day}${time}`]
  if (e.cadence === 'weekly') parts.push('Weekly')
  else if (e.cadence === 'biweekly') parts.push('Every other week')
  else if (e.cadence === 'monthly') {
    // The last week is its own flag (#2627), read after the numbered weeks.
    const weeks = [
      ...(e.weeksOfMonth ?? []).map(w => ORDINALS[w - 1] ?? `${w}th`),
      ...(e.lastWeek ? ['last'] : []),
    ]
    parts.push(weeks.length ? `${weeks.join(' & ')} of the month` : 'Monthly')
  }
  if (e.mode) parts.push(MODE_TEXT[e.mode])
  const season = describeSeason(e)
  if (season) parts.push(season)
  if (e.exceptHolidays === true) parts.push(HOLIDAY_NOTE)
  return parts.join(' · ')
}
