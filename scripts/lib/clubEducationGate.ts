/**
 * Content gate for derived/club-education/ (#3619), run before anything is
 * uploaded. The files are create-only, so a bad set must not get out.
 */

import * as fs from 'node:fs'
import * as path from 'node:path'
import { ClubEducationFileSchema } from '@taverns-red/shared-contracts'
import { summarizeZodIssues } from './zodIssueSummary.js'

/**
 * A finished year has awards in nearly every district. Fewer usually means
 * Toastmasters was not serving the year yet.
 */
export const MIN_AVAILABLE_SHARE = 0.9

export function checkClubEducationDir(
  dir: string,
  programYear: string,
  referenceDir?: string
): { districts: number; available: number } {
  void referenceDir
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
  if (names.length === 0) throw new Error(`no files in ${dir}`)
  let available = 0
  for (const name of names) {
    const id = /^district_([A-Za-z0-9]+)\.json$/.exec(name)?.[1]
    if (!id) throw new Error(`${name} is not a district file`)
    const parsed = ClubEducationFileSchema.safeParse(
      JSON.parse(fs.readFileSync(path.join(dir, name), 'utf-8'))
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
    if (file.status === 'ok') available += 1
  }
  if (available < names.length * MIN_AVAILABLE_SHARE) {
    throw new Error(
      `only ${available} of ${names.length} districts have awards; not publishing`
    )
  }
  return { districts: names.length, available }
}
