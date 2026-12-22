import { z } from 'zod'

export const CLUB_EDUCATION_VERSION = '1.0.0'
export const CLUB_EDUCATION_PREFIX = 'derived/club-education'
export const EDUCATION_COMPARISON_RAW_PREFIX = 'raw-education-comparison'

export const ClubEducationFileSchema = z.never()

export function clubEducationObjectPath(
  _programYear: string,
  _districtId: string
): string {
  throw new Error('not implemented')
}

export function educationComparisonRawObjectPath(
  _programYear: string,
  _districtId: string
): string {
  throw new Error('not implemented')
}
