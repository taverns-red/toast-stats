/**
 * Last year's education awards for the club comparison page (#3619): collect
 * one program year from TI's archive into raw-education-comparison/, then
 * reduce each district's raw file to counts per club per month.
 *
 * Every ledger award counts, as on the club page; a row with no award text is
 * not one. Requests are paced and counted at the fetch itself, so retries are
 * covered (EducationComparison.test.ts).
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import {
  CLUB_EDUCATION_VERSION,
  ClubEducationFileSchema,
  EducationLedgerHistoryFileSchema,
  clubEducationObjectPath,
  countedClubNumber,
  type ClubEducationFile,
  type EducationLedgerHistoryFile,
} from '@taverns-red/shared-contracts'

import { DailyReportFetcher, type FetchLike } from './DailyReportFetcher.js'
import {
  fetchYearEndDistrictSummary,
  ledgerHistoryFilePath,
  runEducationLedgerHistoryBackfill,
  type RunEducationLedgerHistoryOptions,
  type RunEducationLedgerHistorySummary,
} from './EducationLedgerHistory.js'

export function toClubEducationFile(
  raw: EducationLedgerHistoryFile
): ClubEducationFile {
  const clubs: Record<string, Record<string, number>> = {}
  for (const record of raw.records) {
    const club = countedClubNumber(record)
    if (!club) continue
    const months = (clubs[club] ??= {})
    months[record.yearMonth] =
      (months[record.yearMonth] ?? 0) + record.achievementCount
  }
  for (const [club, months] of Object.entries(clubs)) {
    clubs[club] = Object.fromEntries(
      Object.entries(months).sort(([a], [b]) => a.localeCompare(b))
    )
  }
  // A table with no usable row is TI drift or a district with nothing to
  // report: either way "not available", never a district of zeros.
  const status = Object.keys(clubs).length > 0 ? 'ok' : 'no-data'
  return ClubEducationFileSchema.parse({
    schemaVersion: CLUB_EDUCATION_VERSION,
    districtId: raw.districtId,
    programYear: raw.programYear,
    // The fetch time, so a rebuild from the same raw file is byte-identical
    // and publishing stays create-only across runs.
    generatedAt: raw.fetchedAt,
    status,
    clubs,
  } satisfies ClubEducationFile)
}

export type CollectEducationComparisonOptions = Pick<
  RunEducationLedgerHistoryOptions,
  'cacheDir' | 'districts' | 'rateMs' | 'sleep' | 'fetchedAt' | 'log'
> & {
  programYear: string
  /** Injected so tests never touch the network. */
  fetchImpl?: FetchLike
}

export type CollectEducationComparisonSummary =
  RunEducationLedgerHistorySummary & {
    /** Public files written; 0 when any district failed. */
    built: number
    /** Districts published as "not available". */
    notAvailable: number
    failedDistricts: string[]
    /** Failed because every reply was empty. */
    emptyDistricts: string[]
  }

export async function collectEducationComparison(
  options: CollectEducationComparisonOptions
): Promise<CollectEducationComparisonSummary> {
  const { programYear, cacheDir, rateMs, sleep, ...run } = options
  const fetchImpl = run.fetchImpl ?? (globalThis.fetch as FetchLike)
  let requests = 0
  const paced: FetchLike = async (url, init) => {
    if (requests > 0) await sleep(rateMs)
    requests += 1
    return fetchImpl(url, init)
  }
  const result = await runEducationLedgerHistoryBackfill({
    cacheDir,
    programYears: [programYear],
    store: 'comparison',
    districts: run.districts,
    fetchedAt: run.fetchedAt,
    log: run.log,
    fetcher: new DailyReportFetcher({
      fetchImpl: paced,
      requestIntervalMs: 0,
      sleepImpl: sleep,
    }),
    fetchSummaryCsv: py => fetchYearEndDistrictSummary(py, paced),
    // `paced` does the spacing.
    rateMs: 0,
    sleep,
  })
  const failures = result.results.filter(r => !r.ok)
  const summary = {
    ...result,
    requests,
    failedDistricts: failures.map(r => r.districtId),
    emptyDistricts: failures.filter(r => r.empty).map(r => r.districtId),
  }
  // A partial set would read as "not available" for the districts that failed.
  if (summary.failed > 0) return { ...summary, built: 0, notAvailable: 0 }

  let notAvailable = 0
  for (const { districtId } of summary.results) {
    const raw = EducationLedgerHistoryFileSchema.parse(
      JSON.parse(
        await fs.readFile(
          ledgerHistoryFilePath(
            cacheDir,
            programYear,
            districtId,
            'comparison'
          ),
          'utf-8'
        )
      )
    )
    const file = toClubEducationFile(raw)
    if (file.status === 'no-data') notAvailable += 1
    const target = path.join(
      cacheDir,
      clubEducationObjectPath(programYear, districtId)
    )
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, JSON.stringify(file), 'utf-8')
  }
  return { ...summary, built: summary.results.length, notAvailable }
}
