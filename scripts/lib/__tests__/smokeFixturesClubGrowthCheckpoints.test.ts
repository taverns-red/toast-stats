/**
 * Contract: when the manifest lists a Club Growth checkpoint's rankings file
 * (September 30 or March 31), it also lists the post-close file the awards
 * read beside it (#3445).
 *
 * Since #3445 a checkpoint is judged on the first snapshot after Toastmasters
 * closes that month (`resolvePostCloseDate` in useClubGrowthMilestones.ts).
 * The September 30, 2026 checkpoint reads 2026-10-08. With only 09-30 in the
 * manifest, every PR Preview shard that loads a district page failed at
 * teardown with "No CDN fixture for 1 path(s):
 * snapshots/2026-10-08/all-districts-rankings.json".
 *
 * The exact post-close date depends on the close date in staging data, so
 * this test asks only for a literal rankings file inside the window: after the
 * checkpoint and at most 20 days later (the longest close on record is 18 days,
 * plus POST_CLOSE_GRACE_DAYS of 2).
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parseManifest } from '../smokeFixtures'

const ROOT = process.cwd()
const manifest = parseManifest(
  JSON.parse(
    fs.readFileSync(
      path.join(ROOT, 'scripts/smoke-fixtures.manifest.json'),
      'utf-8'
    )
  )
)

const RANKINGS =
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/all-districts-rankings\.json$/
const MAX_WINDOW_DAYS = 20
const DAY_MS = 24 * 60 * 60 * 1000

const rankingsDates = manifest.paths
  .map(e => RANKINGS.exec(e.path)?.[1])
  .filter((d): d is string => d !== undefined)

/* No snapshot falls within POST_CLOSE_GRACE_DAYS of these closes in the
 * staging index of 2026-12-11, so resolvePostCloseDate returns null and the
 * page reads only the checkpoint file. The refresh's postCloseFailures check
 * (scripts/lib/smokeFixtures.ts, via missingPostCloseFiles) enforces it
 * against the real index; this test guards every other checkpoint. */
const NO_POST_CLOSE_FILE = new Set([
  '2024-09-30',
  '2025-03-31',
  '2025-09-30',
  '2026-03-31',
])

const checkpoints = rankingsDates.filter(
  d =>
    (d.endsWith('-09-30') || d.endsWith('-03-31')) && !NO_POST_CLOSE_FILE.has(d)
)

const daysAfter = (from: string, to: string) =>
  (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS

describe('Club Growth checkpoints have their post-close rankings file (#3445)', () => {
  it('finds a pinned checkpoint', () => {
    expect(checkpoints.length).toBeGreaterThanOrEqual(1)
  })

  it.each(checkpoints)(
    '%s has a rankings file listed within the post-close window',
    checkpoint => {
      const inWindow = rankingsDates.filter(d => {
        const gap = daysAfter(checkpoint, d)
        return gap > 0 && gap <= MAX_WINDOW_DAYS
      })
      expect(
        inWindow,
        `no snapshots/<date>/all-districts-rankings.json within ${MAX_WINDOW_DAYS} days after ${checkpoint}; the Club Growth awards read the post-close file`
      ).not.toEqual([])
    }
  )
})
