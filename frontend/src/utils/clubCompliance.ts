import {
  clubIdsMatch,
  DUES_PAID_MINIMUM,
  isDuesReportCurrent,
  isDuesVerificationInPeriod,
  readClubVisitAward,
  usDateToIso,
  type DistrictReportsDataset,
} from '@taverns-red/shared-contracts'
import { readClubDues } from './clubDues'
import {
  cspDueDate,
  getOfficerTrainingRounds,
  isCspOverdue,
  officersTrainedInRound,
  OFFICER_TRAINING_DCP_THRESHOLD,
  OFFICER_TRAINING_MAX_OFFICERS,
  OFFICER_TRAINING_ROUND_COLUMNS,
} from '@taverns-red/analytics-core'
import { formatDisplayDate, formatShortDate } from './dateFormatting'
import { formatCspDueDate } from './cspDeadlines'

/**
 * #1790 — the club page's Compliance panel: officer list, October and
 * April dues, Club Success Plan (with its #1565 due date), round 1/2 club
 * visits, round 1/2 officer training (#3449), and the coach. Every row states its source and that source's
 * as-of date. A row whose source is absent for the viewed date says "Not
 * available for this date" rather than guessing.
 *
 * Nothing reads a clock: program year and snapshot date are the page's (R3),
 * so a pinned historical date renders what was true on that date.
 */
export type ComplianceState = 'ok' | 'warn' | 'bad' | 'neutral' | 'unknown'

export interface ComplianceRow {
  key: string
  label: string
  state: ComplianceState
  value: string
  /** "<report> · <as-of>", or '' when unavailable. */
  source: string
}

export interface ComplianceInput {
  reports: DistrictReportsDataset | null | undefined
  clubId: string
  /** The club's raw `divisionPerformance` row from the dashboard snapshot. */
  divisionRecord: Record<string, string | number | null> | null
  /** The club's raw `districtPerformance` row from the same snapshot. */
  districtRecord: Record<string, string | number | null> | null
  /** The club's raw `clubPerformance` row from the same snapshot (#3449). */
  clubRecord: Record<string, string | number | null> | null
  charterDate: string | undefined
  /** "YYYY-YYYY", from the page's controls (R3). */
  programYear: string
  /** "YYYY-MM-DD", the page's pinned snapshot date (R3). */
  snapshotDate: string
}

export interface ClubCoachSummary {
  status: 'active' | 'awarded' | 'none'
  label: string
  source: string
}

const UNAVAILABLE = 'Not available for this date'

function source(
  name: string,
  section: { sources: { asOf: string }[] } | undefined
): string {
  const asOf = section?.sources[0]?.asOf ?? ''
  return asOf ? `${name} · ${asOf}` : name
}

function unavailable(key: string, label: string): ComplianceRow {
  return { key, label, state: 'unknown', value: UNAVAILABLE, source: '' }
}

function officerListRow(input: ComplianceInput): ComplianceRow {
  const key = 'officerList'
  const label = 'Officer list'
  const section = input.reports?.sections.officerList
  if (!section) return unavailable(key, label)
  const src = source('Officer list report', section)
  const rec = section.records.find(r => clubIdsMatch(r.club, input.clubId))
  if (!rec)
    return { key, label, state: 'neutral', value: 'No record', source: src }
  const iso = usDateToIso(rec.listStatus)
  if (/^received/i.test(rec.listStatus) && iso) {
    return {
      key,
      label,
      state: 'ok',
      value: `Received ${formatDisplayDate(iso)}`,
      source: src,
    }
  }
  if (/not here/i.test(rec.listStatus)) {
    return { key, label, state: 'warn', value: 'Not received', source: src }
  }
  return { key, label, state: 'neutral', value: rec.listStatus, source: src }
}

/**
 * Dues, read with `readClubDues` (the shared rule the district map's pins and
 * the pipeline's region/world rollups use, #2012, #3634). The source line names whichever
 * report gave the answer. A tick or "not yet due" can come from the dashboard
 * alone; anything the dues report decides needs the report.
 */
