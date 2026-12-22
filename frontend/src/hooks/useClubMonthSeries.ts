/**
 * This year and last year month by month for one measure (#3619). Members and
 * goals come from the district's analytics trends; new members and renewals
 * need the month-end district files, read only when such a measure is chosen.
 */
import { useQueries } from '@tanstack/react-query'
import { clubIdsMatch } from '@taverns-red/shared-contracts'
import { useDistrictAnalytics } from './useDistrictAnalytics'
import { districtStatisticsQueryOptions } from './useMembershipData'
import { snapshotData } from './useClubLastYear'
import type { SnapshotDate } from '../types/snapshotDate'
import { clubFiguresFrom, type MeasureId } from '../utils/clubLastYear'
import { monthDates, monthlyValues } from '../utils/clubMonthSeries'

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
  measure: MeasureId,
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

export function useClubMonthSeries(
  clubId: string,
  measure: MeasureId,
  thisYear: YearSource,
  lastYear: YearSource
): { thisYear: MonthSeries; lastYear: MonthSeries } {
  return {
    thisYear: useYearSeries(clubId, measure, thisYear),
    lastYear: useYearSeries(clubId, measure, lastYear),
  }
}
