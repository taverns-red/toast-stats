/**
 * One club's figures at the date being viewed against the end of the same
 * month a year earlier (#3619). A missing figure is null, never 0.
 */
import { reportedCount } from '@taverns-red/analytics-core'
import {
  normalizeClubId,
  type ClubDistrictHistoryClub,
  type ScrapedRecord,
} from '@taverns-red/shared-contracts'
import { getProgramYearForDate } from './programYear'

export interface ClubFigures {
  members: number | null
  newMembers: number | null
  octoberRenewals: number | null
  aprilRenewals: number | null
  goals: number | null
  /** TI's `Club Status` ('Active', 'Low', 'Ineligible', 'Suspended'). */
  status: string | null
}

/** The measures a district snapshot holds. */
export type SnapshotMeasureId =
  'members' | 'newMembers' | 'octoberRenewals' | 'goals' | 'aprilRenewals'

export type MeasureId = SnapshotMeasureId | 'education'

export interface MeasureComparison {
  id: MeasureId
  then: number | null
  now: number | null
  /** Null when either year has no figure. */
  verdict: string | null
}

export type NoComparisonReason =
  'no-snapshot' | 'no-record' | 'chartered-since' | 'suspended'

export interface ClubComparison {
  basisDate: string | null
  /** The month compared, e.g. "December". */
  monthName: string
  /** The viewed month has days left. */
  monthOpen: boolean
  measures: MeasureComparison[]
  noComparison: NoComparisonReason | null
}

const MEMBERS_COLUMNS = ['Active Members', 'Membership', 'Members']
const BASE_COLUMNS = ['Mem. Base', 'Membership Base', 'Base']

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** The last of `dates` in the viewed date's month one year earlier. */
export function resolveBasisDate<T extends string>(
  viewedDate: string,
  dates: readonly T[]
): T | null {
  const month = `${Number(viewedDate.slice(0, 4)) - 1}-${viewedDate.slice(5, 7)}`
  let found: T | null = null
  for (const d of dates) {
    if (d.startsWith(month) && (found === null || d > found)) found = d
  }
  return found
}

/** The district whose files hold the club's figures for a date. */
export function districtOnDate(
  history: ClubDistrictHistoryClub | null,
  date: string
): string | null {
  if (!history) return null
  const month = date.slice(0, 7)
  const span = [...history.spans]
    .reverse()
    .find(
      s => s.from.slice(0, 7) <= month && month <= (s.to ?? date).slice(0, 7)
    )
  return (
    span?.districtId ??
    history.byProgramYear[getProgramYearForDate(date).label] ??
    null
  )
}

export function isMonthOpen(date: string): boolean {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number]
  return d < new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** Before April 30, April renewals mostly show who paid early. */
export function aprilIsFinal(date: string): boolean {
  const monthDay = date.slice(5, 10)
  return monthDay >= '04-30' && monthDay <= '06-30'
}

function verdictFor(
  id: MeasureId,
  now: number,
  then: number,
  monthName: string
): string {
  const last = `last ${monthName}`
  if (now === then) return `Level with ${last}`
  if (now > then) return `${now - then} ahead of ${last}`
  const isRenewals = id === 'octoberRenewals' || id === 'aprilRenewals'
  return isRenewals
    ? `${then - now} fewer than ${last}`
    : `${then - now} to match ${last}`
}

