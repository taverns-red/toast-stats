/**
 * HealthStatusCell (#2676, Clubs table spec §3.1).
 *
 * A shape marker followed by a text label, both in normal ink at the table's
 * 14px size. No background, border or pill, and no row tint: colour appears
 * only in the marker and is never the only signal (WCAG 1.4.1).
 *
 * The visible label is the short one the phone rows already use
 * ("Intervention"); the rest of the full label ("required") is screen-reader
 * only, so assistive tech hears the whole phrase. Labels come from
 * `utils/clubHealthStatus.ts`, the single source of truth (lesson 052).
 *
 * When `reasons` (the club's published risk factors) and `clubName` are
 * given, an InfoTooltip after the label shows them in plain words (#3446), so
 * the table says why a club has its status, not only the club page.
 */

import React from 'react'
import type { ClubHealthStatus } from '../../../hooks/useDistrictAnalytics'
import {
  getClubHealthStatusLabel,
  getClubHealthStatusShortLabel,
} from '../../../utils/clubHealthStatus'
import { plainRiskFactor } from '../../../utils/plainRiskFactor'
import InfoTooltip from '../../InfoTooltip'
import { StatusMarker } from './StatusMarker'

interface HealthStatusCellProps {
  status: ClubHealthStatus
  /** Published risk factors; shown behind an info button when non-empty. */
  reasons?: readonly string[]
  /** Names the info button ("About the health of <club>"). */
  clubName?: string
}

interface HealthReasonInfoProps {
  /** Published risk factors, as raw analytics-core messages. */
  reasons: readonly string[]
  clubName: string
}

/**
 * The info button that says why a club has its health status, in plain
 * words. The table cell and the phone row (#3454) both use it, so the reason
 * is worded one way. Renders nothing for a club with no reasons.
 */
export const HealthReasonInfo: React.FC<HealthReasonInfoProps> = ({
  reasons,
  clubName,
}) =>
  reasons.length > 0 ? (
    <InfoTooltip
      label={`the health of ${clubName}`}
      text={reasons.map(plainRiskFactor).join(' ')}
    />
  ) : null

export const HealthStatusCell: React.FC<HealthStatusCellProps> = ({
  status,
  reasons,
  clubName,
}) => {
  const short = getClubHealthStatusShortLabel(status)
  const rest = getClubHealthStatusLabel(status).slice(short.length)
  return (
    <span className="dt-health">
      <StatusMarker status={status} />
      <span className="dt-health__label">
        {short}
        {rest && <span className="sr-only">{rest}</span>}
      </span>
      {clubName && reasons && (
        <HealthReasonInfo reasons={reasons} clubName={clubName} />
      )}
    </span>
  )
}

export default HealthStatusCell
