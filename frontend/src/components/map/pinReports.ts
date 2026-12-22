/**
 * Pin colour modes read from the district reports sidecar (#1787, spec
 * §4.2): October and April dues renewals, Club Success Plan, officer list,
 * club coach and education awards per member. April renewals also read the
 * district snapshot's rows, through the club page's own `readClubDues`
 * (#3634). The meeting modes (day, how
 * members attend) live in `pinMeeting`. Part of the on-demand `pinExtended`
 * chunk.
 *
 * Absent is not zero (spec §1.3): a missing reports file, section or club row
 * is "Not available for this date" (◌), never "Not received", "No coach" or
 * "No awards yet". The coach mode reads the read-time join on `ClubTrend`
 * (`useDistrictAnalytics`, #1954), not a second parse of the section.
 */
import {
  isDuesReportCurrent,
  normalizeClubId,
  readDuesFigures,
  type DistrictReportsDataset,
} from '@taverns-red/shared-contracts'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'
import { readClubDues, type ClubDues } from '../../utils/clubDues'
import { parseVerifiedComplete } from '../../utils/clubStatusOverlay'
import {
  SUSPENDED,
  withSuspended,
  type ModeModel,
  type PinCategory,
  type PinShape,
} from './pinModes'

export type ReportsMode =
  'renew-oct' | 'renew-apr' | 'csp' | 'officers' | 'coach' | 'awards'

export const REPORTS_MODES: readonly ReportsMode[] = [
  'renew-oct',
  'renew-apr',
  'csp',
  'officers',
  'coach',
  'awards',
]

export const isReportsMode = (m: string): m is ReportsMode =>
  (REPORTS_MODES as readonly string[]).includes(m)

type RawRows = readonly Readonly<Record<string, unknown>>[]

/** The viewed date's district snapshot rows the April dues rule reads. */
export interface DuesRows {
  districtPerformance: RawRows
  divisionPerformance: RawRows
}

/** Done · partly · needs action · ineligible (spec §3.3 `compliance`), plus
 *  April's "Not yet due". Ineligible is a dark warm grey, not the
 *  spec's `#8C8A82`: that grey sits ΔE 5.8 from "done" green under deutan
 *  simulation, below the validator's 8 (`mapPalette.test.ts`). */
export const COMPLIANCE_FILLS = {
  done: '#2A8F6E',
  partly: '#E0A030',
  action: '#C93D3D',
  ineligible: '#4B4A45',
  notOpen: '#D6D3CC',
} as const

/** Spec §3.3 `coach`. */
export const COACH_FILLS = {
  active: '#882255',
  completed: '#88CCEE',
  none: '#D6D3CC',
} as const

/** Low → high (spec §3.3 `sequential5`). */
export const SEQUENTIAL5 = [
  '#DCE9F5',
  '#9ECAE1',
  '#5A9FCF',
  '#2B6FB0',
  '#0B3F7A',
] as const

/** ◌ The source does not exist for this club on the viewed date. */
export const NOT_AVAILABLE: PinCategory = {
  key: 'na',
  label: 'Not available for this date',
  fill: '#8C8A82',
  shape: 'na',
}

const cat = (
  key: string,
  label: string,
  fill: string,
  shape: PinShape
): PinCategory => ({ key, label, fill, shape })

const RENEWED = cat('renewed', 'Renewed', COMPLIANCE_FILLS.done, 'circle')
const LOW = cat('low', 'Below minimum', COMPLIANCE_FILLS.partly, 'triangle')
const MISSING = cat(
  'missing',
  'Not received',
  COMPLIANCE_FILLS.action,
  'square'
)
const INELIGIBLE = cat(
  'ineligible',
  'Ineligible',
  COMPLIANCE_FILLS.ineligible,
  'diamond'
)
const NOT_DUE = cat('notOpen', 'Not yet due', COMPLIANCE_FILLS.notOpen, 'fill0')
const SUBMITTED = cat('yes', 'Submitted', COMPLIANCE_FILLS.done, 'circle')
const NOT_SUBMITTED = cat(
  'no',
  'Not submitted',
  COMPLIANCE_FILLS.action,
  'square'
)
const OFFICERS_IN = cat('yes', 'Submitted', COMPLIANCE_FILLS.done, 'circle')
const OFFICERS_OUT = cat(
  'no',
  'Not received',
  COMPLIANCE_FILLS.action,
  'square'
)
const COACH_ACTIVE = cat('active', 'Coach active', COACH_FILLS.active, 'circle')
const COACH_DONE = cat(
  'completed',
  'Coaching complete',
  COACH_FILLS.completed,
  'diamond'
)
const NO_COACH = cat('none', 'No coach', COACH_FILLS.none, 'dot')

