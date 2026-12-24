/**
 * This year and last year month by month for one measure (#3619). Members and
 * goals come from the district's analytics trends; new members and renewals
 * need the month-end district files, read only when such a measure is chosen.
 */
import { useQueries } from '@tanstack/react-query'
import { clubIdsMatch } from '@taverns-red/shared-contracts'
import { useClubEducationFile, useMonthReports } from './useClubEducation'
import { useDistrictAnalytics } from './useDistrictAnalytics'
import { districtStatisticsQueryOptions } from './useMembershipData'
import { snapshotData } from './useClubLastYear'
import type { SnapshotDate } from '../types/snapshotDate'
import {
  clubFiguresFrom,
  type MeasureId,
  type SnapshotMeasureId,
} from '../utils/clubLastYear'
import {
  awardsToDate,
  lastYearAwardsByMonth,
} from '../utils/clubEducationYears'
import { monthDates, monthIndex, monthlyValues } from '../utils/clubMonthSeries'

export interface YearSource {
  districtId: string | null
  startYear: number
  /** The district's snapshot dates. */
  dates: readonly SnapshotDate[]
  /** The last date to show. */
  upTo: SnapshotDate | null
}

export interface MonthSeries {
  values: (number | null)[]
  isLoading: boolean
  /** A read waits for a connection, so a gap is not a missing figure. */
  isPaused: boolean
  error: Error | null
  refetch: () => void
}

function useYearSeries(
  clubId: string,
  measure: SnapshotMeasureId,
  source: YearSource
): MonthSeries {
  const { districtId, startYear, dates, upTo } = source
  const fromTrend = measure === 'members' || measure === 'goals'
  const analytics = useDistrictAnalytics(
    districtId,
    `${startYear}-07-01`,
    upTo ?? undefined,
    { enabled: fromTrend && !!districtId && !!upTo }
  )
  const months =
    !fromTrend && districtId && upTo ? monthDates(dates, startYear, upTo) : []
  const files = useQueries({
    queries: months.map(date =>
      districtStatisticsQueryOptions(districtId, date)
    ),
  })

  let points: { date: string; value: number | null }[]
  if (fromTrend) {
    const club = analytics.data?.allClubs.find(c =>
      clubIdsMatch(c.clubId, clubId)
    )
    points =
      measure === 'members'
        ? (club?.membershipTrend.map(p => ({
            date: p.date,
            value: p.count,
          })) ?? [])
        : (club?.dcpGoalsTrend.map(p => ({
            date: p.date,
            value: p.goalsAchieved,
          })) ?? [])
  } else {
    points = months.map((date, i) => {
      const data = snapshotData(files[i]?.data)
      return {
        date,
        value: (data && clubFiguresFrom(data, clubId)?.[measure]) ?? null,
      }
    })
  }

  return {
    values: monthlyValues(points, startYear, upTo ?? undefined),
    isLoading: fromTrend ? analytics.isLoading : files.some(f => f.isLoading),
    isPaused: (fromTrend ? [analytics] : files).some(
      f => f.isPaused && f.data === undefined
    ),
    error: fromTrend
      ? analytics.error
      : (files.find(f => f.error)?.error ?? null),
    refetch: () => {
      if (fromTrend) void analytics.refetch()
      else files.forEach(f => void f.refetch())
    },
  }
}

const programYearLabel = (start: number) => `${start}-${start + 1}`

/** Awards so far at the end of each month, from that month's daily report. */
function useAwardsThisYear(clubId: string, source: YearSource): MonthSeries {
  const { districtId, startYear, dates, upTo } = source
  const months =
    districtId && upTo
      ? monthDates(dates, startYear, upTo).map(last =>
          dates.filter(d => d.startsWith(last.slice(0, 7)) && d <= last)
        )
      : []
  const reports = useMonthReports(
    districtId,
    programYearLabel(startYear),
    months
  )
  const values = new Array<number | null>(12).fill(null)
  months.forEach((inMonth, i) => {
    values[monthIndex(inMonth[0]!)] = awardsToDate(
      reports[i]?.data?.reports,
      clubId
    )
  })
  return {
    values,
    isLoading: reports.some(r => r.isLoading),
    isPaused: reports.some(r => r.isPaused && r.data === undefined),
    error: reports.find(r => r.error)?.error ?? null,
    refetch: () => reports.forEach(r => void r.refetch()),
  }
}

/** The whole of last year, from the archive counts. */
function useAwardsLastYear(clubId: string, source: YearSource): MonthSeries {
  const programYear = programYearLabel(source.startYear)
  const file = useClubEducationFile(source.districtId, programYear)
  // A district is given only when the comparison found the club on its roster.
  const onRoster = source.districtId !== null
  return {
    values: lastYearAwardsByMonth(file.data, {
      clubId,
      programYear,
      onRoster,
    }),
    isLoading: file.isLoading,
    isPaused: file.isPaused && file.data === undefined,
    error: file.error,
    refetch: () => void file.refetch(),
  }
}

export function useClubMonthSeries(
  clubId: string,
  measure: MeasureId,
  thisYear: YearSource,
  lastYear: YearSource
): { thisYear: MonthSeries; lastYear: MonthSeries } {
  // Hooks run for both kinds of measure; the unused one reads nothing.
  const awards = measure === 'education'
  const other: SnapshotMeasureId = awards ? 'newMembers' : measure
  const only = (source: YearSource, wanted: boolean): YearSource =>
    wanted ? source : { ...source, districtId: null }
  const snapshots = {
    thisYear: useYearSeries(clubId, other, only(thisYear, !awards)),
    lastYear: useYearSeries(clubId, other, only(lastYear, !awards)),
  }
  const education = {
    thisYear: useAwardsThisYear(clubId, only(thisYear, awards)),
    lastYear: useAwardsLastYear(clubId, only(lastYear, awards)),
  }
  return awards ? education : snapshots
}
