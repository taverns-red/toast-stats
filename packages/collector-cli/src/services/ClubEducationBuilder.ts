/**
 * Last year's education awards for the club comparison page (#3619): collect
 * one program year from TI's archive into raw-education-comparison/, then
 * reduce each district's raw file to counts per club per month.
 *
 * Every ledger award counts, as on the club page; a row with no award text is
 * not one.
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import {
  CLUB_EDUCATION_VERSION,
  ClubEducationFileSchema,
  EducationLedgerHistoryFileSchema,
  clubEducationObjectPath,
  normalizeClubId,
  type ClubEducationFile,
  type EducationLedgerHistoryFile,
} from '@taverns-red/shared-contracts'

import {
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
    if (!record.award.trim()) continue
    const club = normalizeClubId(record.club)
    if (!/^[1-9]\d*$/.test(club)) continue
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

export type CollectEducationComparisonOptions = Omit<
  RunEducationLedgerHistoryOptions,
  'programYears' | 'store' | 'force' | 'dryRun'
> & { programYear: string }

export type CollectEducationComparisonSummary =
  RunEducationLedgerHistorySummary & {
    /** Public files written; 0 when any district failed. */
    built: number
    /** Districts published as "not available". */
    notAvailable: number
  }

export async function collectEducationComparison(
  options: CollectEducationComparisonOptions
): Promise<CollectEducationComparisonSummary> {
  const { programYear, cacheDir, ...run } = options
  const summary = await runEducationLedgerHistoryBackfill({
    ...run,
    cacheDir,
    programYears: [programYear],
    store: 'comparison',
  })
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
