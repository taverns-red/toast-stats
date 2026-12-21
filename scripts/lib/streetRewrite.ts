/** #3593: street rewrite. Signatures only; the tests come first. */

import type { CensusSummary } from './locationCensus.js'
import {
  PROD_BUCKET,
  STAGING_BUCKET,
  type RewriteIo,
} from './locationRewrite.js'

export const STREET_BACKUP_PREFIX: string = ''
export const FORWARD_ROUNDING_MERGED: boolean = true

export const STREET_FAMILIES = [
  'district',
  'analytics',
  'revisions',
  'clubhealth',
  'vulnerable-clubs',
  'club-trends-index',
  'other-legacy',
  'clubs-by-region',
] as const
export type StreetFamily = (typeof STREET_FAMILIES)[number]
export type FamilyInput = StreetFamily | 'all'

type Path = Array<string | number>

export interface LeafChange {
  path: Path
  /** `undefined` when the leaf is absent on that side. */
  before: unknown
  after: unknown
}

export interface DiffOptions {
  roundCoordinates: boolean
}

export type StreetSkipReason =
  | 'gzip-error'
  | 'not-json'
  | 'format-not-reproducible'
  | 'schema-regression'
  | 'post-check-failed'
  | 'unexpected-change'
  | 'unrecognised-street'
  | 'unrecognised-coordinate'

export type StreetOutcome =
  | { kind: 'clean' }
  | { kind: 'skip'; reason: StreetSkipReason }
  | {
      kind: 'rewrite'
      bytes: Buffer
      /** Non-empty streets removed. */
      streets: number
      /** Coordinate pairs rounded. */
      coordinates: number
    }

export interface StreetRewriteOptions extends DiffOptions {
  from: string | null
  to: string | null
  families: FamilyInput
  dryRun: boolean
  backupStamp: string | null
  /** False skips the backup; allowed only on staging. */
  backup?: boolean
  concurrency?: number
  log: (line: string) => void
}

export type StreetAction =
  | 'clean'
  | 'planned'
  | 'rewritten'
  | 'skipped'
  | 'backup-failed'
  | 'precondition-failed'
  | 'error'

export interface StreetRow {
  path: string
  family: StreetFamily
  action: StreetAction
  reason: string
  streets: number
  coordinates: number
  bytes: number
  oldGeneration: string
  /** For the restore test: the backup copy must have this md5. */
  oldMd5: string
  newGeneration: string
  backupObject: string
}

export interface StreetTotals {
  objects: number
  clean: number
  planned: number
  rewritten: number
  skipped: number
  backupFailed: number
  preconditionFailed: number
  errors: number
  streets: number
  coordinates: number
  bytes: number
}

export interface StreetSummary {
  bucket: string
  dryRun: boolean
  from: string | null
  to: string | null
  families: FamilyInput
  roundCoordinates: boolean
  backupPrefix: string | null
  objectsInScope: number
  byFamily: Record<string, StreetTotals>
  total: StreetTotals
}

export type CdnFetch = (
  url: string
) => Promise<{ status: number; generation: string | null; bytes: Buffer }>

export type StreetTarget = 'prod' | 'staging'

export const STREET_TARGETS = {
  prod: {
    bucket: PROD_BUCKET,
    backup: true,
    confirm: 'remove street in prod',
    confirmRounding: 'round coordinates in prod',
    cdn: 'https://cdn.taverns.red',
  },
  staging: {
    bucket: STAGING_BUCKET,
    backup: false,
    confirm: 'remove street in staging',
    confirmRounding: 'round coordinates in staging',
    cdn: 'https://cdn-staging.taverns.red',
  },
} as const

export interface StreetArgs {
  target: StreetTarget
  from: string | null
  to: string | null
  families: FamilyInput
  execute: boolean
  roundCoordinates: boolean
  backupStamp: string | null
  outDir: string
  checkCensus: string | null
  checkCdn: string | null
}

const todo = (): never => {
  throw new Error('not implemented')
}

export function streetFamilyOf(_name: string): StreetFamily | null {
  return todo()
}
export function leafChanges(_b: unknown, _a: unknown): LeafChange[] {
  return todo()
}
export const disallowedChanges = (
  _c: readonly LeafChange[],
  _o: DiffOptions
): LeafChange[] => todo()
export function rewriteStreetObject(
  _s: Buffer,
  _n: string,
  _o: DiffOptions
): StreetOutcome {
  return todo()
}
export async function runStreetRewrite(
  _io: RewriteIo,
  _o: StreetRewriteOptions
): Promise<{
  rows: StreetRow[]
  summary: StreetSummary
  markdown: string
  objectsCsv: string
}> {
  return todo()
}
export function streetCensusRemaining(
  _c: CensusSummary,
  _f: FamilyInput,
  _r: boolean
): {
  objects: number
  unrecognised: number
  errors: number
  byFamily: Record<string, number>
} {
  return todo()
}
export async function checkCdn(
  _csv: string,
  _base: string,
  _fetch: CdnFetch,
  _round = false
): Promise<{ checked: number; failed: number; markdown: string }> {
  return todo()
}
export function parseStreetArgs(
  _argv: readonly string[],
  _gate = { forwardRoundingMerged: FORWARD_ROUNDING_MERGED }
): { ok: true; args: StreetArgs } | { ok: false; usage: string } {
  return todo()
}
