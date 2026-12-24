/**
 * Everything the "This year and last year" page reads (#3619): the club's
 * figures at the date on screen, at the end of the same month a year earlier
 * and at last year's close. A club is followed by number across districts.
 */
import { useMemo } from 'react'
import {
  clubIdsMatch,
  type ClubStatisticsFile,
  type ScrapedRecord,
} from '@taverns-red/shared-contracts'
import { useClubDistrictHistoryEntry } from './useClubDistrictHistoryEntry'
import { useClubEducationFile, useMonthReport } from './useClubEducation'
import { useDistrictCachedDates } from './useDistrictData'
import { useDistrictProgramYearControls } from './useDistrictProgramYearControls'
import { useDistrictStatistics } from './useMembershipData'
import { useUrlProgramYear } from './useUrlProgramYear'
import { usePublishedThrough } from './usePublishedThrough'
import { districtForProgramYear } from '../utils/clubDistrictSpan'
import { awardsToDate, lastYearAwards } from '../utils/clubEducationYears'
import { summarizeClubEducation } from '../utils/clubEducation'
import { getProgramYearForDate } from '../utils/programYear'
import { buildClubHistoryRow, type ClubHistoryRow } from '../utils/clubHistory'
import {
  clubFiguresFrom,
  compareWithLastYear,
  districtOnDate,
  findRawRow,
  membershipBaseFrom,
  resolveBasisDate,
  type ClubComparison,
  type ClubFigures,
  type ClubSnapshotData,
} from '../utils/clubLastYear'
import { chooseNextStep, type NextStep } from '../utils/clubNextStep'

type SnapshotClub = ClubStatisticsFile & { charterDate?: string }

/** The club data of a district snapshot file, or null if it has none. */
export function snapshotData(file: unknown): ClubSnapshotData | null {
  if (!file || typeof file !== 'object') return null
  const raw = file as Record<string, unknown>
  if (raw['status'] === 'failed') return null
  const data = (raw['data'] ?? raw) as Record<string, unknown>
  if (!Array.isArray(data['clubs'])) return null
  const rows = (key: string) =>
    (Array.isArray(data[key]) ? data[key] : []) as ScrapedRecord[]
  return {
    clubs: data['clubs'] as SnapshotClub[],
    clubPerformance: rows('clubPerformance'),
    districtPerformance: rows('districtPerformance'),
  }
}

const findClub = (
  data: ClubSnapshotData | null,
  clubId: string
): SnapshotClub | null =>
  (data?.clubs.find(c => clubIdsMatch(c.clubId, clubId)) as
    SnapshotClub | undefined) ?? null

export interface ClubLastYear {
  club: SnapshotClub
  figures: ClubFigures
  comparison: ClubComparison
  /**
   * Null once the program year has finished; undefined while the site's
   * newest date is unknown.
   */
  next: NextStep | null | undefined
  /** The district last year's figures come from. */
  previousDistrictId: string | null
  /** The date this year's awards run to, and who earned them. */
  education: { date: string | null; members: number | null }
  finish:
    | (ClubHistoryRow & {
        newMembers: number | null
        aprilRenewalsReported: number | null
      })
    | null
}

