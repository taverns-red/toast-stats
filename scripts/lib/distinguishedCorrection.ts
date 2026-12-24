/** #3650: not implemented yet. */

import type { StoredObjectMeta, WriteMetadata } from './stripClubContact.js'

export const CORRECTION_DATES: readonly string[] = []

export interface CorrectionIo {
  readonly bucket: string
  list(prefix: string): Promise<StoredObjectMeta[]>
  read(name: string, generation: string): Promise<Buffer>
  write(
    name: string,
    bytes: Buffer,
    metadata: WriteMetadata,
    ifGenerationMatch: string
  ): Promise<StoredObjectMeta>
}

export interface DateReport {
  status: 'planned' | 'corrected' | 'already-corrected' | 'refused'
  reason?: string
  confirmedBefore?: number
  confirmedAfter?: number
  districtsChanged?: number
  notCounted?: string[]
  files?: Record<string, number>
}

export function assertWritable(
  _name: string,
  _dates: readonly string[]
): void {}

export function parseCorrectionArgs(
  _argv: readonly string[]
):
  | { ok: true; args: { execute: boolean; dates: readonly string[] } }
  | { ok: false; usage: string } {
  return { ok: false, usage: 'not implemented' }
}

export async function runDistinguishedCorrection(
  _io: CorrectionIo,
  _opts: {
    dates: readonly string[]
    dryRun: boolean
    log: (line: string) => void
  }
): Promise<{ dates: DateReport[]; failed: boolean; markdown: string }> {
  return { dates: [], failed: true, markdown: '' }
}
