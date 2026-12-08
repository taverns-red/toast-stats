import React from 'react'
import type { GlobalClubRaceDistribution } from '@taverns-red/shared-contracts'
import type { LocalStanding } from '../../utils/clubStanding'

/* #3448 — stub for the red commit; the implementation follows. */

export interface ClubStandingCardProps {
  standing: LocalStanding
  districtLabel: string
  distribution: GlobalClubRaceDistribution | null
  worldStatus: 'loading' | 'unavailable' | 'ready'
}

export const ClubStandingCard: React.FC<ClubStandingCardProps> = () => null

export default ClubStandingCard