function duesRow(
  input: ComplianceInput,
  season: 'october' | 'april'
): ComplianceRow {
  const key = season === 'october' ? 'octoberDues' : 'aprilDues'
  const label = season === 'october' ? 'October dues' : 'April dues'
  const section =
    season === 'october'
      ? input.reports?.sections.octoberDuesRenewal
      : input.reports?.sections.aprilDuesRenewal
  const { state, figures, status } = readClubDues({
    season,
    section,
    record: section?.records.find(r => clubIdsMatch(r.club, input.clubId)),
    districtRecord: input.districtRecord,
    divisionRecord: input.divisionRecord,
    programYear: input.programYear,
    snapshotDate: input.snapshotDate,
  })
  const reportSource = source('Dues renewal report', section)
  const dashboard = (name: string) =>
    `${name} · ${formatDisplayDate(input.snapshotDate)}`
  const row = (
    rowState: ComplianceState,
    value: string,
    src = reportSource
  ): ComplianceRow => ({ key, label, state: rowState, value, source: src })

  if (state === 'verified') {
    if (
      isDuesReportCurrent(season, input.programYear, input.snapshotDate) &&
      isDuesVerificationInPeriod(status, season, input.programYear)
    ) {
      return row(
        'ok',
        `Verified ${formatDisplayDate(usDateToIso(status) as string)}`
      )
    }
    return row('ok', 'Verified', dashboard('Division performance report'))
  }
  const countSource = dashboard('District performance report')
  if (state === 'minimumPaid') {
    return row(
      'ok',
      `${figures.renewals} paid, meets the minimum of ${DUES_PAID_MINIMUM}`,
      countSource
    )
  }
  if (state === 'notYetDue') {
    const startYear = Number.parseInt(input.programYear.slice(0, 4), 10)
    const due =
      season === 'october' ? `October ${startYear}` : `April ${startYear + 1}`
    if (figures.renewals !== null) {
      return row(
        'neutral',
        `Not yet due (${due}) · ${figures.renewals} paid so far`,
        countSource
      )
    }
    return row('neutral', `Not yet due (${due})`)
  }

  if (state === 'unavailable') return unavailable(key, label)
  if (state === 'noRecord') return row('neutral', 'No record')
  switch (state) {
    case 'notReceived':
      return row('warn', 'Not received')
    case 'ineligible':
      return row('bad', 'Minimum not yet met (ineligible)')
    case 'low':
      return row('warn', 'Minimum not yet met')
    default:
      return row('neutral', status)
  }
}

function cspRow(input: ComplianceInput): ComplianceRow {
  const key = 'csp'
  const label = 'Club Success Plan'
  const section = input.reports?.sections.clubSuccessPlan
  if (!section) return unavailable(key, label)
  const src = source('Club Success Plan report', section)
  const rec = section.records.find(r =>
    clubIdsMatch(r.clubNumber, input.clubId)
  )
  if (!rec)
    return { key, label, state: 'neutral', value: 'No record', source: src }

  if (!/not submitted/i.test(rec.submissionDate) && rec.submissionDate.trim()) {
    return {
      key,
      label,
      state: 'ok',
      value: `Submitted ${rec.submissionDate.trim()}`,
      source: src,
    }
  }
  const due = cspDueDate({ charterDate: input.charterDate }, input.programYear)
  if (due === null) {
    return { key, label, state: 'ok', value: 'Automatic credit', source: src }
  }
  return isCspOverdue(due, input.snapshotDate)
    ? {
        key,
        label,
        state: 'bad',
        value: `Not submitted — deadline ${formatCspDueDate(due)} passed`,
        source: src,
      }
    : {
        key,
        label,
        state: 'warn',
        value: `Not submitted — due ${formatCspDueDate(due)}`,
        source: src,
      }
}

