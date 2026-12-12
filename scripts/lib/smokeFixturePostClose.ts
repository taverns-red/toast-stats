/**
 * Refresh-time check that the manifest carries every post-close rankings file
 * a pinned Club Growth checkpoint reads (#3561).
 */
import { resolvePostCloseDate } from '@taverns-red/shared-contracts'

export interface PinnedCheckpoint {
  /** The checkpoint's month end, e.g. 2026-03-31. */
  date: string
  /** `metadata.sourceCsvDate` of the checkpoint's own rankings file. */
  closeDate: string
}

const rankingsPath = (date: string) =>
  `snapshots/${date}/all-districts-rankings.json`

/**
 * The rankings paths a pinned checkpoint's page reads past its own file:
 * `resolvePostCloseDate` against the dates in the district snapshot index
 * and the file's as-of date, the rule the frontend uses. Returns those the manifest lacks, so the
 * refresh fails here, with the path, instead of a smoke failing at teardown.
 * Tests: scripts/lib/__tests__/smokeFixturePostClose.test.ts.
 */
export function missingPostCloseFiles(
  checkpoints: readonly PinnedCheckpoint[],
  availableDates: readonly string[],
  manifestPaths: ReadonlySet<string>
): string[] {
  const missing: string[] = []
  for (const { date, closeDate } of checkpoints) {
    const postClose = resolvePostCloseDate(date, closeDate, availableDates)
    if (postClose === null) continue
    const path = rankingsPath(postClose)
    if (!manifestPaths.has(path)) missing.push(path)
  }
  return missing
}
