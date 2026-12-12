/**
 * The region Training table as CSV rows: one row per district in the order
 * the page sorted them, each round's figures as rounded percentages (numbers).
 * A round that has not opened, or a figure not recorded, is an empty cell.
 * RegionTrainingTable.export.test.tsx covers the rows.
 */

import { districtDisplayName } from '@taverns-red/shared-contracts'
import { arrayToCSV, downloadCSV } from '../utils/csvExport'
import { roundMonths, type TrainingRound } from '../utils/officerTraining'
import type {
  RegionTrainingMetric,
  RegionTrainingRow,
} from '../utils/regionTraining'
import { figureOf } from './regionTrainingValues'

type Cell = string | number

export interface RegionTrainingCsvInput {
  rows: readonly RegionTrainingRow[]
  metrics: ReadonlyArray<{ metric: RegionTrainingMetric; label: string }>
  /** "opens Nov 1" for a round that has not opened; null for one that has. */
  opens: (round: TrainingRound) => string | null
}

const ROUNDS = [1, 2] as const

export const regionTrainingCsvRows = ({
  rows,
  metrics,
  opens,
}: RegionTrainingCsvInput): Cell[][] => [
  [
    'District',
    'District name',
    'Clubs',
    ...ROUNDS.flatMap(round =>
      metrics.map(m => {
        const upcoming = opens(round)
        return `Round ${round} ${roundMonths(round)}${upcoming ? `, ${upcoming}` : ''}: ${m.label}`
      })
    ),
  ],
  ...rows.map(row => [
    `D${row.districtId}`,
    districtDisplayName(row.districtId),
    row.clubs,
    ...ROUNDS.flatMap(round =>
      metrics.map(m => {
        const pct = opens(round) ? null : figureOf(row, round, m.metric)
        return pct === null ? '' : Math.round(pct)
      })
    ),
  ]),
]

/** `region-01-officer-training-2026-10-25.csv`; no date segment without one. */
export const regionTrainingCsvFilename = (
  region: string,
  asOfDate: string | undefined
): string => {
  const dateLabel = (asOfDate ?? '').replace(/[^0-9a-z-]/gi, '')
  return `region-${region}-officer-training${dateLabel ? `-${dateLabel}` : ''}.csv`
}

export const downloadRegionTrainingCsv = (
  region: string,
  asOfDate: string | undefined,
  input: RegionTrainingCsvInput
): void =>
  downloadCSV(
    arrayToCSV(regionTrainingCsvRows(input)),
    regionTrainingCsvFilename(region, asOfDate)
  )
