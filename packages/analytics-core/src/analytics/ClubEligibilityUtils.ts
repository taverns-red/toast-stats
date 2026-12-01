/**
 * Club Eligibility Utility Functions
 *
 * Single source of truth for club eligibility calculations used across
 * ClubHealthAnalyticsModule, DistinguishedClubAnalyticsModule, and
 * AreaDivisionRecognitionModule.
 *
 * These functions were extracted to eliminate duplication and fix Bug 1:
 * inconsistent 'Presidents' vs 'President' return values.
 *
 * Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 5.3, 5.4, 5.5
 */

import type { ClubStatistics } from '../interfaces.js'
import type { ClubHealthStatus, DistinguishedLevel } from '../types.js'
import { getDCPCheckpoint } from './AnalyticsUtils.js'

/**
 * Scalar inputs for club-health classification.
 *
 * Value-based (not tied to ClubStatistics) so both transformed club data
 * and raw scraped CSV records can be classified by the same rule.
 */
export interface ClubHealthClassificationInput {
  /** Current active membership count */
  membership: number
  /** Net membership growth since July (membership - base) */
  netGrowth: number
  /** DCP goals achieved to date */
  dcpGoals: number
  /** Normalized CSP submission status (pre-2025 data → true) */
  cspSubmitted: boolean
}

/**
 * Classification verdict with the per-requirement breakdown, so callers
 * can build risk-factor messages without re-deriving the predicates.
 */
export interface ClubHealthClassification {
  status: ClubHealthStatus
  requiredDcpCheckpoint: number
  membershipRequirementMet: boolean
  dcpCheckpointMet: boolean
  cspRequirementMet: boolean
  /** True when membership is under INTERVENTION_MEMBERSHIP_FLOOR (#3446) */
  belowMembershipFloor: boolean
}

/**
 * Toast Stats' own overlay, not a TI rule (Ron's decision, 2026-11-30, #3446):
 * a club with fewer than this many members is Intervention required, whatever
 * its net growth. Above the floor, the older rule still applies: fewer than 12
 * members AND net growth under 3.
 */
export const INTERVENTION_MEMBERSHIP_FLOOR = 8

/**
 * Classify a club's health per the §5 monthly-checkpoint system.
 *
 * Single source of truth (#1120) — ClubHealthAnalyticsModule.assessClubHealth
 * and TimeSeriesDataPointBuilder.calculateClubHealthCounts must both
 * delegate here so dashboard and time-series counts cannot drift.
 *
 * @param input - Scalar club metrics (see ClubHealthClassificationInput)
 * @param month - Calendar month (1-12) of the snapshot date
 * @returns Classification with per-requirement breakdown
 */
export function classifyClubHealth(
  input: ClubHealthClassificationInput,
  month: number
): ClubHealthClassification {
  const { membership, netGrowth, dcpGoals, cspSubmitted } = input
  const requiredDcpCheckpoint = getDCPCheckpoint(month)

  // Membership requirement: >= 20 members OR net growth >= 3
  const membershipRequirementMet = membership >= 20 || netGrowth >= 3
  // DCP checkpoint requirement varies by month (§5.3)
  const dcpCheckpointMet = dcpGoals >= requiredDcpCheckpoint
  const cspRequirementMet = cspSubmitted

  // Intervention override: under the 8-member floor (#3446), or
  // membership < 12 AND net growth < 3
  const belowMembershipFloor = membership < INTERVENTION_MEMBERSHIP_FLOOR
  let status: ClubHealthStatus
  if (belowMembershipFloor || (membership < 12 && netGrowth < 3)) {
    status = 'intervention-required'
  } else if (
    membershipRequirementMet &&
    dcpCheckpointMet &&
    cspRequirementMet
  ) {
    status = 'thriving'
  } else {
    status = 'vulnerable'
  }

  return {
    status,
    requiredDcpCheckpoint,
    membershipRequirementMet,
    dcpCheckpointMet,
    cspRequirementMet,
    belowMembershipFloor,
  }
}

/**
 * Distinguished-status letter codes as they appear in live dashboard
 * CSVs' 'Club Distinguished Status' column:
 * D = Distinguished, S = Select, P = President's, M = Smedley.
 */
export const DISTINGUISHED_STATUS_CODES = ['D', 'S', 'P', 'M'] as const