/** R1 → `Nov Visit award`; R2 → `May Visit award` (or the lowercase variant, #268). */
function visitRow(input: ComplianceInput, round: 1 | 2): ComplianceRow {
  const key = `visitR${round}`
  const label = `Round ${round} club visit`
  const rec = input.divisionRecord
  if (!rec) return unavailable(key, label)
  const visited = readClubVisitAward(rec, round)
  const src = `Dashboard · ${formatDisplayDate(input.snapshotDate)}`
  if (visited === undefined) return unavailable(key, label)
  return visited
    ? { key, label, state: 'ok', value: 'Completed', source: src }
    : { key, label, state: 'neutral', value: 'Not yet recorded', source: src }
}

const shortMonth = (iso: string): string =>
  formatDisplayDate(iso, { month: 'short' })

/** "Feb 28" with a non-breaking space, so a narrow row never wraps it as
 *  "Feb / 28". */
const trainingDate = (iso: string): string =>
  formatShortDate(iso).replace(/\s/g, ' ')

/**
 * #3449 — officers trained in a round, from the club's clubPerformance row
 * (`Off. Trained Round 1/2`, a count of the 7 officer roles). Information
 * only: club health status does not read it (Methodology §08). The round's
 * months and last day come from analytics-core's dated rules table for the
 * page's program year, and "ended" is judged against the page's snapshot
 * date, never a clock (R3). A record without the column is "not available",
 * never 0 trained.
 */
function trainingRow(input: ComplianceInput, round: 1 | 2): ComplianceRow {
  const key = `trainingR${round}`
  const label = `Round ${round} officer training`
  const rec = input.clubRecord
  const column = OFFICER_TRAINING_ROUND_COLUMNS[round - 1]!
  if (!rec || !column.aliases.some(alias => alias in rec)) {
    return unavailable(key, label)
  }
  const window = getOfficerTrainingRounds(input.programYear)[round - 1]!
  const src = `Dashboard · ${formatDisplayDate(input.snapshotDate)}`
  // Before the round opens there is nothing to count yet: "0 of 7" would
  // read as a club that has fallen behind.
  if (input.snapshotDate < window.start) {
    return {
      key,
      label,
      state: 'neutral',
      value: `Opens ${trainingDate(window.start)} · due ${trainingDate(window.end)}`,
      source: src,
    }
  }
  const trained = officersTrainedInRound(rec, round)
  const months = `${shortMonth(window.start)}–${shortMonth(window.end)}`
  const deadline =
    input.snapshotDate > window.end
      ? `ended ${trainingDate(window.end)}`
      : `due ${trainingDate(window.end)}`
  return {
    key,
    label,
    state: trained >= OFFICER_TRAINING_DCP_THRESHOLD ? 'ok' : 'neutral',
    value:
      `${trained} of ${OFFICER_TRAINING_MAX_OFFICERS} trained ` +
      `(DCP needs ${OFFICER_TRAINING_DCP_THRESHOLD}) · ${months}, ${deadline}`,
    source: src,
  }
}

export function summarizeClubCompliance(
  input: ComplianceInput
): ComplianceRow[] {
  return [
    officerListRow(input),
    duesRow(input, 'october'),
    duesRow(input, 'april'),
    cspRow(input),
    visitRow(input, 1),
    visitRow(input, 2),
    trainingRow(input, 1),
    trainingRow(input, 2),
  ]
}

/**
 * The club's coach (codes, status and dates only — the report's names are
 * dropped at parse). Null when the date has no coaches report.
 */
export function summarizeClubCoach(
  reports: DistrictReportsDataset | null | undefined,
  clubId: string
): ClubCoachSummary | null {
  const section = reports?.sections.coaches
  if (!section) return null
  const src = source('Coaches report', section)
  const records = section.records.filter(r => clubIdsMatch(r.club, clubId))
  const active = records.find(r => r.activeCoach)
  const pick = active ?? records[0]
  if (!pick) return { status: 'none', label: 'No coach', source: src }
  const iso = usDateToIso(pick.beginDate)
  const date = iso ? formatDisplayDate(iso) : pick.beginDate
  return active
    ? { status: 'active', label: `Active since ${date}`, source: src }
    : {
        status: 'awarded',
        label: `Coach award earned (began ${date})`,
        source: src,
      }
}