const AWARD_RUNGS = [
  'No awards yet',
  'Under 0.25 per member',
  '0.25 to 0.5 per member',
  '0.5 to 1 per member',
  '1 or more per member',
]
const AWARD_KEYS = ['0', 'lt025', '025-05', '05-1', '1plus']
const LEVELS: PinShape[] = ['fill0', 'fill25', 'fill50', 'fill75', 'fill100']

/** Club id (normalised) → value, from one report section's rows. */
function byClub<R, V>(
  rows: readonly R[] | undefined,
  id: (r: R) => string,
  value: (r: R, prev: V | undefined) => V
): Map<string, V> | null {
  if (!rows) return null
  const out = new Map<string, V>()
  for (const r of rows) {
    const k = normalizeClubId(id(r))
    out.set(k, value(r, out.get(k)))
  }
  return out
}

/** 1 July of the program year the viewed date falls in (its logical date). */
function programYearStart(date: string): string {
  const [y = 0, m = 0] = date.split('-').map(Number)
  return `${m >= 7 ? y : y - 1}-07-01`
}

function renewalCategory(status: string): PinCategory {
  const s = status.trim().toLowerCase()
  if (parseVerifiedComplete(status)) return RENEWED
  if (s.startsWith('low')) return LOW
  if (s.startsWith('ineligible')) return INELIGIBLE
  if (s.includes('not here')) return MISSING
  // A status TI hasn't printed before: say so rather than guess.
  return NOT_AVAILABLE
}

/** The club page's April dues states, as pins. */
const APRIL_CATEGORIES: Record<ClubDues['state'], PinCategory> = {
  verified: RENEWED,
  minimumPaid: RENEWED,
  notYetDue: NOT_DUE,
  notReceived: MISSING,
  low: LOW,
  ineligible: INELIGIBLE,
  other: NOT_AVAILABLE,
  noRecord: NOT_AVAILABLE,
  unavailable: NOT_AVAILABLE,
}

function aprilRule(
  date: string,
  reports: DistrictReportsDataset | null | undefined,
  dues: DuesRows | null | undefined
): Rule {
  const section = reports?.sections.aprilDuesRenewal
  // The first row per club, as the club page's `find` reads it.
  const records = byClub(
    section?.records,
    r => r.club,
    (r, prev: { renewalStatus: string } | undefined) => prev ?? r
  )
  const rows = (list: RawRows | undefined) =>
    byClub(
      list,
      r => String(r['Club'] ?? ''),
      (r, prev: RawRows[number] | undefined) => prev ?? r
    )
  const district = rows(dues?.districtPerformance)
  const division = rows(dues?.divisionPerformance)
  // Without renewal counts (snapshot not read, or no rows) the report alone
  // would call paid clubs "Not yet due" or "Not received": say nothing.
  const readable = Boolean(
    dues?.districtPerformance.some(
      r => readDuesFigures('april', r, null).renewals !== null
    )
  )
  const startYear = Number(programYearStart(date).slice(0, 4))
  const programYear = `${startYear}-${startYear + 1}`
  const note =
    date && !isDuesReportCurrent('april', programYear, date)
      ? `Not yet due: April dues are due April 1, ${startYear + 1}.`
      : undefined
  return {
    title: 'April renewals',
    kind: 'status',
    categories: [RENEWED, LOW, MISSING, INELIGIBLE, NOT_DUE],
    pick: c => {
      if (!readable) return NOT_AVAILABLE
      const club = normalizeClubId(c.clubId)
      const { state } = readClubDues({
        season: 'april',
        section,
        record: records?.get(club),
        districtRecord: district?.get(club) ?? null,
        divisionRecord: division?.get(club) ?? null,
        programYear,
        snapshotDate: date,
      })
      return APRIL_CATEGORIES[state]
    },
    exceptionKey: 'missing',
    ...(note ? { note } : {}),
    available: readable,
  }
}

const NOT_SUBMITTED_RE = /^\s*not\s+submitted\s*$/i

interface Rule {
  title: string
  categories: PinCategory[]
  kind: ModeModel['kind']
  pick(c: ClubTrend): PinCategory
  exceptionKey?: string
  note?: string
  /** False when the mode's source is missing for the whole date. */
  available: boolean
}

