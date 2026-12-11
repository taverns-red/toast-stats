/**
 * #3460, #3529: the location rewrite CLI's arguments, checked before any
 * bucket is touched.
 *
 * Two targets. Prod (the default) is backed up before each rewrite, as
 * before. Staging runs with `--no-backup`: prod's backup already holds the
 * originals and staging is derived (COO, #3529). The backup prefix and its
 * grant are prod's, so staging is refused without `--no-backup`, and prod
 * is refused with it. Each target has its own confirmation phrase.
 */

import {
  CONFIRM_PHRASE,
  PROD_BUCKET,
  STAGING_BUCKET,
  STAGING_CONFIRM_PHRASE,
  parseFamilies,
  type RewriteFamily,
} from './locationRewrite.js'

export type RewriteTarget = 'prod' | 'staging'

export const TARGETS: Record<
  RewriteTarget,
  { bucket: string; confirm: string; backup: boolean }
> = {
  prod: { bucket: PROD_BUCKET, confirm: CONFIRM_PHRASE, backup: true },
  staging: {
    bucket: STAGING_BUCKET,
    confirm: STAGING_CONFIRM_PHRASE,
    backup: false,
  },
}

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

const DATE = /^\d{4}-\d{2}-\d{2}$/
const STAMP = /^\d{8}T\d{6}Z$/

export function parseRewriteArgs(argv: readonly string[]): ParsedArgs {
  const refuse = (usage: string): ParsedArgs => ({ ok: false, usage })
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
  }
  const from = value('--from') || null
  const to = value('--to') || null
  for (const d of [from, to]) {
    if (d !== null && !DATE.test(d)) return refuse('dates must be YYYY-MM-DD')
  }
  if (from !== null && to !== null && from > to) {
    return refuse('--from is after --to')
  }
  const outDir = value('--out-dir')
  if (!outDir) return refuse('--out-dir is required')

  const name = argv.includes('--bucket') ? value('--bucket') : 'prod'
  if (name !== 'prod' && name !== 'staging') {
    return refuse('--bucket must be prod or staging')
  }
  const target = TARGETS[name]
  const noBackup = argv.includes('--no-backup')
  if (noBackup && target.backup) {
    return refuse('--no-backup is only for --bucket staging; prod is backed up')
  }
  if (!noBackup && !target.backup) {
    return refuse('--bucket staging needs --no-backup')
  }

  const execute = argv.includes('--execute')
  if (execute && value('--confirm') !== target.confirm) {
    return refuse(
      `--execute on ${name} needs the confirmation phrase for ${name}`
    )
  }
  const stamp = value('--backup-stamp') ?? ''
  if (execute && target.backup && !STAMP.test(stamp)) {
    return refuse('--execute needs --backup-stamp YYYYMMDDTHHMMSSZ (UTC)')
  }
  let families: RewriteFamily[]
  try {
    families = parseFamilies(value('--families') || 'all')
  } catch {
    return refuse(
      '--families must be all or district, analytics, revisions, reports'
    )
  }
  return {
    ok: true,
    args: {
      target: name,
      bucket: target.bucket,
      backup: target.backup,
      from,
      to,
      families,
      execute,
      backupStamp: execute && target.backup ? stamp : null,
      outDir,
      checkCensus: value('--check-census') ?? null,
    },
  }
}
