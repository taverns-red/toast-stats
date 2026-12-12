/**
 * Values the /regions leaderboard cells and its CSV export both read, so the
 * file says what the table says. regionsLeaderboardCsv.test.ts checks the CSV
 * side of each value.
 */

import type { RegionsTrainingOverview } from '../utils/regionTraining'
import type { TrainingRound } from '../utils/officerTraining'
import type { RegionRollup } from '../utils/aggregateRegions'

export type TrainingMetric = 'Dcp' | 'AllSeven'

export type TrainingSource =
  RegionsTrainingOverview | 'loading' | null | undefined

/** The share of paid clubs that are Distinguished, as the cells round it. */
export const distinguishedPercentOf = (r: RegionRollup): number =>
  Math.round(r.distinguishedPercent)

/** What a training cell says for a region, round and metric. */
export type TrainingReading =
  | { kind: 'loading' }
  /** No training columns' figures at all (no overview). */
  | { kind: 'none' }
  /** The All 7 cell beside a "not started" / "not available" 4+ cell. */
  | { kind: 'dash' }
  | { kind: 'notStarted' }
  | { kind: 'notAvailable' }
  | { kind: 'figure'; pct: number | null }

export const trainingReading = (
  training: TrainingSource,
  region: string,
  round: TrainingRound,
  metric: TrainingMetric
): TrainingReading => {
  if (training === 'loading') return { kind: 'loading' }
  if (!training) return { kind: 'none' }
  const r = training.forRegion(region).rounds[round - 1]!
  if (r.state !== 'measured')
    return metric === 'AllSeven' ? { kind: 'dash' } : { kind: r.state }
  return {
    kind: 'figure',
    pct: metric === 'Dcp' ? r.figures.pctDcp : r.figures.pctAllSeven,
  }
}
