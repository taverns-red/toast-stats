/**
 * The ranking rules live in analytics-core, shared with club-standing.json.
 * This module re-exports them and adds the ordinal wording of a place
 * (clubStanding.test.ts).
 */

import { NOT_AVAILABLE, type GroupRank } from '@taverns-red/analytics-core'
import { toOrdinal } from './ordinal'

export {
  NOT_AVAILABLE,
  SPREAD_KEYS,
  STANDING_MEASURES,
  buildLocalStanding,
  clubMeasures,
  formatSpreadStanding,
  rankAmong,
  spreadStanding,
  type ClubMeasures,
  type GroupRank,
  type GroupRanks,
  type LocalStanding,
  type SpreadStanding,
  type StandingClub,
  type StandingMeasure,
} from '@taverns-red/analytics-core'

export function formatGroupRank(rank: GroupRank | null): string {
  if (!rank) return NOT_AVAILABLE
  const place = `${toOrdinal(rank.rank)} of ${rank.of}`
  return rank.tied ? `Tied ${place}` : place
}
