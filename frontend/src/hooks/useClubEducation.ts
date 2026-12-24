/**
 * The education reads of "This year and last year" (#3619): this year from a
 * district's daily report dated inside the month, last year from the archive
 * counts of the district the club was in then.
 */
import { useQueries, useQuery } from '@tanstack/react-query'
import type { DistrictReportsDataset } from '@taverns-red/shared-contracts'
import {
  fetchCdnClubEducation,
  fetchCdnDistrictReportsOrThrow,
} from '../services/cdn'
import type { SnapshotDate } from '../types/snapshotDate'
import { reportDateWithin, type ReportDate } from '../utils/clubEducationYears'

export interface MonthReport {
  reports: DistrictReportsDataset
  /** What the report's awards run to. */
  date: ReportDate
}

/** The newest few: at a month-end close only the newest runs past the month. */
const TRIES = 3

export function monthReportQueryOptions(
  districtId: string | null,
  programYear: string,
  /** The district's snapshot dates in one month, up to the date viewed. */
  dates: readonly SnapshotDate[]
) {
  const newest = [...dates].sort().reverse().slice(0, TRIES)
  return {
    queryKey: ['club-education-report', districtId, programYear, newest],
    queryFn: async (): Promise<MonthReport | null> => {
      for (const snapshot of newest) {
        const reports = await fetchCdnDistrictReportsOrThrow(
          snapshot,
          districtId!
        )
        const date = reportDateWithin(reports, {
          month: snapshot.slice(0, 7),
          programYear,
        })
        if (reports && date) return { reports, date }
      }
      return null
    },
    enabled: !!districtId && newest.length > 0,
    staleTime: 15 * 60 * 1000,
  }
}

export function useMonthReport(
  districtId: string | null,
  programYear: string,
  dates: readonly SnapshotDate[]
) {
  return useQuery(monthReportQueryOptions(districtId, programYear, dates))
}

export function useMonthReports(
  districtId: string | null,
  programYear: string,
  months: readonly (readonly SnapshotDate[])[]
) {
  return useQueries({
    queries: months.map(dates =>
      monthReportQueryOptions(districtId, programYear, dates)
    ),
  })
}

export function useClubEducationFile(
  districtId: string | null,
  programYear: string
) {
  return useQuery({
    queryKey: ['club-education', programYear, districtId],
    queryFn: () => fetchCdnClubEducation(programYear, districtId!),
    enabled: !!districtId,
    staleTime: 15 * 60 * 1000,
  })
}