/**
 * Check whether a raw 'Club Distinguished Status' value is a live
 * single-letter distinguished code (case-insensitive).
 *
 * @param value - Raw status value, already trimmed
 * @returns True for 'D' | 'S' | 'P' | 'M' (any case)
 */
export function isDistinguishedStatusCode(value: string): boolean {
  return (DISTINGUISHED_STATUS_CODES as readonly string[]).includes(
    value.toUpperCase()
  )
}

/**
 * Distinguished tier letter code: D | S | P | M.
 */
export type DistinguishedTierCode = (typeof DISTINGUISHED_STATUS_CODES)[number]

/**
 * Classifies a 'Club Distinguished Status' value into its DCP tier (#1124).
 *
 * Live dashboard CSVs use letter codes: D (Distinguished), S (Select),
 * P (President's), M (Smedley). Historical CSVs spelled the tier out
 * ('Select Distinguished', "President's Distinguished", ...).
 *
 * @param value - Verbatim distinguished status (may be undefined)
 * @returns The tier code, or null when the club is not distinguished
 */
export function classifyDistinguishedTier(
  value: string | undefined
): DistinguishedTierCode | null {
  if (!value) return null

  const code = value.trim().toUpperCase()
  if ((DISTINGUISHED_STATUS_CODES as readonly string[]).includes(code)) {
    return code as DistinguishedTierCode
  }

  const words = value.toLowerCase()
  if (!words.includes('distinguished')) return null
  if (words.includes('not distinguished')) return null
  if (words.includes('smedley')) return 'M'
  if (words.includes('president')) return 'P'
  if (words.includes('select')) return 'S'
  return 'D'
}

/** Header names a club-performance CSV may use for the CSP cell, in lookup order. */
const CSP_COLUMN_KEYS = [
  'CSP',
  'Club Success Plan',
  'CSP Submitted',
  'Club Success Plan Submitted',
] as const

/**
 * Affirmative CSP cell spellings: the union of what the three former parsers
 * (DataTransformer, getCSPStatusFromRecord, the frontend's division builder)
 * accepted. TI's export uses `Y`; the rest are kept so no reader regresses.
 */
const CSP_SUBMITTED_VALUES: ReadonlySet<string> = new Set([
  'y',
  'yes',
  'true',
  '1',
  'submitted',
])

/**
 * Read the CSP (Club Success Plan) cell of a raw club-performance record.
 * This is the ONE parser for that cell (#2327): DataTransformer stores its
 * result as `ClubStatistics.cspSubmitted`, and `getCSPStatusFromRecord` reads
 * it straight from the raw record, so the two can never disagree.
 *
 * TI rule (Distinguished Club Program, Item 1111, Rev. 06/2026, p. 5): a club
 * must submit its Club Success Plan to qualify for any Distinguished level.
 * Only an affirmative cell counts as submitted (`CSP_SUBMITTED_VALUES`, any
 * case or padding); `N`, a blank cell, or anything else is not submitted.
 *
 * Observed data (2026-10-28, single-object reads of 42 club-performance CSVs
 * from 2025-08-05 to 2026-10-27 across eight large districts): the cell is
 * only ever `Y` or `N`. The blank-cell branch is defensive, not observed.
 *
 * @returns `undefined` when the record has no CSP value (pre-2025-26 exports
 *   have no CSP column), otherwise whether the plan was submitted
 */
export function readCSPCell(
  record: Readonly<Record<string, unknown>>
): boolean | undefined {
  for (const key of CSP_COLUMN_KEYS) {
    const value = record[key]
    if (value === undefined || value === null) continue
    const normalized = String(value).toLowerCase().trim()
    return CSP_SUBMITTED_VALUES.has(normalized)
  }
  return undefined
}

/**
 * Parse CSP (Club Success Plan) submission status from a raw scraped
 * record (string-form twin of getCSPStatus, which reads the normalized
 * boolean on ClubStatistics). The cell rule itself lives in `readCSPCell`.
 *
 * Historical compatibility: when the field is absent (pre-2025-2026
 * CSVs), CSP is treated as submitted — it was not a requirement then.
 *
 * @param record - Raw club record with dynamic CSV columns
 * @returns True when the column is absent or the cell is affirmative
 */
export function getCSPStatusFromRecord(
  record: Record<string, string | number | null | undefined>
): boolean {
  return readCSPCell(record) ?? true
}

