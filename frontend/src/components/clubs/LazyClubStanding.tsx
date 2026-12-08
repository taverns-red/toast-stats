import React, { useMemo, useState } from 'react'
import type { ScrapedRecord } from '@taverns-red/shared-contracts'
import { useGlobalClubRace } from '../../hooks/useGlobalClubRace'
import { useNearViewport } from '../../hooks/useNearViewport'
import { usePrintRequested } from '../../hooks/usePrintRequested'
import type { SnapshotDate } from '../../types/snapshotDate'
import { buildLocalStanding, type StandingClub } from '../../utils/clubStanding'
import { ClubStandingCard } from './ClubStandingCard'

/* #3448 — the standing card's slot. Area, Division and District come from
   the district snapshot the page already holds, so they paint at once. The
   worldwide row reads `global-club-race.json` once the slot nears the
   viewport, the same query (and cache entry) as the worldwide card below
   it (#2759), so the page still makes one request for that file. */

export interface LazyClubStandingProps {
  /** The page's pinned snapshot date (R3, Lesson 59). */
  date: SnapshotDate | undefined
  /** The page's hero-first gate (#1843): the read never starts before it. */
  enabled: boolean
  clubId: string
  districtLabel: string
  /** The district snapshot's `clubs[]`. */
  clubs: readonly StandingClub[]
  /** The district snapshot's raw `clubPerformance` rows (Level awards). */
  clubPerformance: readonly ScrapedRecord[]
}

export const LazyClubStanding: React.FC<LazyClubStandingProps> = ({
  date,
  enabled,
  clubId,
  districtLabel,
  clubs,
  clubPerformance,
}) => {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  const isNearViewport = useNearViewport(slot)
  const printRequested = usePrintRequested()
  const canObserve = typeof IntersectionObserver === 'function'
  const isNear = isNearViewport || printRequested || !canObserve
  const readEnabled = enabled && !!date && isNear
  const { race, isLoading, isError } = useGlobalClubRace(date, {
    enabled: readEnabled,
  })

  const standing = useMemo(
    () => buildLocalStanding(clubs, clubPerformance, clubId),
    [clubs, clubPerformance, clubId]
  )
  // Not in the snapshot: there is nothing to compare, so no card.
  if (!standing) return null

  const worldStatus = race
    ? 'ready'
    : !date || isError || (readEnabled && !isLoading)
      ? 'unavailable'
      : 'loading'

  return (
    <div ref={setSlot} data-lazy="club-standing">
      <ClubStandingCard
        standing={standing}
        districtLabel={districtLabel}
        distribution={race?.distribution ?? null}
        worldStatus={worldStatus}
      />
    </div>
  )
}

export default LazyClubStanding
