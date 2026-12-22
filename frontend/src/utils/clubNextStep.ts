import type { ScrapedRecord } from '@taverns-red/shared-contracts'
import type { ClubComparison, ClubFigures } from './clubLastYear'

export type NextStepRule =
  | 'suspended'
  | 'low-membership'
  | 'ineligible'
  | 'april-renewals'
  | 'members-behind'
  | 'goal-behind'
  | 'new-members-behind'
  | 'goal-ahead'
  | 'all-goals'
  | 'keep-renewals'

export interface NextStep {
  rule: NextStepRule
  step: string
  reason: string
}

export interface NextStepInput {
  viewedDate: string
  /** "YYYY-YYYY", the page's own (R3). */
  programYear: string
  comparison: ClubComparison
  current: ClubFigures
  membershipBase: number | null
  cspSubmitted: boolean | undefined
  /** The club's raw club-performance row at the viewed date. */
  goalRow: ScrapedRecord | null
}

export function chooseNextStep(_input: NextStepInput): NextStep {
  throw new Error('not implemented')
}