/**
 * Calculate net growth for a club.
 *
 * Net growth = Active Members - Membership Base
 * Handles missing or zero membershipBase gracefully (defaults to 0).
 *
 * Requirements: 2.1, 2.2
 *
 * @param club - Club statistics data
 * @returns Net growth value (can be negative if membership declined)
 */
export function calculateNetGrowth(club: ClubStatistics): number {
  const currentMembers = club.membershipCount
  const membershipBase = club.membershipBase ?? 0
  return currentMembers - membershipBase
}

// ========== Per-program-year club recognition ruleset (#1406) ==========

/**
 * One rung of the Distinguished Club Program ladder.
 *
 * `netGrowthAlternative` is the net-membership-growth figure that
 * substitutes for the absolute member minimum on the two lower rungs.
 * The top two rungs have no alternative — membership is absolute there.
 */
export interface ClubTierThreshold {
  level: Exclude<DistinguishedLevel, 'NotDistinguished'>
  dcpGoals: number
  members: number
  netGrowthAlternative?: number
}

/**
 * The DCP ladder from PY 2025-2026 onward (current): five rungs, with
 * Smedley Distinguished at the top (§3.2).
 */
const CLUB_TIERS_2025: readonly ClubTierThreshold[] = [
  { level: 'Smedley', dcpGoals: 10, members: 25 },
  { level: 'President', dcpGoals: 9, members: 20 },
  { level: 'Select', dcpGoals: 7, members: 20, netGrowthAlternative: 5 },
  { level: 'Distinguished', dcpGoals: 5, members: 20, netGrowthAlternative: 3 },
]

/**
 * Before PY 2025-2026: four rungs. President's Distinguished was the top
 * of the club ladder — a club with all 10 goals and 25 members earned
 * President's, because Smedley did not exist at club level yet.
 *
 * Derived from the current ladder rather than restated, so the shared
 * rungs (which TI has not moved) cannot drift between the two eras.
 */
const CLUB_TIERS_PRE_2025: readonly ClubTierThreshold[] =
  CLUB_TIERS_2025.filter(tier => tier.level !== 'Smedley')

/**
 * Resolve the club recognition ladder for a program year ("YYYY-YYYY").
 *
 * Sibling of the district side's `rulesetForProgramYear` (#1116 item 5)
 * in `DistinguishedDistrictCalculator`: unknown or missing input falls
 * back to the current rules, which is the behaviour every caller had
 * before this function existed.
 *
 * Only one club-level boundary is encoded, because only one is
 * researched: Smedley Distinguished was added as a club tier for
 * 2025-2026 (#329). The four rungs below it are unchanged across every
 * program year Toast Stats holds.
 */
export function clubTiersForProgramYear(
  programYear?: string
): readonly ClubTierThreshold[] {
  if (!programYear) return CLUB_TIERS_2025
  const startYear = Number.parseInt(programYear.slice(0, 4), 10)
  if (Number.isNaN(startYear)) return CLUB_TIERS_2025
  return startYear >= 2025 ? CLUB_TIERS_2025 : CLUB_TIERS_PRE_2025
}

/**
 * Whether the club Smedley Distinguished rung existed in a program year.
 *
 * Exported so surfaces that present the ladder itself — a tier legend, a
 * "gap to the next tier" projection — can hide a rung that was not
 * reachable, rather than each re-deriving the boundary year.
 *
 * @param programYear - "YYYY-YYYY"; omitted → current rules
 */
export function isClubSmedleyAvailable(programYear?: string): boolean {
  return clubTiersForProgramYear(programYear).some(t => t.level === 'Smedley')
}