export function useClubLastYear(urlDistrictId: string, clubId: string) {
  const { selectedProgramYear: urlProgramYear } = useUrlProgramYear()
  const {
    history,
    isLoading: isLoadingHistory,
    isShardAvailable,
    refetch: refetchHistory,
  } = useClubDistrictHistoryEntry(clubId, true)
  // Held until the history says which district has the selected year.
  const districtId = isLoadingHistory
    ? ''
    : (districtForProgramYear(history, urlProgramYear.label) ?? urlDistrictId)
  const controls = useDistrictProgramYearControls(districtId)
  // The site's date, not the district's: a district can stop reporting.
  const { publishedThrough } = usePublishedThrough()
  const viewedDate = controls.effectiveEndDate
  const programYear = viewedDate ? getProgramYearForDate(viewedDate) : null

  const sameMonthLastYear = viewedDate
    ? `${Number(viewedDate.slice(0, 4)) - 1}${viewedDate.slice(4, 8)}15`
    : null
  // With no history at all, look in this district rather than claim nothing.
  const previousDistrictId = sameMonthLastYear
    ? history
      ? districtOnDate(history, sameMonthLastYear)
      : districtId
    : null
  const previousDates = useDistrictCachedDates(previousDistrictId)
  const allPreviousDates = useMemo(
    () => previousDates.data?.allDates ?? previousDates.data?.dates ?? [],
    [previousDates.data]
  )
  const basisDate = viewedDate
    ? resolveBasisDate(viewedDate, allPreviousDates)
    : null

  const lastYearStart = programYear ? programYear.year - 1 : null
  const finalDate = useMemo(() => {
    if (lastYearStart === null) return null
    const inYear = allPreviousDates.filter(
      d => getProgramYearForDate(d).year === lastYearStart
    )
    return [...inYear].sort().reverse()[0] ?? null
  }, [allPreviousDates, lastYearStart])

  const current = useDistrictStatistics(
    viewedDate ? districtId : null,
    viewedDate ?? undefined
  )
  const previous = useDistrictStatistics(
    basisDate ? previousDistrictId : null,
    basisDate ?? undefined
  )
  const final = useDistrictStatistics(
    finalDate ? previousDistrictId : null,
    finalDate ?? undefined
  )

  const viewedMonth = viewedDate?.slice(0, 7)
  const monthDatesSoFar = useMemo(
    () =>
      viewedDate && viewedMonth
        ? controls.availableDates.filter(
            d => d.startsWith(viewedMonth) && d <= viewedDate
          )
        : [],
    [controls.availableDates, viewedDate, viewedMonth]
  )
  const report = useMonthReport(
    districtId,
    programYear?.label ?? '',
    monthDatesSoFar
  )
  const lastProgramYear =
    lastYearStart === null ? '' : `${lastYearStart}-${lastYearStart + 1}`
  const awardsFile = useClubEducationFile(
    lastProgramYear ? previousDistrictId : null,
    lastProgramYear
  )

  const isLoading =
    isLoadingHistory ||
    controls.isDatesPending ||
    (!!viewedDate && current.isPending) ||
    (!!previousDistrictId && previousDates.isPending) ||
    (!!basisDate && previous.isPending) ||
    (!!finalDate && final.isPending)
  // A failed read is an error, never "no figures for last year".
  // Without the history a moved club would look like one with no figures.
  const historyError =
    !isLoadingHistory && !isShardAvailable
      ? new Error('Club history is unavailable')
      : null
  const error =
    historyError ??
    controls.datesError ??
    previousDates.error ??
    current.error ??
    previous.error ??
    final.error
  const refetch = () => {
    refetchHistory()
    controls.refetchDates()
    void previousDates.refetch()
    void current.refetch()
    void previous.refetch()
    void final.refetch()
  }

  const result = useMemo((): ClubLastYear | null => {
    if (!viewedDate || !programYear) return null
    const data = snapshotData(current.data)
    const club = findClub(data, clubId)
    const figures = data && clubFiguresFrom(data, clubId)
    if (!data || !club || !figures) return null
    const previousData = basisDate ? snapshotData(previous.data) : null
    const previousFigures =
      previousData && clubFiguresFrom(previousData, clubId)
    const comparison = compareWithLastYear({
      viewedDate,
      basisDate,
      current: figures,
      previous: previousFigures,
      charterDate: club.charterDate,
      education: {
        now: awardsToDate(report.data?.reports, clubId),
        then: lastYearAwards(awardsFile.data, {
          clubId,
          programYear: lastProgramYear,
          onRoster: previousFigures !== null,
          month: `${Number(viewedDate.slice(0, 4)) - 1}${viewedDate.slice(4, 7)}`,
        }),
      },
    })
    const summary = summarizeClubEducation(report.data?.reports, clubId)
    const education = {
      date: report.data?.date ?? null,
      members: summary.available ? summary.membersWithAward : null,
    }
    const next =
      publishedThrough &&
      chooseNextStep({
        viewedDate,
        newestDate: publishedThrough,
        programYear: programYear.label,
        comparison,
        current: figures,
        membershipBase: membershipBaseFrom(data, clubId),
        cspSubmitted: club.cspSubmitted,
        charterDate: club.charterDate,
        goalRow: findRawRow(data.clubPerformance, clubId),
      })
    const finalData = finalDate ? snapshotData(final.data) : null
    const finalClub = findClub(finalData, clubId)
    const finish =
      finalData && finalClub && finalDate
        ? {
            ...buildClubHistoryRow(programYear.year - 1, finalDate, finalClub),
            newMembers: clubFiguresFrom(finalData, clubId)?.newMembers ?? null,
            aprilRenewalsReported:
              clubFiguresFrom(finalData, clubId)?.aprilRenewals ?? null,
          }
        : null
    return {
      club,
      figures,
      comparison,
      next,
      previousDistrictId,
      education,
      finish,
    }
  }, [
    viewedDate,
    programYear,
    current.data,
    previous.data,
    final.data,
    basisDate,
    finalDate,
    clubId,
    previousDistrictId,
    publishedThrough,
    report.data,
    awardsFile.data,
    lastProgramYear,
  ])

  // Kept out of `isLoading` and `error`: awards never hold up the page.
  const nowLoading =
    !!districtId && monthDatesSoFar.length > 0 && report.isPending
  // With nothing to compare, no column shows last year's read.
  // ClubLastYearPage.test.tsx "ignores last year’s awards".
  const noLastYear = !!result && result.comparison.noComparison !== null
  const thenLoading =
    !noLastYear &&
    !!lastProgramYear &&
    !!previousDistrictId &&
    awardsFile.isPending
  const nowFailed = report.isError && report.data === undefined
  const thenFailed =
    !noLastYear && awardsFile.isError && awardsFile.data === undefined
  const awards = {
    nowLoading,
    thenLoading,
    nowFailed,
    thenFailed,
    error:
      (nowFailed ? report.error : null) ??
      (thenFailed ? awardsFile.error : null),
    retry: () => {
      if (nowFailed) void report.refetch()
      if (thenFailed) void awardsFile.refetch()
    },
  }

  return {
    ...controls,
    districtId,
    history,
    viewedDate,
    programYear,
    previousDistrictId,
    previousDates: allPreviousDates,
    finalDate,
    result,
    awards,
    awardsLoading: nowLoading || thenLoading,
    isLoading,
    error,
    refetch,
  }
}
