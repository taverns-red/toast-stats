/**
 * #3460, #3529: the location rewrite CLI's arguments, checked before any
 * bucket is touched.
 */

import type { RewriteFamily } from './locationRewrite.js'

export type RewriteTarget = 'prod' | 'staging'

export interface RewriteArgs {
  target: RewriteTarget
  bucket: string
  /** False only for staging (`--no-backup`). */
  backup: boolean
  from: string | null
  to: string | null
  families: RewriteFamily[]
  execute: boolean
  backupStamp: string | null
  outDir: string
  checkCensus: string | null
}

/** Our own usage text on refusal; never text from an input file. */
export type ParsedArgs =
  { ok: true; args: RewriteArgs } | { ok: false; usage: string }

export function parseRewriteArgs(_argv: readonly string[]): ParsedArgs {
  return { ok: false, usage: 'not implemented' }
}