/**
 * Determine the distinguished level for a club based on DCP goals,
 * membership, and net growth.
 *
 * Per Toastmasters Distinguished Club Program (§3.2), from 2025-2026:
 * - Smedley Distinguished:     10 goals + 25 members
 * - President's Distinguished:  9 goals + 20 members
 * - Select Distinguished:       7 goals + (20 members OR net growth >= 5)
 * - Distinguished:              5 goals + (20 members OR net growth >= 3)
 *
 * Before 2025-2026 the Smedley rung did not exist and President's was the
 * top of the ladder (#1406) — pass `programYear` so a historical club is
 * classified under the rules that applied to it.
 *
 * Returns the HIGHEST applicable level. Rungs are evaluated top-down
 * so the most restrictive is checked first.
 *
 * Returns values matching the DistinguishedLevel type:
 * 'Smedley' | 'President' | 'Select' | 'Distinguished' | 'NotDistinguished'
 *
 * NOTE: The canonical return value for President's Distinguished is 'President'
 * (without trailing 's') to match the DistinguishedLevel type union.
 *
 * @param dcpGoals - Number of DCP goals achieved
 * @param membership - Current membership count
 * @param netGrowth - Net membership growth (current - base)
 * @param programYear - Program year the data belongs to ("YYYY-YYYY").
 *   Omitted → current rules, matching pre-#1406 behaviour.
 * @returns Distinguished level classification
 */
export function determineDistinguishedLevel(
  dcpGoals: number,
  membership: number,
  netGrowth: number,
  programYear?: string
): DistinguishedLevel {
  for (const tier of clubTiersForProgramYear(programYear)) {
    if (dcpGoals < tier.dcpGoals) continue
    const membershipMet =
      membership >= tier.members ||
      (tier.netGrowthAlternative !== undefined &&
        netGrowth >= tier.netGrowthAlternative)
    if (membershipMet) return tier.level
  }

  return 'NotDistinguished'
}

/**
 * Get CSP (Club Success Plan) submission status from club data.
 *
 * CSP data availability by program year:
 * - 2025-2026 and later: CSP field is present in CSV data → cspSubmitted is boolean
 * - Prior to 2025-2026: CSP column did not exist → cspSubmitted is undefined
 *
 * When cspSubmitted is undefined (pre-2025 data), we assume CSP was submitted
 * for backward compatibility — CSP was not a requirement before 2025-2026.
 *
 * The parameter is widened to the structural `{ cspSubmitted?: boolean }`
 * (the only field this rule reads) so frontend models that carry the same
 * normalized boolean — e.g. `ClubTrend` (#1139) — can source the gate from
 * this single shared rule instead of forking a local copy (lessons 61/76).
 * Every `ClubStatistics` still satisfies it, so existing callers are
 * unaffected.
 *
 * @param club - Any object carrying the normalized `cspSubmitted` boolean
 * @returns true if CSP is submitted or field is absent (historical data), false otherwise
 */
export function getCSPStatus(
  club: Pick<ClubStatistics, 'cspSubmitted'>
): boolean {
  // If cspSubmitted is undefined, this is pre-2025 data — assume submitted
  return club.cspSubmitted ?? true
}

/**
 * First program year in which a submitted Club Success Plan became a
 * prerequisite for ANY club Distinguished level (#1555).
 */
export const CSP_REQUIRED_FROM_PROGRAM_YEAR = '2025-2026'

/**
 * Was a Club Success Plan required in this program year?
 *
 * The per-club `cspSubmitted` boolean cannot answer this: pre-2025-26 data has
 * no CSP column and `getCSPStatus` normalises the absent field to `true`, so
 * "submitted" and "not tracked that year" are indistinguishable from the club
 * row alone. Presentation surfaces that say "N of M clubs have not submitted"
 * must gate on the program year the page owns (R3) and render nothing when
 * this returns false — never "all submitted" for a year with no requirement.
 *
 * @param programYear - "YYYY-YYYY" label. Omitted → current rules (`true`),
 *   mirroring how `getConfirmedDistinguishedLevel` treats an omitted year.
 *   The label format is fixed-width, so a lexical compare is exact.
 */
export function isCspRequired(programYear?: string): boolean {
  if (programYear === undefined) return true
  return programYear >= CSP_REQUIRED_FROM_PROGRAM_YEAR
}

/** The only club field the Club Success Plan due-date rule reads. */
export interface CspDueDateInput {
  /** Charter date (`YYYY-MM-DD`), from Find-A-Club enrichment. Absent → existing club. */
  charterDate?: string | undefined
}

