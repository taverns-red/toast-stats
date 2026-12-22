import { describe, expect, it } from 'vitest'
import { readClubVisitAward } from '@taverns-red/shared-contracts'
import {
  summarizeClubCompliance,
  type ComplianceInput,
} from '../clubCompliance'
import { countVisitCompletions } from '../extractDivisionPerformance'
import {
  currentRoundVisitFields,
  hasCompletedRoundVisit,
} from '../snapshotPayload'

/**
 * #3394: the club page (Compliance panel), the area and division pages
 * (visit counts and the missing-visit list) and What Changed read the same
 * raw visit columns. They must agree on every raw value, or one club counts
 * as visited on one page and not on another.
 */
const RAW_VALUES: (string | number | null)[] = [
  '1',
  '0',
  1,
  0,
  '',
  ' ',
  '2',
  '1.0',
  'yes',
  null,
]

function complianceState(raw: string | number | null): string | undefined {
  const input: ComplianceInput = {
    reports: null,
    clubId: '1234',
    divisionRecord: { 'Nov Visit award': raw },
    districtRecord: null,
    clubRecord: null,
    charterDate: undefined,
    programYear: '2026-2027',
    snapshotDate: '2026-12-01',
  }
  return summarizeClubCompliance(input).find(r => r.key === 'visitR1')?.state
}

describe('club visit readers agree (#3394)', () => {
  it.each(RAW_VALUES.map(v => [JSON.stringify(v), v] as const))(
    'raw %s reads the same everywhere',
    (_label, raw) => {
      const row = { 'Nov Visit award': raw }
      const visited = readClubVisitAward(row, 1)

      const expectedState =
        visited === true ? 'ok' : visited === false ? 'neutral' : 'unknown'
      expect(complianceState(raw)).toBe(expectedState)

      expect(hasCompletedRoundVisit(row, currentRoundVisitFields(1))).toBe(
        visited === true
      )
      expect(countVisitCompletions([row], 'Nov Visit award')).toBe(
        visited === true ? 1 : 0
      )
    }
  )
})
