/** Built files and the published reference the #3619 gate reads. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { CLUB_EDUCATION_VERSION } from '@taverns-red/shared-contracts'

export const PY = '2025-2026'

/** 128 ids, the size of the published 2025-2026 rollup. */
export const DISTRICTS = [
  ...Array.from({ length: 126 }, (_, i) => String(i + 1).padStart(2, '0')),
  'F',
  'U',
]

export const builtBody = (
  districtId: string,
  count: number,
  extra: object = {}
): string =>
  JSON.stringify({
    schemaVersion: CLUB_EDUCATION_VERSION,
    districtId,
    programYear: PY,
    generatedAt: '2026-12-22T15:00:00.000Z',
    status: 'ok',
    clubs: { '1234': { '2025-07': count } },
    ...extra,
  })

export function writeBuilt(
  dir: string,
  ids: string[],
  count: number,
  extra: object = {}
): void {
  fs.mkdirSync(dir, { recursive: true })
  for (const id of ids) {
    fs.writeFileSync(
      path.join(dir, `district_${id}.json`),
      builtBody(id, count, extra)
    )
  }
}

export function writeReference(
  ref: string,
  ids: string[],
  count: number
): void {
  fs.mkdirSync(path.join(ref, 'reports'), { recursive: true })
  fs.writeFileSync(
    path.join(ref, 'rollup.json'),
    JSON.stringify({
      programYear: PY,
      districts: Object.fromEntries(ids.map(id => [id, {}])),
    })
  )
  for (const id of ids) {
    fs.writeFileSync(
      path.join(ref, 'reports', `district_${id}_reports.json`),
      JSON.stringify({
        districtId: id,
        programYear: PY,
        sections: {
          educationAchievements: {
            records: [
              { club: '1234', award: 'PM1Level 1', achievementCount: count },
            ],
          },
        },
      })
    )
  }
}