/** Days a newly chartered club has to file its Club Success Plan (DCP p. 11). */
const CSP_NEW_CHARTER_GRACE_DAYS = 90

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** `YYYY-MM-DD` plus N calendar days, computed in UTC so no DST hour can shift the day. */
function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/**
 * When a club's Club Success Plan is due in a program year (#1565), per the
 * Distinguished Club Program (Item 1111, Rev. 06/2026, pp. 5 and 11):
 *
 * | Club                    | CSP due                | If not filed by then                    |
 * | ----------------------- | ---------------------- | --------------------------------------- |
 * | Existing                | 30 September           | Cannot earn Distinguished this year     |
 * | Chartered in-year       | charter date + 90 days | Cannot earn Distinguished this year     |
 * | Chartered after 1 April | n/a                    | Automatic credit — treated as submitted |
 *
 * "Existing" is any club chartered before the program year began (1 July),
 * including one that earned automatic credit the year before. A missing or
 * unparseable charter date is read as existing: the common case by far, and
 * the stricter of the two dates a club could be held to.
 *
 * Sits beside `isCspRequired` (the year gate) so every surface sources the
 * deadline from one rule (lessons 61/76). Callers gate on `isCspRequired`
 * first — this function does not, so a pre-2025-26 year still yields a date.
 *
 * @param club - Any object carrying the club's `charterDate`
 * @param programYear - "YYYY-YYYY", owned by the caller (R3)
 * @returns The due date (`YYYY-MM-DD`), or `null` for automatic credit
 */
export function cspDueDate(
  club: CspDueDateInput,
  programYear: string
): string | null {
  const startYear = Number.parseInt(programYear.slice(0, 4), 10)
  const standardDueDate = `${startYear}-09-30`

  const charterDate = club.charterDate
  if (!charterDate || !ISO_DATE.test(charterDate)) return standardDueDate

  const programYearStart = `${startYear}-07-01`
  if (charterDate < programYearStart) return standardDueDate

  // "Clubs that charter after April 1 will automatically receive credit" —
  // strictly after, so 1 April itself is in-year (+90 days = 30 June).
  const autoCreditFrom = `${startYear + 1}-04-02`
  if (charterDate >= autoCreditFrom) return null

  return addDaysIso(charterDate, CSP_NEW_CHARTER_GRACE_DAYS)
}

/**
 * Is a Club Success Plan late as of a date? Late means the day AFTER the due
 * date onward — on the due date itself the plan can still be filed.
 *
 * Both arguments are `YYYY-MM-DD`, so the compare is lexical and the answer
 * depends only on the pinned date the caller passes — never the wall clock
 * (R3): a historical snapshot renders the wording that was true on its date.
 */
export function isCspOverdue(dueDate: string, asOfDate: string): boolean {
  return asOfDate > dueDate
}

/**
 * Determines if a Distinguished club's status is provisional (unconfirmed
 * by April renewals) or confirmed.
 *
 * Before April data arrives, membership count includes members who may not
 * renew. Only `aprilRenewals` are confirmed to stay. After April (dataMonth
 * >= 4), currentMemberCount reflects reality and is authoritative.
 *
 * Program year runs July–June, so months 4–6 (Apr–Jun) are "post-April"
 * and months 7–12, 1–3 (Jul–Mar) are "pre-April".
 *
 * @param distinguishedLevel - The club's computed Distinguished level
 * @param aprilRenewals - Number of members who paid April dues
 * @param membershipBase - Membership base from start of program year
 * @param dataMonth - Month of the data (1–12), from CSV footer or snapshot date
 * @returns true if Distinguished status is provisional (pre-April, unconfirmed)
 */
export function isDistinguishedProvisional(
  distinguishedLevel: DistinguishedLevel,
  aprilRenewals: number,
  membershipBase: number,
  dataMonth: number
): boolean {
  if (distinguishedLevel === 'NotDistinguished') return false

  // Post-April data (Apr=4, May=5, Jun=6): membership count is confirmed
  if (distinguishedMembershipBasis(dataMonth) === 'active-members') return false

  // Pre-April (Jul=7 through Mar=3): check if aprilRenewals alone qualify
  // Each level has different membership requirements (#296)
  const confirmedNetGrowth = aprilRenewals - membershipBase
  let qualifiesOnConfirmed: boolean
  switch (distinguishedLevel) {
    case 'Smedley':
      qualifiesOnConfirmed = aprilRenewals >= 25
      break
    case 'President':
      qualifiesOnConfirmed = aprilRenewals >= 20
      break
    case 'Select':
      qualifiesOnConfirmed = aprilRenewals >= 20 || confirmedNetGrowth >= 5
      break
    case 'Distinguished':
      qualifiesOnConfirmed = aprilRenewals >= 20 || confirmedNetGrowth >= 3
      break
    default:
      qualifiesOnConfirmed = false
  }

  return !qualifiesOnConfirmed
}

