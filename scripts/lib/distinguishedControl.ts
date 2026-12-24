import type { CorrectionIo } from './distinguishedCorrection.js'

export const CONTROL_DATES: Readonly<Record<string, number>> = {}

export interface ControlResult {
  dates: Array<{
    date: string
    recomputed?: number
    differences: Record<string, number>
    ok: boolean
  }>
  failed: boolean
}

export async function runControlCheck(
  _io: Pick<CorrectionIo, 'bucket' | 'list' | 'read'>,
  _opts: {
    controls: Readonly<Record<string, number>>
    log: (line: string) => void
  }
): Promise<ControlResult> {
  return { dates: [], failed: false }
}
