import { z } from 'zod'
import { normalizeClubId } from '../naming/clubId.js'

/**
 * Last year's education awards per club (#3619):
 * derived/club-education/<PY>/district_<id>.json, one per district.
 *
 * Counts only. `.strict()` keeps names, members and day-level dates out; see
 * club-education.schema.test.ts. A `no-data` district means "not available",
 * never zero; in an `ok` district a club that is not listed has no awards.
 */
export const CLUB_EDUCATION_VERSION = '1.0.0'
export const CLUB_EDUCATION_PREFIX = 'derived/club-education'

/**
 * Private raw folder for this collection. The daily rollup prefers
 * raw-education-ledger/ over the daily reports, so this must stay apart from
 * it (publishClubEducation.test.ts).
 */
export const EDUCATION_COMPARISON_RAW_PREFIX = 'raw-education-comparison'

/**
 * The club a ledger row counts for, or null when it is not an award of a club.
 * The builder and the publish gate share it so their totals compare.
 */
export function countedClubNumber(row: {
  club: string
  award: string
}): string | null {
  if (!row.award.trim()) return null
  const club = normalizeClubId(row.club)
  return /^[1-9]\d*$/.test(club) ? club : null
}

const ProgramYear = z
  .string()
  .regex(/^\d{4}-\d{4}$/)
  .refine(py => Number(py.slice(5)) === Number(py.slice(0, 4)) + 1, {
    message: 'program year must be consecutive years, e.g. 2025-2026',
  })

const DistrictId = z.string().regex(/^[A-Za-z0-9]+$/)

export const ClubEducationFileSchema = z
  .object({
    schemaVersion: z.literal(CLUB_EDUCATION_VERSION),
    districtId: DistrictId,
    programYear: ProgramYear,
    /** When Toastmasters' archive was read for this district (ISO). */
    generatedAt: z.string().datetime(),
    status: z.enum(['ok', 'no-data']),
    /** Club number (no leading zeros) → `YYYY-MM` → awards dated that month. */
    clubs: z.record(
      z.string().regex(/^[1-9]\d*$/),
      z.record(
        z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        z.number().int().positive()
      )
    ),
  })
  .strict()
  .refine(f => f.status === 'ok' || Object.keys(f.clubs).length === 0, {
    message: 'a no-data file carries no clubs',
    path: ['clubs'],
  })
export type ClubEducationFile = z.infer<typeof ClubEducationFileSchema>

function objectPath(
  prefix: string,
  programYear: string,
  districtId: string
): string {
  ProgramYear.parse(programYear)
  DistrictId.parse(districtId)
  return `${prefix}/${programYear}/district_${districtId}.json`
}

export function clubEducationObjectPath(
  programYear: string,
  districtId: string
): string {
  return objectPath(CLUB_EDUCATION_PREFIX, programYear, districtId)
}

export function educationComparisonRawObjectPath(
  programYear: string,
  districtId: string
): string {
  return objectPath(EDUCATION_COMPARISON_RAW_PREFIX, programYear, districtId)
}
