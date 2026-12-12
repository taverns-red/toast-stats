/**
 * Values the region Training table cells and its CSV export both read, so
 * the file says what the table says. RegionTrainingTable.export.test.tsx
 * checks the CSV side.
 */

import type { TrainingRound } from '../utils/officerTraining'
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
