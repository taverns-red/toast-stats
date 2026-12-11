/**
 * #3080: the raw-CSV restore drill (ADR 0025 in taverns-red/ops).
 *
 * Restores the newest archived date and a few older ones from
 * `raw-csv-archive/` into `drill/<run id>/` in the same backup bucket,
 * checks every restored object against the manifest, then deletes the copy.
 *
 * Not implemented yet: the red commit pins the behaviour first.
 */

import type { ObjectMeta } from './rawCsvArchive.js'

export const DRILL_PREFIX = 'drill/'
export const DEFAULT_OLDER_DATES = 2

/** The bucket operations the drill needs. */
export interface DrillIo {
  /** Date folders under `raw-csv-archive/`. */
  listArchiveDates(): Promise<string[]>
  readManifest(date: string): Promise<Buffer | null>
  /** Every archive object under `raw-csv-archive/<date>/`, manifest included. */
  listArchive(date: string): Promise<ObjectMeta[]>
  /** Server-side copy into the drill name, create only. */
  restore(
    archiveName: string,
    generation: string,
    drillName: string
  ): Promise<ObjectMeta>
  /** Delete a drill object, only at that generation. */
  remove(drillName: string, generation: string): Promise<void>
  /** Every object under a drill prefix. */
  listDrill(prefix: string): Promise<ObjectMeta[]>
}

export interface DrillDateRow {
  date: string
  manifestObjects: number
  archiveObjects: number
  restored: number
  md5Matched: number
  mismatched: number
  missing: number
  extra: number
  passed: boolean
  /** A code built here; never a message from elsewhere. */
  reason: string
}

export interface DrillSummary {
  runId: string
  passed: boolean
  datesChecked: number
  dates: string[]
  objectsRestored: number
  md5Matched: number
  mismatched: number
  missing: number
  extra: number
  restoreSeconds: number
  cleanupLeft: number
  failures: Record<string, number>
}

export interface DrillResult {
  rows: DrillDateRow[]
  summary: DrillSummary
  markdown: string
}

export interface DrillOptions {
  runId: string
  olderDates: number
  /** Milliseconds, for the restore time. */
  clock: () => number
  concurrency?: number
  log: (line: string) => void
}

const notYet = (): never => {
  throw new Error('not implemented (#3080)')
}

export function drillObjectName(
  runId: string,
  date: string,
  rel: string
): string {
  void runId
  void date
  void rel
  return notYet()
}

export function pickDrillDates(
  dates: readonly string[],
  older: number,
  seed: string
): string[] {
  void dates
  void older
  void seed
  return notYet()
}

export async function runDrill(
  io: DrillIo,
  opts: DrillOptions
): Promise<DrillResult> {
  void io
  void opts
  return notYet()
}
