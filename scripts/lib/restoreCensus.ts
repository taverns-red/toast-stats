/** #3593: the post-restore census. Signatures only; the tests come first. */

import type { CensusObject } from './locationCensus.js'
import type { RestorePlan } from './dataRestorePlan.js'

export function restoredDates(_plan: RestorePlan): string[] {
  throw new Error('not implemented')
}

export async function restoreCensus(
  _objects: CensusObject[],
  _dates: readonly string[],
  _opts: { on: boolean; log: (line: string) => void }
): Promise<{ ok: boolean; markdown: string; objectsCsv: string }> {
  throw new Error('not implemented')
}