/**
 * Compute the highest Distinguished level a club would achieve using
 * only confirmed April renewals as the membership count.
 *
 * This is the "fallback" level — what the club can confirm today vs.
 * the aspirational level based on current (unconfirmed) membership.
 *
 * @param dcpGoals - Number of DCP goals achieved
 * @param aprilRenewals - Number of members who paid April dues
 * @param membershipBase - Membership base from start of program year
 * @param programYear - Program year the data belongs to ("YYYY-YYYY"),
 *   so a pre-2025-26 club is not confirmed at a rung that did not exist
 *   (#1406). Omitted → current rules.
 * @returns The highest Distinguished level achievable with confirmed renewals
 */
export function getConfirmedDistinguishedLevel(
  dcpGoals: number,
  aprilRenewals: number,
  membershipBase: number,
  programYear?: string
): DistinguishedLevel {
  const confirmedNetGrowth = aprilRenewals - membershipBase
  return determineDistinguishedLevel(
    dcpGoals,
    aprilRenewals,
    confirmedNetGrowth,
    programYear
  )
}

/**
 * Which membership figure the Distinguished ladder is read against for a
 * data month (#1556 ruling R-A).
 *
 * Before April dues land, "Active Members" still counts members who may not
 * renew, so only the confirmed April renewals are trusted (data months
 * Jul–Mar). From April the active count is real (Apr–Jun). Same boundary
 * `isDistinguishedProvisional` draws; stated once here so the two cannot
 * drift.
 */
export type DistinguishedMembershipBasis =
  'confirmed-renewals' | 'active-members'

export function distinguishedMembershipBasis(
  dataMonth: number
): DistinguishedMembershipBasis {
  return dataMonth >= 4 && dataMonth <= 6
    ? 'active-members'
    : 'confirmed-renewals'
}

/** The fields the snapshot-basis rule reads — every `ClubStatistics` has them. */
export type DistinguishedLevelAtSnapshotInput = Pick<
  ClubStatistics,
  | 'dcpGoals'
  | 'membershipCount'
  | 'membershipBase'
  | 'aprilRenewals'
  | 'cspSubmitted'
>

/**
 * The Distinguished level a club holds AT a snapshot date, under the
 * membership basis that applies to that date's data month (#1556 R-A):
 *
 * | Data month | Function                          | Membership input  |
 * | ---------- | --------------------------------- | ----------------- |
 * | Jul–Mar    | `getConfirmedDistinguishedLevel`  | `aprilRenewals`   |
 * | Apr–Jun    | `determineDistinguishedLevel`     | `membershipCount` |
 *
 * Composes the existing ladder — it adds no second copy of the tier table
 * (lessons 61/76) — and layers the same CSP gate `getCSPStatus` gives every
 * other caller. The program year is REQUIRED so the Smedley rung is absent
 * where it did not exist (#1406), and threaded rather than re-derived per
 * call site (#1284).
 *
 * This is the signal the worldwide club race records crossings on. It is
 * deliberately stricter than the per-district `distinguishedLevel` published
 * on `ClubTrend` before April, which reads active members and flags the
 * unconfirmed cases via `isProvisionallyDistinguished`.
 *
 * @param club - The club's goals, membership, base, renewals and CSP flag
 * @param snapshotDate - The snapshot date (YYYY-MM-DD) whose data month picks the basis
 * @param programYear - Program year the snapshot belongs to ("YYYY-YYYY")
 */
export function determineDistinguishedLevelAtSnapshot(
  club: DistinguishedLevelAtSnapshotInput,
  snapshotDate: string,
  programYear: string
): DistinguishedLevel {
  if (!getCSPStatus(club)) return 'NotDistinguished'

  const dataMonth = Number.parseInt(snapshotDate.slice(5, 7), 10)
  if (distinguishedMembershipBasis(dataMonth) === 'confirmed-renewals') {
    return getConfirmedDistinguishedLevel(
      club.dcpGoals,
      club.aprilRenewals,
      club.membershipBase,
      programYear
    )
  }
  return determineDistinguishedLevel(
    club.dcpGoals,
    club.membershipCount,
    club.membershipCount - club.membershipBase,
    programYear
  )
}
