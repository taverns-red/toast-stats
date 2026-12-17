/**
 * Where a club stands in its Area, Division, District and worldwide (#3448,
 * members #3587).
 *
 * The ranking rules live in analytics-core (`rollup/clubStanding.ts`): the
 * same functions build `snapshots/{date}/club-standing.json` (#3595), so the
 * card and the published file cannot disagree. This module re-exports them
 * and adds the one thing only the page needs, the ordinal wording of a place
 * ("2nd of 9").
 */

import { NOT_AVAILABLE, type GroupRank } from '@taverns-red/analytics-core'
import { toOrdinal } from './ordinal'

export {
  NOT_AVAILABLE,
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
