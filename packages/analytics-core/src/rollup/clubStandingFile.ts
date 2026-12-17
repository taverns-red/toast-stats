/**
 * `snapshots/{date}/club-standing.json` (#3595): placeholder until the
 * builder lands.
 */

import type {
  ClubStanding,
  DistrictRanking,
  GlobalClubRaceDistribution,
} from '@taverns-red/shared-contracts'
import type { GlobalClubRaceDistrictInput } from './globalClubRace.js'

export interface ClubStandingInput {
  readonly snapshotDate: string
  readonly rankings: readonly DistrictRanking[]
  readonly districts: readonly GlobalClubRaceDistrictInput[]
  readonly distribution: GlobalClubRaceDistribution
  readonly generatedAt?: string
}

export function buildClubStanding(_input: ClubStandingInput): ClubStanding {
  throw new Error('club-standing: not implemented')
}
