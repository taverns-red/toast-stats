/**
 * #3460: blank club `location` text in past published files. Stub for the
 * red commit; the implementation follows.
 */

import type { StoredObjectMeta, WriteMetadata } from './stripClubContact.js'
import type { CensusSummary } from './locationCensus.js'

export const PROD_BUCKET = 'toast-stats-data-ca'
export const BACKUP_BUCKET = 'toast-stats-backups-ca'
export const BACKUP_PREFIX = 'location-3460-'
export const CONFIRM_PHRASE = 'blank location in prod'

export const FAMILIES = [
  'district',
  'analytics',
  'revisions',
  'reports',
] as const
export type RewriteFamily = (typeof FAMILIES)[number]
export type RowKind = 'district' | 'analytics' | 'reports'

export type SkipReason =
  | 'gzip-error'
  | 'not-json'
  | 'format-not-reproducible'
  | 'location-outside-known-rows'
  | 'schema-regression'
  | 'post-check-failed'

export type RewriteOutcome =
  | { kind: 'clean' }
  | { kind: 'skip'; reason: SkipReason }
  | { kind: 'rewrite'; bytes: Buffer; values: number; gzipLayers: number }

export interface RewriteIo {
  list(prefix: string): Promise<StoredObjectMeta[]>
  read(name: string, generation: string): Promise<Buffer>
  backup(
    name: string,
    generation: string,
    backupName: string
  ): Promise<StoredObjectMeta>
  write(
    name: string,
    bytes: Buffer,
    metadata: WriteMetadata,
    ifGenerationMatch: string
  ): Promise<StoredObjectMeta>
}

export interface RewriteOptions {
  from: string | null
  to: string | null
  families: readonly RewriteFamily[]
  dryRun: boolean
  backupStamp: string | null
  concurrency?: number
  log: (line: string) => void
}

export interface RewriteRow {
  path: string
  family: RewriteFamily
  action: string
  reason: string
  values: number
  bytes: number
  oldGeneration: string
  newGeneration: string
  backupObject: string
}

export interface FamilySummary {
  objects: number
  clean: number
  planned: number
  rewritten: number
  skipped: number
  backupFailed: number
  preconditionFailed: number
  errors: number
  values: number
  bytes: number
  dates: number
  firstDate: string | null
  lastDate: string | null
  skippedByReason: Record<string, number>
}

export interface RewriteSummary {
  bucket: string
  dryRun: boolean
  from: string | null
  to: string | null
  families: RewriteFamily[]
  backupPrefix: string | null
  objectsInScope: number
  byFamily: Record<string, FamilySummary>
  total: FamilySummary
}

export interface RewriteResult {
  rows: RewriteRow[]
  summary: RewriteSummary
  markdown: string
  objectsCsv: string
}

export function rewriteFamilyOf(
  _name: string
): { family: RewriteFamily; kind: RowKind } | null {
  throw new Error('not implemented')
}

export function backupObjectName(_stamp: string, _name: string): string {
  throw new Error('not implemented')
}

export function parseFamilies(_input: string): RewriteFamily[] {
  throw new Error('not implemented')
}

export function rewriteLocation(
  _stored: Buffer,
  _kind: RowKind
): RewriteOutcome {
  throw new Error('not implemented')
}

export async function runRewrite(
  _io: RewriteIo,
  _opts: RewriteOptions
): Promise<RewriteResult> {
  throw new Error('not implemented')
}

export function censusRemaining(
  _census: CensusSummary,
  _families: readonly RewriteFamily[]
): { objects: number; errors: number; byFamily: Record<string, number> } {
  throw new Error('not implemented')
}
