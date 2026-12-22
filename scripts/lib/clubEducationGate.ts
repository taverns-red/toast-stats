/**
 * Completeness gate for derived/club-education/ (#3619), run before anything
 * is uploaded. The files are create-only, so an incomplete set would be frozen:
 * the build must match what prod already publishes for the year.
 *
 * <referenceDir> holds rollup.json (derived/education-rollup/<PY>.json) and
 * reports/district_<id>_reports.json (the year-end snapshot).
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  ClubEducationFileSchema,
  countedClubNumber,
} from '@taverns-red/shared-contracts'
import { z } from 'zod'
import { summarizeZodIssues } from './zodIssueSummary.js'

/** Districts in the published 2025-2026 rollup. A shorter list is truncated. */
export const MIN_ROLLUP_DISTRICTS = 128

/**
 * Both totals count rows of the same archive report for a finished year. The
 * published files were built months earlier, so late corrections can separate
 * them: allow half a percent, or 2 awards in a small district. A cut-off table
 * loses far more.
 */
export const TOTAL_TOLERANCE_SHARE = 0.005
export const TOTAL_TOLERANCE_MIN = 2

const RollupSchema = z.object({
  programYear: z.string(),
  districts: z.record(z.string(), z.unknown()),
})

const ReportsSchema = z.object({
  districtId: z.string(),
  programYear: z.string(),
  sections: z.object({
    educationAchievements: z.object({
      records: z.array(
        z.object({
          club: z.string(),
          award: z.string(),
          achievementCount: z.number().int().nonnegative(),
        })
      ),
    }),
  }),
})

const readJson = (file: string): unknown =>
  JSON.parse(fs.readFileSync(file, 'utf-8'))

function rollupDistricts(referenceDir: string, programYear: string): string[] {
  let rollup: z.infer<typeof RollupSchema>
  try {
    rollup = RollupSchema.parse(
      readJson(path.join(referenceDir, 'rollup.json'))
    )
  } catch (err) {
    throw new Error(
      `cannot read the published rollup: ${err instanceof Error ? err.message : String(err)}`
    )
  }
  if (rollup.programYear !== programYear) {
    throw new Error(`the published rollup is for ${rollup.programYear}`)
  }
  const ids = Object.keys(rollup.districts).sort()
  if (ids.length < MIN_ROLLUP_DISTRICTS) {
    throw new Error(
      `the published rollup lists ${ids.length} districts, expected ${MIN_ROLLUP_DISTRICTS}`
    )
  }
  return ids
}

/** The year's awards in a published reports file, counted as we count them. */
function reportsTotal(
  referenceDir: string,
  districtId: string,
  programYear: string
): number | null {
  const file = path.join(
    referenceDir,
    'reports',
    `district_${districtId}_reports.json`
  )
  let parsed
  try {
    parsed = ReportsSchema.parse(readJson(file))
  } catch {
    return null
  }
  if (parsed.districtId !== districtId || parsed.programYear !== programYear) {
    return null
  }
  return parsed.sections.educationAchievements.records.reduce(
    (sum, r) => (countedClubNumber(r) ? sum + r.achievementCount : sum),
    0
  )
}

export function checkClubEducationDir(
  dir: string,
  programYear: string,
  referenceDir: string
): { districts: number; awards: number } {
  const expected = rollupDistricts(referenceDir, programYear)
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
  if (names.length === 0) throw new Error(`no files in ${dir}`)

  const built = new Map<string, { status: string; total: number }>()
  for (const name of names) {
    const id = /^district_([A-Za-z0-9]+)\.json$/.exec(name)?.[1]
    if (!id) throw new Error(`${name} is not a district file`)
    const parsed = ClubEducationFileSchema.safeParse(
      readJson(path.join(dir, name))
    )
    if (!parsed.success) {
      throw new Error(
        `${name} violates its contract: ${summarizeZodIssues(parsed.error.issues)}`
      )
    }
    const file = parsed.data
    if (file.districtId !== id || file.programYear !== programYear) {
      throw new Error(
        `${name} holds district ${file.districtId} ${file.programYear}`
      )
    }
    const total = Object.values(file.clubs)
      .flatMap(months => Object.values(months))
      .reduce((a, b) => a + b, 0)
    built.set(id, { status: file.status, total })
  }

  const missing: string[] = []
  const empty: string[] = []
  const unreferenced: string[] = []
  const differ: string[] = []
  let awards = 0
  for (const id of expected) {
    const district = built.get(id)
    if (!district) {
      missing.push(id)
      continue
    }
    if (district.status !== 'ok') {
      empty.push(id)
      continue
    }
    awards += district.total
    const reported = reportsTotal(referenceDir, id, programYear)
    if (reported === null) {
      unreferenced.push(id)
      continue
    }
    const allowed = Math.max(
      TOTAL_TOLERANCE_MIN,
      Math.floor(reported * TOTAL_TOLERANCE_SHARE)
    )
    if (Math.abs(district.total - reported) > allowed) {
      differ.push(`${id} (built ${district.total}, reports ${reported})`)
    }
  }
  const extra = [...built.keys()].filter(id => !expected.includes(id)).sort()

  const problems = [
    ['missing districts', missing],
    ['districts not in the rollup', extra],
    ['districts with no awards', empty],
    ['no readable reports file for', unreferenced],
    ['totals differ from the published reports', differ],
  ] as const
  const found = problems
    .filter(([, ids]) => ids.length > 0)
    .map(([label, ids]) => `${label}: ${ids.join(', ')}`)
  if (found.length > 0) throw new Error(found.join('\n'))
  return { districts: built.size, awards }
}
