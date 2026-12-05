import type { MobileRow } from './MobileRowList'
import type { ColumnFilter, ProcessedClubTrend } from './filters/types'
import {
  HealthReasonInfo,
  HealthStatusCell,
} from './dataTable/cells/HealthStatusCell'
import { ClubTrendSparkline, formatSignedNet } from './ClubTrendSparkline'
import { getClubHealthStatusLabel } from '../utils/clubHealthStatus'
import {
  lookupSinceLastYear,
  type SinceLastYearEntry,
} from '../utils/sinceLastYear'
import {
  sinceLastYearMeta,
  sinceLastYearPhoneMeta,
} from './clubsSinceLastYearColumn'

/**
 * The sort and filter fields a phone row shows. A sort or filter on anything
 * else gets a "(hidden)" chip. clubsMobileRow.test.tsx renders a row per
 * field and fails if this list and toClubMobileRow disagree.
 */
export const PHONE_ROW_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'status',
  'membership',
  'netChange',
  'dcpGoals',
  // An active coach shows as the "Coach" badge.
  'coach',
])

/**
 * Does a phone row show this field? Rows mark active coaches only, so a coach
 * filter on anything but "Active" is hidden (ClubsTable.hiddenSortChip.test.tsx).
 */
export function isShownOnPhoneRow(
  field: string,
  filter?: ColumnFilter | null
): boolean {
  if (!PHONE_ROW_FIELDS.has(field)) return false
  if (field !== 'coach' || !filter || !Array.isArray(filter.value)) return true
  return filter.value.every(v => v === 'Active')
}

/** Signed net change with a true minus sign; `null` when the base is unknown. */
export function formatNet(club: ProcessedClubTrend): string | null {
  return club.netChange == null ? null : formatSignedNet(club.netChange)
}

export interface ClubMobileRowOptions {
  to: string
  state?: unknown
  sinceByClub: ReadonlyMap<string, SinceLastYearEntry> | null
}

/** One club as a phone row (#1833). */
export function toClubMobileRow(
  club: ProcessedClubTrend,
  { to, state, sinceByClub }: ClubMobileRowOptions
): MobileRow {
  const members = club.latestMembership
  const net = formatNet(club)
  // #2432 — while the since-last-year preset is on, DCP carries last
  // year's value ("was 3") or why there is none.
  const sinceEntry = sinceByClub
    ? lookupSinceLastYear(sinceByClub, club.clubId)
    : undefined
  const since = sinceLastYearMeta(sinceEntry)
  const memberText = `${members} member${members === 1 ? '' : 's'}`
  const coached = club.coach?.status === 'active'
  return {
    id: club.clubId,
    to,
    state,
    title: club.clubName,
    // HealthLegend sits above this list, so health uses the table's own
    // cell and its shapes (#3343, ClubsTable.legendMarks.test.tsx).
    chip: <HealthStatusCell status={club.currentStatus} />,
    // Why the club has its status, as on the desktop Health cell (#3454).
    // Thriving clubs have no risk factors, so no button.
    chipAction:
      club.riskFactors.length > 0 ? (
        <HealthReasonInfo reasons={club.riskFactors} clubName={club.clubName} />
      ) : undefined,
    // Line 2 keeps the chip and DCP; the member count rides under the
    // trend sparkline with its net (#1792) — measured at 375, the count
    // beside a 60 px trend ellipsized every row by up to 60 px.
    meta: sinceLastYearPhoneMeta(sinceEntry, club.latestDcpGoals),
    // Coach flag (#1968): line 2 has no room at 375 ("· Coach" clipped to
    // "· C…", #1954), so an active coach rides line 1 after the name,
    // which ellipsizes first. Completed engagements stay desktop-only.
    badge: coached ? 'Coach' : undefined,
    // The row's trend (#1792): the same 60×16 sparkline as the desktop
    // Trend column, then "members (net)". The link's accessible name
    // already says all of it, so the visual pair is hidden from AT.
    trailing: (
      <span className="clubs-row-trend" aria-hidden="true">
        <ClubTrendSparkline club={club} />
        <span className="clubs-row-trend__net tabular-nums">
          {net ? `${members} (${net})` : members}
        </span>
      </span>
    ),
    ariaLabel: `${club.clubName} — ${getClubHealthStatusLabel(
      club.currentStatus
    )}${coached ? ', active coach' : ''}, ${memberText}${net ? `, net ${net}` : ''}, ${
      club.latestDcpGoals
    } of 10 DCP goals${since ? `; last year: ${since}` : ''}`,
  }
}
