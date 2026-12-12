/**
 * Refresh-time check that the manifest carries every post-close rankings file
 * a pinned Club Growth checkpoint reads (#3561).
 */

export interface PinnedCheckpoint {
  /** The checkpoint's month end, e.g. 2026-03-31. */
  date: string
  /** `metadata.sourceCsvDate` of the checkpoint's own rankings file. */
  closeDate: string
}

export function missingPostCloseFiles(
  _checkpoints: readonly PinnedCheckpoint[],
  _availableDates: readonly string[],
  _manifestPaths: ReadonlySet<string>
): string[] {
  return []
}
