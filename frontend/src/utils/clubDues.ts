/**
 * What one club's dues for a period read as (#3634): the shared
 * `classifyDuesRenewal` rule, plus when there is nothing to show. The club
 * page's Compliance row and the district map's renewal pins both read this,
 * so they cannot disagree (pinReports.test.ts).
 */
import {
  classifyDuesRenewal,
  readDuesFigures,
  type DistrictReportsDataset,
  type DuesFigures,
  type DuesRenewalState,
  type DuesSeason,
} from '@taverns-red/shared-contracts'

type RawRow = Readonly<Record<string, unknown>> | null

export interface ClubDues {
  /** `unavailable`: no dues report; `noRecord`: the club is not on it. */
  state: DuesRenewalState | 'unavailable' | 'noRecord'
  figures: DuesFigures
  /** The dues report's status; '' without a record. */
  status: string
}

export function readClubDues(input: {
  season: DuesSeason
  /** The dues report section for the season; undefined when the date has none. */
  section:
    | NonNullable<DistrictReportsDataset['sections']['aprilDuesRenewal']>
    | undefined
  /** The club's record in that section. */
  record: { renewalStatus: string } | undefined
  /** The club's raw `districtPerformance` row. */
  districtRecord: RawRow
  /** The club's raw `divisionPerformance` row. */
  divisionRecord: RawRow
  programYear: string
  snapshotDate: string
}): ClubDues {
  const { season, section, record, programYear, snapshotDate } = input
  const status = record?.renewalStatus ?? ''
  const figures = readDuesFigures(
    season,
    input.districtRecord,
    input.divisionRecord
  )
  const state = classifyDuesRenewal({
    status,
    season,
    programYear,
    snapshotDate,
    ...figures,
  })
  const dues = (s: ClubDues['state']): ClubDues => ({
    state: s,
    figures,
    status,
  })
  // A tick or "not yet due" can come from the dashboard alone.
  if (state === 'verified' || state === 'minimumPaid') return dues(state)
  if (state === 'notYetDue' && (figures.renewals !== null || section)) {
    return dues(state)
  }
  if (!section) return dues('unavailable')
  return dues(record ? state : 'noRecord')
}
