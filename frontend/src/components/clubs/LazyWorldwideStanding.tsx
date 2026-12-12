import React, { useState } from 'react'
import { normalizeClubId } from '@taverns-red/shared-contracts'
import { useGlobalClubRace } from '../../hooks/useGlobalClubRace'
import { useNearViewportOrPrint } from '../../hooks/useNearViewportOrPrint'
import type { SnapshotDate } from '../../types/snapshotDate'
import { WorldwideStandingCard } from './WorldwideStandingCard'

/* #2759 — the club page's "Worldwide standing" card closes the page, below
   the DCP goals grid, so its `global-club-race.json` read (~9 KB on the wire)
   is not part of the first load: it starts once this slot comes within a
   screen of the viewport (`useNearViewport`). The read lives here, not in
   the page, so the observer's state changes re-render only this slot and
   never the page's other hooks.

   #3448 — until the read settles the slot holds an empty, hidden shell of
   the card with the same parts, so the card's arrival moves nothing below
   it ("More about this club", the mini-map). The CSS reserves the longest
   wording's lines in both. An absent artifact or a failed read keeps the box
   and says no comparison is available. The shell is held only while a read
   can start (a date, the read enabled), so it never sticks. A club that has
   reached a tier grows by its "Nth club in the world" line, which only the
   file can say; #3517 holds that line's box when the district snapshot
   already shows the club at a tier (`reserveReachedLine`). A club the
   snapshot does not show at a tier but the file says has reached (a tier
   reached earlier and since lost) still adds the line. The slot states are
   pinned by LazyWorldwideStanding.test.tsx and WorldwideStandingCard.test.tsx. */

const PendingShell: React.FC<{ reserveReachedLine: boolean }> = ({
  reserveReachedLine,
}) => (
  <div
    className="club-panel worldwide-standing worldwide-standing--pending"
    aria-hidden="true"
    data-testid="worldwide-standing-pending"
  >
    <div className="club-panel__head">
      <h2 />
    </div>
    <div className="club-panel__body">
      {reserveReachedLine && <p className="worldwide-standing__reached" />}
      <p className="worldwide-standing__cohort" />
      <p className="worldwide-standing__note" />
    </div>
  </div>
)

export interface LazyWorldwideStandingProps {
  /** The page's pinned snapshot date (R3, Lesson 59). */
  date: SnapshotDate | undefined
  /** The page's hero-first gate (#1843): the read never starts before it. */
  enabled: boolean
  clubId: string
  goalsMet: number
  members: number
  /** The district snapshot shows the club at a tier, so the file will most
   *  likely add the "Nth club in the world" line: hold its place. */
  reserveReachedLine?: boolean
}

export const LazyWorldwideStanding: React.FC<LazyWorldwideStandingProps> = ({
  date,
  enabled,
  clubId,
  goalsMet,
  members,
  reserveReachedLine = false,
}) => {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null)
  // An unscrolled Cmd-P still prints the card (#2571 pattern), and a browser
  // without IntersectionObserver never reports "near", so it reads eagerly.
  const isNear = useNearViewportOrPrint(slot)
  const { race, reachedById, snapshotDate, isError } = useGlobalClubRace(date, {
    enabled: enabled && !!date && isNear,
  })
  const id = normalizeClubId(clubId)
  // Settled: the file answered (with or without a race) or the read failed.
  const settled = snapshotDate !== null || isError
  const canRead = enabled && !!date

  return (
    <div ref={setSlot} data-lazy="worldwide-standing">
      {race || settled ? (
        <WorldwideStandingCard
          race={race}
          clubId={id}
          goalsMet={goalsMet}
          members={members}
          reached={reachedById.get(id) ?? null}
          reserveReachedLine={reserveReachedLine}
        />
      ) : canRead ? (
        <PendingShell reserveReachedLine={reserveReachedLine} />
      ) : null}
    </div>
  )
}

export default LazyWorldwideStanding
