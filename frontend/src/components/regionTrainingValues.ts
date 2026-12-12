/**
 * Values the region Training table cells and its CSV export both read, so
 * the file says what the table says. RegionTrainingTable.export.test.tsx
 * checks the CSV side.
 */

import { roundMonths, type TrainingRound } from '../utils/officerTraining'
import type {
  RegionTrainingMetric,
  RegionTrainingRow,
} from '../utils/regionTraining'

/** A district's % for a round and metric; null = not measured. */
export const figureOf = (
  row: RegionTrainingRow,
  round: TrainingRound,
  metric: RegionTrainingMetric
): number | null => {
  const f = row.rounds[round - 1]
  if (!f) return null
  return metric === 'dcp'
    ? f.pctDcp
    : metric === 'allSeven'
      ? f.pctAllSeven
      : f.pctAtThreshold
}

/** The three parts of a round column's header. The table keeps each part
 *  whole (RegionTrainingPage.dataTable.test.tsx, #2318); the CSV joins them. */
export const roundHeaderParts = (
  round: TrainingRound,
  upcoming: string | null
): { round: string; months: string; opens: string | null } => ({
  round: `Round ${round}`,
  months: roundMonths(round),
  opens: upcoming,
})

/** The header as one line of text: "Round 2 (Nov–Feb), opens Nov 1: 4+". */
export const roundHeaderText = (
  round: TrainingRound,
  upcoming: string | null,
  label: string
): string => {
  const p = roundHeaderParts(round, upcoming)
  return `${p.round} ${p.months}${p.opens ? `, ${p.opens}` : ''}: ${label}`
}
