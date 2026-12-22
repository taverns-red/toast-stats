import type {
  ClubDistrictHistoryClub,
  ScrapedRecord,
} from '@taverns-red/shared-contracts'

export interface ClubFigures {
  members: number | null
  newMembers: number | null
  octoberRenewals: number | null
  aprilRenewals: number | null
  goals: number | null
  /** TI's `Club Status` ('Active', 'Low', 'Ineligible', 'Suspended'). */
  status: string | null
}

export type MeasureId =
  'members' | 'newMembers' | 'octoberRenewals' | 'goals' | 'aprilRenewals'

export interface MeasureComparison {
  id: MeasureId
  then: number | null
  now: number | null
  /** Null when either year has no figure. */
  verdict: string | null
}

export type NoComparisonReason =
  'no-snapshot' | 'no-record' | 'chartered-since' | 'suspended'

export interface ClubComparison {
  basisDate: string | null
  /** The month compared, e.g. "December". */
  monthName: string
  /** The viewed month has days left. */
  monthOpen: boolean
  measures: MeasureComparison[]
  noComparison: NoComparisonReason | null
}

export interface ClubSnapshotData {
  clubs: readonly { clubId: string; [key: string]: unknown }[]
  clubPerformance?: readonly ScrapedRecord[]
  districtPerformance?: readonly ScrapedRecord[]
}

const todo = (): never => {
  throw new Error('not implemented')
}

export function resolveBasisDate<T extends string>(
  _viewedDate: string,
  _dates: readonly T[]
): T | null {
  return todo()
}

export function isMonthOpen(_date: string): boolean {
  return todo()
}

export function compareWithLastYear(_input: {
  viewedDate: string
  basisDate: string | null
  current: ClubFigures
  previous: ClubFigures | null
  charterDate?: string | undefined
}): ClubComparison {
  return todo()
}

export function clubFiguresFrom(
  _data: ClubSnapshotData,
  _clubId: string
): ClubFigures | null {
  return todo()
}

export function districtOnDate(
  _history: ClubDistrictHistoryClub | null,
  _date: string
): string | null {
  return todo()
}