function rule(
  mode: ReportsMode,
  date: string,
  reports: DistrictReportsDataset | null | undefined,
  dues: DuesRows | null | undefined
): Rule {
  const id = (c: ClubTrend) => normalizeClubId(c.clubId)
  const sections = reports?.sections
  if (mode === 'renew-apr') return aprilRule(date, reports, dues)
  if (mode === 'renew-oct') {
    const rows = byClub(
      sections?.octoberDuesRenewal?.records,
      r => r.club,
      r => r.renewalStatus
    )
    return {
      title: 'October renewals',
      kind: 'status',
      categories: [RENEWED, LOW, MISSING, INELIGIBLE],
      pick: c => {
        const s = rows?.get(id(c))
        return s === undefined ? NOT_AVAILABLE : renewalCategory(s)
      },
      exceptionKey: 'missing',
      available: rows !== null,
    }
  }
  if (mode === 'csp') {
    const rows = byClub(
      sections?.clubSuccessPlan?.records,
      r => r.clubNumber,
      r => r.submissionDate
    )
    return {
      title: 'Club Success Plan',
      kind: 'status',
      categories: [SUBMITTED, NOT_SUBMITTED],
      // The report wins over the CSV flag (spec §4.2: club 6871192).
      pick: c => {
        const d = rows?.get(id(c))
        if (d !== undefined && d.trim())
          return NOT_SUBMITTED_RE.test(d) ? NOT_SUBMITTED : SUBMITTED
        if (c.cspSubmitted === undefined) return NOT_AVAILABLE
        return c.cspSubmitted ? SUBMITTED : NOT_SUBMITTED
      },
      exceptionKey: 'no',
      available: true,
    }
  }
  if (mode === 'officers') {
    const rows = byClub(
      sections?.officerList?.records,
      r => r.club,
      r => r.officerListSubmitted
    )
    return {
      title: 'Officer list',
      kind: 'status',
      categories: [OFFICERS_IN, OFFICERS_OUT],
      pick: c => {
        const v = rows?.get(id(c))
        return v === undefined ? NOT_AVAILABLE : v ? OFFICERS_IN : OFFICERS_OUT
      },
      exceptionKey: 'no',
      available: rows !== null,
    }
  }
  if (mode === 'coach') {
    // "No coach" needs the section present: absent from it is a fact,
    // absent with it is unknown.
    const present = Boolean(sections?.coaches)
    return {
      title: 'Club coach',
      kind: 'status',
      categories: [COACH_ACTIVE, COACH_DONE, NO_COACH],
      pick: c =>
        c.coach?.status === 'active'
          ? COACH_ACTIVE
          : c.coach?.status === 'completed'
            ? COACH_DONE
            : present
              ? NO_COACH
              : NOT_AVAILABLE,
      exceptionKey: 'active',
      available: present,
    }
  }
  // Awards per member.
  const totals = byClub<{ club: string; achievementCount: number }, number>(
    sections?.educationAchievements?.records,
    r => r.club,
    (r, prev) => (prev ?? 0) + r.achievementCount
  )
  const rungs = AWARD_KEYS.map((key, i) =>
    cat(key, AWARD_RUNGS[i]!, SEQUENTIAL5[i]!, LEVELS[i]!)
  )
  return {
    title: 'Education awards per member (PYTD)',
    kind: 'ordinal',
    categories: rungs,
    pick: c => {
      const n = c.membershipTrend[c.membershipTrend.length - 1]?.count
      if (!totals || !n) return NOT_AVAILABLE
      const r = (totals.get(id(c)) ?? 0) / n
      const i = r === 0 ? 0 : r < 0.25 ? 1 : r < 0.5 ? 2 : r < 1 ? 3 : 4
      return rungs[i]!
    },
    note: 'Every award counts, Pathways and legacy (TI education ledger).',
    available: totals !== null,
  }
}

/** `date` is the viewed snapshot date, `reports` its sidecar and `dues` its
 *  district snapshot rows, all passed down by the page (R3). */
export function reportsModel(
  mode: ReportsMode,
  date: string,
  reports: DistrictReportsDataset | null | undefined,
  dues?: DuesRows | null
): ModeModel {
  const r = rule(mode, date, reports, dues)
  const note = r.available
    ? r.note
    : `${r.title} is not available for ${date || 'this date'}.`
  return {
    mode,
    title: r.title,
    kind: r.kind,
    categories: [...r.categories, NOT_AVAILABLE, SUSPENDED],
    categoryOf: withSuspended(r.pick),
    isDashed: () => false,
    facet: { param: mode, valueOf: c => c.key },
    ...(r.exceptionKey ? { exceptionKey: r.exceptionKey } : {}),
    ...(note ? { note } : {}),
  }
}
