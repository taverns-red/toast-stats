/* ClubMiniList: the phone (<768px) club list on the Division and Area pages.
 *
 * The 4-column table (Club | Health | Members | Distinguished) is wider than a
 * 375px phone, so phones get MobileRowList rows instead: the name on line 1,
 * then health and members on line 2 and any tier on line 3, so no column is
 * lost. Each row is a real `<Link>` (long-press and open-in-new-tab work; the
 * destination is announced). The caller supplies `clubTo`, since the pages own
 * districtId. */

import React from 'react'
import type { ClubTrend } from '../hooks/useDistrictAnalytics'
import { getClubHealthStatusLabel } from '../utils/clubHealthStatus'
import { isProvisionallyDistinguished } from '../utils/provisionalDistinguished'
import { HealthStatusCell } from './dataTable/cells/HealthStatusCell'
import { ProvisionalWord } from './DistinguishedCount'
import { MobileRowList } from './MobileRowList'

interface ClubMiniListProps {
  clubs: ClubTrend[]
  /** Build the club-detail href for a club (e.g. `/district/61/club/123`). */
  clubTo: (club: ClubTrend) => string
  /** Router state for every club link, e.g. the `fromEntity` parent (#2646). */
  clubState?: unknown
}

/* #1833: compact rows, the name on line 1, then health and members on line
   2; the whole row links to the club page. The pages put HealthLegend above
   this list, so health uses the table's own cell (the same SVG shapes) and a
   provisional tier says so. The tier gets its own third line: beside the
   count it cut either the count or "provisional" at 375 px (#3309,
   e2e/division-phone-rows.smoke.ts). */
export const ClubMiniList: React.FC<ClubMiniListProps> = ({
  clubs,
  clubTo,
  clubState,
}) => (
  <MobileRowList
    label="Clubs"
    noun="clubs"
    chipPlacement="meta"
    rows={clubs.map(c => {
      const members = c.membershipTrend[c.membershipTrend.length - 1]?.count
      const memberText = `${members ?? '\u2014'} member${members === 1 ? '' : 's'}`
      const tier =
        c.distinguishedLevel === 'NotDistinguished'
          ? null
          : c.distinguishedLevel
      const provisional = tier !== null && isProvisionallyDistinguished(c)
      const distinguished =
        tier && `${tier}${provisional ? ', provisional' : ''}`
      return {
        id: c.clubId,
        to: clubTo(c),
        ...(clubState !== undefined ? { state: clubState } : {}),
        title: c.clubName,
        chip: <HealthStatusCell status={c.currentStatus} />,
        meta: memberText,
        ...(tier
          ? {
              detail: provisional ? (
                <>
                  {tier}, <ProvisionalWord level note={false} />
                </>
              ) : (
                tier
              ),
            }
          : {}),
        ariaLabel: `${c.clubName} \u2014 ${getClubHealthStatusLabel(
          c.currentStatus
        )}, ${members ?? 0} members${distinguished ? `, ${distinguished}` : ''}`,
      }
    })}
  />
)

export default ClubMiniList
