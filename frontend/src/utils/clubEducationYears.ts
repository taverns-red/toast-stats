/**
 * Education awards this year and last (#3619). This year comes from the daily
 * report, which has no dates, so only a report dated inside the viewed month
 * counts to the same point as last year's monthly archive. An award figure we
 * can't stand behind is null, never 0 (clubEducationYears.test.ts).
 */
import {
  clubIdsMatch,
  normalizeClubId,
  type ClubEducationFile,
  type DistrictReportsDataset,
} from '@taverns-red/shared-contracts'
import { summarizeClubEducation } from './clubEducation'

/** TI's year-end archive, which carries no report date. */
export const YEAR_END = 'year-end'

/** A YYYY-MM-DD report date, or `YEAR_END`. */
export type ReportDate = string

/**
 * The date of the report's awards, or null when it can't stand for `month`
 * (YYYY-MM). A month-end close carries a report taken in the next month.
 */
export function reportDateWithin(
  reports: DistrictReportsDataset | null | undefined,
  { month, programYear }: { month: string; programYear: string }
): ReportDate | null {
  const section = reports?.sections.educationAchievements
  // No rows for a whole district is a broken report, not a quiet year.
  if (!section?.records.length || reports!.programYear !== programYear) {
    return null
  }
  const source = section.sources[0]
  if (source?.reportType === 'education-archive') {
    return month.endsWith('-06') ? YEAR_END : null
  }
  // "December 21, 2026"
  const parsed = new Date(`${source?.asOf} 00:00 UTC`)
  if (!source?.asOf || Number.isNaN(parsed.getTime())) return null
  const date = parsed.toISOString().slice(0, 10)
  return date.slice(0, 7) <= month ? date : null
}

/** This year's awards of a club; the report lists only clubs with awards. */
export function awardsToDate(
  reports: DistrictReportsDataset | null | undefined,
  clubId: string
): number | null {
  const summary = summarizeClubEducation(reports, clubId)
  return summary.available ? summary.total : null
}

interface ArchiveClub {
  clubId: string
  programYear: string
  /** Last year's district roster lists the club. */
  onRoster: boolean
}

function archiveMonths(
  file: ClubEducationFile | null | undefined,
  { clubId, programYear, onRoster }: ArchiveClub
): [string, number][] | null {
  if (!onRoster) return null
  if (file?.status !== 'ok' || file.programYear !== programYear) return null
  const key = Object.keys(file.clubs).find(k =>
    clubIdsMatch(k, normalizeClubId(clubId))
  )
  // An `ok` file lists only clubs with awards.
  return key ? Object.entries(file.clubs[key]!) : []
}

/** Awards from July to the end of `month`. */
export function lastYearAwards(
  file: ClubEducationFile | null | undefined,
  at: ArchiveClub & { month: string }
): number | null {
  const months = archiveMonths(file, at)
  if (!months) return null
  const july = `${at.programYear.slice(0, 4)}-07`
  return months
    .filter(([month]) => month >= july && month <= at.month)
    .reduce((sum, [, n]) => sum + n, 0)
}

/** The running count at the end of each month, July to June. */
export function lastYearAwardsByMonth(
  file: ClubEducationFile | null | undefined,
  at: ArchiveClub
): (number | null)[] {
  const start = Number(at.programYear.slice(0, 4))
  return Array.from({ length: 12 }, (_, i) => {
    const month = String(((i + 6) % 12) + 1).padStart(2, '0')
    return lastYearAwards(file, {
      ...at,
      month: `${i < 6 ? start : start + 1}-${month}`,
    })
  })
}
