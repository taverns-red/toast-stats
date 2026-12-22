import { describe, expect, it } from 'vitest'

import {
  CLUB_EDUCATION_PREFIX,
  CLUB_EDUCATION_VERSION,
  ClubEducationFileSchema,
  EDUCATION_COMPARISON_RAW_PREFIX,
  EDUCATION_LEDGER_HISTORY_PREFIX,
  clubEducationObjectPath,
  educationComparisonRawObjectPath,
} from '../index.js'

/** #3619 — last year's education awards, counts only, one file per district. */

const file = {
  schemaVersion: CLUB_EDUCATION_VERSION,
  districtId: '61',
  programYear: '2025-2026',
  generatedAt: '2026-12-22T15:00:00.000Z',
  status: 'ok',
  clubs: { '1234': { '2025-07': 2, '2026-08': 1 } },
}

describe('ClubEducationFileSchema (#3619)', () => {
  it('accepts counts per club and month, months outside the year included', () => {
    expect(ClubEducationFileSchema.parse(file)).toEqual(file)
  })

  it.each([
    ['a member field', { ...file, members: [] }],
    ['a name per club', { ...file, clubs: { '1234': { name: 'x' } } }],
    ['a day-level date', { ...file, clubs: { '1234': { '2025-07-04': 1 } } }],
    ['a zero count', { ...file, clubs: { '1234': { '2025-07': 0 } } }],
    ['a non-numeric club key', { ...file, clubs: { abc: { '2025-07': 1 } } }],
    ['clubs on a no-data file', { ...file, status: 'no-data' }],
  ])('rejects %s', (_label, value) => {
    expect(ClubEducationFileSchema.safeParse(value).success).toBe(false)
  })

  it('builds both object paths, away from the ledger history', () => {
    expect(clubEducationObjectPath('2025-2026', 'F')).toBe(
      `${CLUB_EDUCATION_PREFIX}/2025-2026/district_F.json`
    )
    expect(educationComparisonRawObjectPath('2025-2026', '61')).toBe(
      `${EDUCATION_COMPARISON_RAW_PREFIX}/2025-2026/district_61.json`
    )
    expect(EDUCATION_COMPARISON_RAW_PREFIX).not.toBe(
      EDUCATION_LEDGER_HISTORY_PREFIX
    )
  })

  it.each(['../x', 'a/b', '', '*'])('refuses the district id %j', id => {
    expect(() => clubEducationObjectPath('2025-2026', id)).toThrow()
    expect(() => educationComparisonRawObjectPath('2025-2026', id)).toThrow()
  })
})