export function compareWithLastYear(input: {
  viewedDate: string
  basisDate: string | null
  current: ClubFigures
  previous: ClubFigures | null
  charterDate?: string | undefined
  /** Awards, counted apart from the snapshots. */
  education?: { now: number | null; then: number | null }
}): ClubComparison {
  const { viewedDate, basisDate, current, previous, charterDate } = input
  const monthName = MONTH_NAMES[Number(viewedDate.slice(5, 7)) - 1]!
  // A club is new when it chartered after last year's month, snapshot or not.
  const lastMonthEnd = `${Number(viewedDate.slice(0, 4)) - 1}${viewedDate.slice(4, 7)}-31`
  const noComparison: NoComparisonReason | null =
    charterDate && charterDate.slice(0, 10) > lastMonthEnd
      ? 'chartered-since'
      : basisDate === null
        ? 'no-snapshot'
        : previous === null
          ? 'no-record'
          : previous.status === 'Suspended'
            ? 'suspended'
            : null

  const ids: SnapshotMeasureId[] = [
    'members',
    'newMembers',
    'octoberRenewals',
    'aprilRenewals',
    'goals',
  ]

  const measure = (
    id: MeasureId,
    now: number | null,
    lastYear: number | null
  ): MeasureComparison => {
    const then = noComparison === null ? lastYear : null
    const verdict =
      now === null || then === null
        ? null
        : verdictFor(id, now, then, monthName)
    return { id, then, now, verdict }
  }
  const measures = ids.map(id =>
    measure(id, current[id], previous?.[id] ?? null)
  )
  const { education } = input
  if (education) {
    measures.push(measure('education', education.now, education.then))
  }

  return {
    basisDate,
    monthName,
    monthOpen: isMonthOpen(viewedDate),
    measures,
    noComparison,
  }
}

/** "Ahead on 5 of 6 measures", over the measures with both figures. */
export function summarizeAhead(
  measures: readonly MeasureComparison[]
): string | null {
  let total = 0
  let ahead = 0
  let level = 0
  for (const { then, now } of measures) {
    if (then === null || now === null) continue
    total += 1
    if (now > then) ahead += 1
    if (now === then) level += 1
  }
  if (total === 0) return null
  const text = `Ahead on ${ahead} of ${total} ${total === 1 ? 'measure' : 'measures'}`
  return level ? `${text}, level on ${level}` : text
}

interface SnapshotClub {
  clubId: string
  membershipCount?: number
  membershipBase?: number
  newMembers?: number
  octoberRenewals?: number
  aprilRenewals?: number
  dcpGoals?: number
  clubStatus?: string
}

/** The parts of `snapshots/{date}/district_{id}.json`'s `data` read here. */
export interface ClubSnapshotData {
  clubs: readonly SnapshotClub[]
  clubPerformance?: readonly ScrapedRecord[]
  districtPerformance?: readonly ScrapedRecord[]
}

export function findRawRow(
  rows: readonly ScrapedRecord[] | undefined,
  clubId: string
): ScrapedRecord | null {
  const key = normalizeClubId(clubId)
  return (
    rows?.find(r => normalizeClubId(r['Club Number'] ?? r['Club']) === key) ??
    null
  )
}

const count = (
  parsed: number | undefined,
  row: ScrapedRecord | null,
  columns: readonly string[]
): number | null =>
  parsed === undefined || parsed === null
    ? null
    : reportedCount(parsed, row, columns)

/** A club's figures from a district snapshot, or null when it is not listed. */
export function clubFiguresFrom(
  data: ClubSnapshotData,
  clubId: string
): ClubFigures | null {
  const key = normalizeClubId(clubId)
  const club = data.clubs.find(c => normalizeClubId(c.clubId) === key)
  if (!club) return null
  const clubRow = findRawRow(data.clubPerformance, clubId)
  const paymentRow = findRawRow(data.districtPerformance, clubId) ?? clubRow
  return {
    members: count(club.membershipCount, clubRow, MEMBERS_COLUMNS),
    newMembers: count(club.newMembers, paymentRow, ['New Members', 'New']),
    octoberRenewals: count(club.octoberRenewals, paymentRow, [
      'Oct. Ren.',
      'Oct. Ren',
    ]),
    aprilRenewals: count(club.aprilRenewals, paymentRow, [
      'Apr. Ren.',
      'Apr. Ren',
    ]),
    goals: count(club.dcpGoals, clubRow, ['Goals Met', 'DCP Goals', 'Goals']),
    status: club.clubStatus || null,
  }
}

/** The base a year's net growth is measured from, or null when unreported. */
export function membershipBaseFrom(
  data: ClubSnapshotData,
  clubId: string
): number | null {
  const key = normalizeClubId(clubId)
  const club = data.clubs.find(c => normalizeClubId(c.clubId) === key)
  return count(
    club?.membershipBase,
    findRawRow(data.clubPerformance, clubId),
    BASE_COLUMNS
  )
}
