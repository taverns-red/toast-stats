/**
 * #3593: remove `address.street` from past published files, and optionally
 * round their coordinates to 3 decimals.
 *
 * Clubs type a home address into TI's free-text street, and files published
 * before the site stopped showing it still carry it. The per-object order is
 * the #3460 location rewrite's (./locationRewrite.ts): read the listed
 * generation, back it up create only to
 * gs://toast-stats-backups-ca/street-3593-<stamp>/prod/<path> (prod only),
 * then write with ifGenerationMatch. A re-run finds cleaned objects clean, so
 * a stopped run is resumed by running it again with a new stamp.
 *
 * A file is re-serialized only when one of the pipeline's formats reproduces
 * the original bytes, and every leaf of the result is compared with the
 * original: any difference but a removed `address.street` (or a rounded
 * coordinate when asked) skips the object. Postal codes stay published.
 *
 * Nothing here logs or returns a value: rows hold paths, generations, hashes,
 * counts and reason codes built in this file.
 */

import { gzipSync } from 'node:zlib'
import {
  ClubsByRegionShardSchema,
  ClubsByRegionWorldPointsSchema,
  ClubsByRegionWorldSchema,
  PerDistrictDataSchema,
} from '@taverns-red/shared-contracts'
import {
  countKeys,
  familyOf,
  parseObject,
  snapshotDateOf,
  streetTable,
  type CensusSummary,
  type KeyCounts,
  type StreetCounts,
} from './locationCensus.js'
import {
  BACKUP_BUCKET,
  PROD_BUCKET,
  STAGING_BUCKET,
  backupMatches,
  decodeStored,
  failure,
  httpStatus,
  md5,
  pool,
  sameMetadata,
  type RewriteIo,
} from './locationRewrite.js'
import {
  detectJsonFormat,
  gzipLevel,
  preservedWriteMetadata,
  serialize,
  type StoredObjectMeta,
} from './stripClubContact.js'

/** The backup grant admits only object names starting with this. */
export const STREET_BACKUP_PREFIX = 'street-3593-'

/**
 * A rebuild reads full-precision coordinates, so rounding past files before
 * the writer rounds would be undone. The forward rounding change flips this,
 * and replaces {@link round3} with its shared helper.
 */
export const FORWARD_ROUNDING_MERGED: boolean = false

/**
 * The date (YYYY-MM-DD, UTC) the post-restore census (./restoreCensus.ts)
 * started failing on a street or a long coordinate; null is off.
 */
export const POST_RESTORE_CHECK_SINCE: string | null = null

const round3 = (n: number): number => Math.round(n * 1000) / 1000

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

const CENSUS_FAMILY: Record<string, StreetFamily> = {
  'snapshot:district': 'district',
  'snapshot:analytics': 'analytics',
  'revisions:district': 'revisions',
  'revisions:analytics': 'revisions',
  'snapshot:clubhealth-legacy': 'clubhealth',
  'snapshot:vulnerable-clubs-legacy': 'vulnerable-clubs',
  'snapshot:club-trends-index-legacy': 'club-trends-index',
  'snapshot:membership-legacy': 'other-legacy',
  'snapshot:membership-analytics-legacy': 'other-legacy',
  'snapshot:leadership-insights-legacy': 'other-legacy',
  'snapshot:distinguished-analytics-legacy': 'other-legacy',
  'snapshot:year-over-year-legacy': 'other-legacy',
  'snapshot:clubs-by-region': 'clubs-by-region',
}

/** The family of an object, or null when the job never touches it. */
export function streetFamilyOf(name: string): StreetFamily | null {
  const census = familyOf(name, 'all')
  return census === null ? null : (CENSUS_FAMILY[census] ?? null)
}

// ── The leaf diff ────────────────────────────────────────────────────────

type Path = Array<string | number>

export interface LeafChange {
  path: Path
  /** `undefined` when the leaf is absent on that side. */
  before: unknown
  after: unknown
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Every leaf by path. An empty object or array is a leaf of its own. */
function leaves(value: unknown): Map<string, [Path, unknown]> {
  const out = new Map<string, [Path, unknown]>()
  const walk = (v: unknown, at: Path): void => {
    const entries: Array<[string | number, unknown]> = Array.isArray(v)
      ? v.map((x, i) => [i, x])
      : isRecord(v)
        ? Object.entries(v)
        : []
    if (entries.length === 0) {
      const leaf = Array.isArray(v) ? '[]' : isRecord(v) ? '{}' : v
      const marked = typeof v === 'object' && v !== null ? { empty: leaf } : v
      out.set(JSON.stringify(at), [at, marked])
      return
    }
    for (const [k, child] of entries) walk(child, [...at, k])
  }
  walk(value, [])
  return out
}

export function leafChanges(before: unknown, after: unknown): LeafChange[] {
  const a = leaves(before)
  const b = leaves(after)
  const changes: LeafChange[] = []
  for (const key of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(key)
    const y = b.get(key)
    if (x && y && JSON.stringify(x[1]) === JSON.stringify(y[1])) continue
    changes.push({
      path: (x ?? y)![0],
      before: x?.[1],
      after: y?.[1],
    })
  }
  return changes
}

export interface DiffOptions {
  roundCoordinates: boolean
}

const isCoordinatePath = (path: Path): boolean => {
  const last = path.at(-1)
  if (last === 'lat' || last === 'lng') return true
  return path.at(-3) === 'points' && (last === 1 || last === 2)
}

const allowed = (c: LeafChange, opts: DiffOptions): boolean => {
  if (c.path.at(-1) === 'street' && c.path.at(-2) === 'address') {
    return c.after === undefined
  }
  return (
    opts.roundCoordinates &&
    isCoordinatePath(c.path) &&
    typeof c.before === 'number' &&
    c.after === round3(c.before)
  )
}

export const disallowedChanges = (
  changes: readonly LeafChange[],
  opts: DiffOptions
): LeafChange[] => changes.filter(c => !allowed(c, opts))

// ── One object ───────────────────────────────────────────────────────────

/** A copy without `address.street`, and with coordinates rounded if asked. */
function transform(value: unknown, round: boolean): unknown {
  const walk = (v: unknown, parent: string): unknown => {
    if (Array.isArray(v)) {
      return v.map(x => {
        const tuple = round && parent === 'points' && Array.isArray(x)
        return tuple
          ? x.map((y, i) =>
              (i === 1 || i === 2) && typeof y === 'number' ? round3(y) : y
            )
          : walk(x, parent)
      })
    }
    if (!isRecord(v)) return v
    const entries: Array<[string, unknown]> = []
    for (const [k, child] of Object.entries(v)) {
      if (parent === 'address' && k === 'street') continue
      if (round && (k === 'lat' || k === 'lng') && typeof child === 'number') {
        entries.push([k, round3(child)])
        continue
      }
      const next = walk(child, k)
      // An address that held only the street goes with it, as the writer
      // omits it today.
      if (
        k === 'address' &&
        isRecord(child) &&
        Object.hasOwn(child, 'street') &&
        isRecord(next) &&
        Object.keys(next).length === 0
      ) {
        continue
      }
      entries.push([k, next])
    }
    // fromEntries defines own properties, so a `__proto__` key stays data.
    return Object.fromEntries(entries)
  }
  return walk(value, '')
}

interface Schema {
  safeParse(v: unknown):
    | { success: true }
    | {
        success: false
        error: {
          issues: Array<{ path: ReadonlyArray<PropertyKey>; code: string }>
        }
      }
}

function schemaFor(name: string): Schema | null {
  const family = streetFamilyOf(name)
  if (family === 'district') return PerDistrictDataSchema
  if (family === 'revisions') {
    return name.includes('/analytics/') ? null : PerDistrictDataSchema
  }
  if (family !== 'clubs-by-region') return null
  if (name.endsWith('/world.json')) return ClubsByRegionWorldSchema
  if (name.endsWith('/world-points.json')) return ClubsByRegionWorldPointsSchema
  return ClubsByRegionShardSchema
}

const issueKeys = (schema: Schema, value: unknown): Set<string> => {
  const r = schema.safeParse(value)
  return new Set(
    r.success
      ? []
      : r.error.issues.map(i => `${i.path.map(String).join('.')}|${i.code}`)
  )
}

/** Issues the rewrite has that the original did not (#2097). */
function addsSchemaIssues(
  name: string,
  before: unknown,
  after: unknown
): boolean {
  const schema = schemaFor(name)
  if (!schema) return false
  const old = issueKeys(schema, before)
  return [...issueKeys(schema, after)].some(k => !old.has(k))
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

const parseText = (
  text: string
): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    // The parser's message quotes the input; it is dropped here.
    return { ok: false }
  }
}

export function rewriteStreetObject(
  stored: Buffer,
  name: string,
  opts: DiffOptions,
  /** Replaced only by tests, to prove each post-check holds on its own. */
  change: (value: unknown, round: boolean) => unknown = transform
): StreetOutcome {
  const skip = (reason: StreetSkipReason): StreetOutcome => ({
    kind: 'skip',
    reason,
  })
  const decoded = decodeStored(stored)
  if (decoded === null) return skip('gzip-error')
  const parsed = parseText(decoded.text)
  if (!parsed.ok) return skip('not-json')
  const value = parsed.value
  const found = countKeys(value)
  // The walk below reads exactly the census's shapes; anything else it
  // would pass through, so the object is refused.
  if (found.unrecognisedStreet > 0) return skip('unrecognised-street')
  if (opts.roundCoordinates && found.unrecognisedCoordinate > 0) {
    return skip('unrecognised-coordinate')
  }
  const streets = found.streetNonEmpty
  const coordinates = opts.roundCoordinates ? found.coordinatesOver3dp : 0
  if (streets === 0 && coordinates === 0) return { kind: 'clean' }
  const format = detectJsonFormat(decoded.data)
  if (format === null) return skip('format-not-reproducible')
  const next = change(value, opts.roundCoordinates)
  if (addsSchemaIssues(name, value, next)) return skip('schema-regression')

  const level = gzipLevel(stored)
  let bytes = Buffer.from(serialize(next, format), 'utf-8')
  for (let i = 0; i < decoded.layers; i++) bytes = gzipSync(bytes, { level })

  // The checks read the bytes to be written, not the object they came from.
  const check = decodeStored(bytes)
  const reparsed = check === null ? null : parseText(check.text)
  if (
    check === null ||
    reparsed === null ||
    !reparsed.ok ||
    check.layers !== decoded.layers
  ) {
    return skip('post-check-failed')
  }
  const left = countKeys(reparsed.value)
  if (
    left.streetNonEmpty !== 0 ||
    (opts.roundCoordinates && left.coordinatesOver3dp !== 0)
  ) {
    return skip('post-check-failed')
  }
  if (disallowedChanges(leafChanges(value, reparsed.value), opts).length > 0) {
    return skip('unexpected-change')
  }
  return { kind: 'rewrite', bytes, streets, coordinates }
}

// ── The run ──────────────────────────────────────────────────────────────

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
  /** What the file held when read, as the census counts it. */
  found?: KeyCounts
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

const STAMP = /^\d{8}T\d{6}Z$/

function countFound(stored: Buffer): KeyCounts | undefined {
  const decoded = decodeStored(stored)
  const parsed = decoded === null ? null : parseText(decoded.text)
  return parsed?.ok ? countKeys(parsed.value) : undefined
}

/** Keyed by the census's family names. */
function foundByFamily(
  rows: readonly StreetRow[]
): Record<string, StreetCounts> {
  const out: Record<string, StreetCounts> = {}
  const sorted = [...rows].sort((a, b) =>
    familyOf(a.path, 'all')!.localeCompare(familyOf(b.path, 'all')!)
  )
  for (const r of sorted) {
    const t = (out[familyOf(r.path, 'all')!] ??= {
      objectsWithStreet: 0,
      streetNonEmpty: 0,
      objectsWithCoordinatesOver3dp: 0,
      coordinates: 0,
      coordinatesOver3dp: 0,
      unrecognisedStreet: 0,
      unrecognisedCoordinate: 0,
    })
    const f = r.found
    if (!f) continue
    if (f.streetNonEmpty > 0) t.objectsWithStreet++
    if (f.coordinatesOver3dp > 0) t.objectsWithCoordinatesOver3dp++
    t.streetNonEmpty += f.streetNonEmpty
    t.coordinates += f.coordinates
    t.coordinatesOver3dp += f.coordinatesOver3dp
    t.unrecognisedStreet += f.unrecognisedStreet
    t.unrecognisedCoordinate += f.unrecognisedCoordinate
  }
  return out
}

async function rewriteOne(
  io: RewriteIo,
  meta: StoredObjectMeta,
  family: StreetFamily,
  opts: StreetRewriteOptions
): Promise<StreetRow> {
  const row: StreetRow = {
    path: meta.name,
    family,
    action: 'error',
    reason: '',
    streets: 0,
    coordinates: 0,
    bytes: 0,
    oldGeneration: meta.generation,
    oldMd5: meta.md5Hash ?? '',
    newGeneration: '',
    backupObject: '',
  }
  let original: Buffer
  try {
    original = await io.read(meta.name, meta.generation)
  } catch (err) {
    row.reason = failure('read', err)
    return row
  }
  const readMd5 = md5(original)
  if (meta.md5Hash !== undefined && readMd5 !== meta.md5Hash) {
    row.reason = 'read-md5-mismatch'
    return row
  }
  row.oldMd5 = readMd5
  row.found = countFound(original)
  const outcome = rewriteStreetObject(original, meta.name, opts)
  if (outcome.kind === 'clean') {
    row.action = 'clean'
    return row
  }
  if (outcome.kind === 'skip') {
    row.action = 'skipped'
    row.reason = outcome.reason
    return row
  }
  row.streets = outcome.streets
  row.coordinates = outcome.coordinates
  row.bytes = Number(meta.size ?? original.length)
  if (opts.dryRun) {
    row.action = 'planned'
    return row
  }

  if (opts.backup !== false) {
    const backupName = `${STREET_BACKUP_PREFIX}${opts.backupStamp}/prod/${meta.name}`
    row.backupObject = backupName
    let copy: StoredObjectMeta
    try {
      copy = await io.backup(meta.name, meta.generation, backupName)
    } catch (err) {
      row.action = 'backup-failed'
      row.reason =
        httpStatus(err) === 412 ? 'backup-exists' : failure('backup', err)
      return row
    }
    if (!backupMatches(meta, readMd5, copy)) {
      row.action = 'backup-failed'
      row.reason = 'backup-hash-mismatch'
      return row
    }
  }

  const wanted = preservedWriteMetadata(meta)
  let written: StoredObjectMeta
  try {
    written = await io.write(meta.name, outcome.bytes, wanted, meta.generation)
  } catch (err) {
    if (httpStatus(err) === 412) {
      row.action = 'precondition-failed'
      row.reason = 'generation-changed'
    } else {
      row.reason = failure('write', err)
    }
    return row
  }
  row.newGeneration = written.generation
  if (!sameMetadata(wanted, written)) {
    row.reason = 'written-metadata-differs'
    return row
  }
  if (written.md5Hash !== undefined && written.md5Hash !== md5(outcome.bytes)) {
    row.reason = 'written-md5-differs'
    return row
  }
  row.action = 'rewritten'
  return row
}

function totals(rows: readonly StreetRow[]): StreetTotals {
  const t: StreetTotals = {
    objects: 0,
    clean: 0,
    planned: 0,
    rewritten: 0,
    skipped: 0,
    backupFailed: 0,
    preconditionFailed: 0,
    errors: 0,
    streets: 0,
    coordinates: 0,
    bytes: 0,
  }
  for (const r of rows) {
    t.objects++
    if (r.action === 'clean') t.clean++
    else if (r.action === 'planned') t.planned++
    else if (r.action === 'rewritten') t.rewritten++
    else if (r.action === 'skipped') t.skipped++
    else if (r.action === 'backup-failed') t.backupFailed++
    else if (r.action === 'precondition-failed') t.preconditionFailed++
    else t.errors++
    if (r.action === 'planned' || r.action === 'rewritten') {
      t.streets += r.streets
      t.coordinates += r.coordinates
      t.bytes += r.bytes
    }
  }
  return t
}

const CSV_HEADER =
  'path,family,action,reason,streets,coordinates,bytes,oldGeneration,oldMd5,newGeneration,backupObject'

function renderCsv(rows: readonly StreetRow[]): string {
  const lines = [CSV_HEADER]
  for (const r of rows) {
    if (r.action === 'clean') continue
    lines.push(
      [
        r.path,
        r.family,
        r.action,
        r.reason,
        r.streets,
        r.coordinates,
        r.bytes,
        r.oldGeneration,
        r.oldMd5,
        r.newGeneration,
        r.backupObject,
      ].join(',')
    )
  }
  return lines.join('\n') + '\n'
}

function renderMarkdown(s: StreetSummary, rows: readonly StreetRow[]): string {
  const lines = [
    `## Street rewrite (#3593): ${s.dryRun ? 'dry run, nothing written' : 'writing run'}`,
    '',
    `Bucket \`${s.bucket}\`, dates ${s.from ?? 'start'} to ${s.to ?? 'end'}, families ${s.families}, ` +
      `coordinate rounding ${s.roundCoordinates ? 'on' : 'off'}. ${s.objectsInScope} objects in scope. Counts only; no value is shown.`,
    s.backupPrefix
      ? `Backups: \`gs://${BACKUP_BUCKET}/${s.backupPrefix}\``
      : 'Backups: none (dry run, or staging).',
    '',
    '| Family | Objects | Clean | Would change | Rewritten | Streets | Coordinate pairs | Bytes | Skipped | Backup failed | Generation changed | Errors |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  const row = (name: string, t: StreetTotals) =>
    lines.push(
      `| ${name} | ${t.objects} | ${t.clean} | ${t.planned} | ${t.rewritten} | ${t.streets} | ${t.coordinates} | ${t.bytes} | ${t.skipped} | ${t.backupFailed} | ${t.preconditionFailed} | ${t.errors} |`
    )
  for (const [name, t] of Object.entries(s.byFamily)) row(name, t)
  row('**total**', s.total)
  const reasons = new Map<string, number>()
  for (const r of rows) {
    if (r.action === 'skipped') {
      reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1)
    }
  }
  if (reasons.size > 0) {
    lines.push(
      '',
      'Skipped, by reason: ' +
        [...reasons].map(([r, n]) => `${r} ${n}`).join(', ') +
        '.'
    )
  }
  const found = foundByFamily(rows)
  const sum = (key: keyof StreetCounts) =>
    Object.values(found).reduce((n, t) => n + t[key], 0)
  lines.push(
    '',
    'What the files held when read, to compare with the census:',
    '',
    ...streetTable(found),
    '',
    `In all: ${sum('objectsWithStreet')} files with a street, ${sum('objectsWithCoordinatesOver3dp')} with a coordinate over 3 decimals.`
  )
  lines.push(
    '',
    'Every object that changes, or did not finish, is listed in `street-rewrite-objects.csv` in the run artifact.'
  )
  return lines.join('\n') + '\n'
}

export async function runStreetRewrite(
  io: RewriteIo,
  opts: StreetRewriteOptions
): Promise<{
  rows: StreetRow[]
  summary: StreetSummary
  markdown: string
  objectsCsv: string
}> {
  const bucket = io.bucket ?? PROD_BUCKET
  const backup = opts.backup !== false
  if (!backup && bucket !== STAGING_BUCKET) {
    throw new Error('only the staging bucket may run without a backup')
  }
  if (!opts.dryRun && backup && !STAMP.test(opts.backupStamp ?? '')) {
    throw new Error('a writing run needs a backup stamp YYYYMMDDTHHMMSSZ')
  }
  const prefix =
    opts.from !== null && opts.from === opts.to
      ? `snapshots/${opts.from}/`
      : 'snapshots/'
  opts.log(
    `[street-rewrite] ${opts.dryRun ? 'dry run' : 'WRITING RUN'} on gs://${bucket}, ` +
      `dates ${opts.from ?? 'start'} to ${opts.to ?? 'end'}, families ${opts.families}`
  )
  const scoped: Array<{ meta: StoredObjectMeta; family: StreetFamily }> = []
  for (const meta of await io.list(prefix)) {
    const family = streetFamilyOf(meta.name)
    if (family === null) continue
    if (opts.families !== 'all' && family !== opts.families) continue
    const date = snapshotDateOf(meta.name)
    if (opts.from !== null && date < opts.from) continue
    if (opts.to !== null && date > opts.to) continue
    scoped.push({ meta, family })
  }
  scoped.sort((a, b) =>
    a.meta.name < b.meta.name ? -1 : a.meta.name > b.meta.name ? 1 : 0
  )
  opts.log(`[street-rewrite] ${scoped.length} objects in scope`)

  let done = 0
  const rows = await pool(scoped, opts.concurrency ?? 16, async s => {
    const row = await rewriteOne(io, s.meta, s.family, opts)
    if (row.action !== 'clean' && row.action !== 'planned') {
      opts.log(
        `[street-rewrite] ${row.action} ${row.path}${row.reason ? ` (${row.reason})` : ''}`
      )
    }
    if (++done % 1000 === 0) {
      opts.log(`[street-rewrite] ${done}/${scoped.length}`)
    }
    return row
  })

  const byFamily: Record<string, StreetTotals> = {}
  for (const family of STREET_FAMILIES) {
    const own = rows.filter(r => r.family === family)
    if (own.length > 0) byFamily[family] = totals(own)
  }
  const summary: StreetSummary = {
    bucket,
    dryRun: opts.dryRun,
    from: opts.from,
    to: opts.to,
    families: opts.families,
    roundCoordinates: opts.roundCoordinates,
    backupPrefix:
      opts.dryRun || !backup
        ? null
        : `${STREET_BACKUP_PREFIX}${opts.backupStamp}/prod/`,
    objectsInScope: scoped.length,
    byFamily,
    total: totals(rows),
  }
  const t = summary.total
  opts.log(
    `[street-rewrite] done: ${t.planned} planned, ${t.rewritten} rewritten, ${t.clean} clean, ` +
      `${t.skipped} skipped, ${t.backupFailed} backup failed, ${t.preconditionFailed} generation changed, ${t.errors} errors`
  )
  return {
    rows,
    summary,
    markdown: renderMarkdown(summary, rows),
    objectsCsv: renderCsv(rows),
  }
}

// ── After-checks ─────────────────────────────────────────────────────────

/**
 * Objects the census still finds with a street (or, when rounding, a longer
 * coordinate). An `all` run counts every family, so a street in a file the
 * job does not know fails it.
 */
export function streetCensusRemaining(
  census: CensusSummary,
  families: FamilyInput,
  roundCoordinates: boolean
): {
  objects: number
  unrecognised: number
  errors: number
  byFamily: Record<string, number>
} {
  const byFamily: Record<string, number> = {}
  let objects = 0
  let unrecognised = 0
  for (const [name, t] of Object.entries(census.families)) {
    if (families !== 'all' && CENSUS_FAMILY[name] !== families) continue
    const n =
      t.objectsWithStreet +
      (roundCoordinates ? t.objectsWithCoordinatesOver3dp : 0)
    unrecognised +=
      (t.unrecognisedStreet ?? 0) +
      (roundCoordinates ? (t.unrecognisedCoordinate ?? 0) : 0)
    if (n === 0) continue
    byFamily[name] = n
    objects += n
  }
  return { objects, unrecognised, errors: census.errors, byFamily }
}

export type CdnFetch = (
  url: string
) => Promise<{ status: number; generation: string | null; bytes: Buffer }>

/** First, middle and last rewritten object, as the CDN serves them now. */
export async function checkCdn(
  objectsCsv: string,
  cdnBase: string,
  fetchObject: CdnFetch,
  roundCoordinates = false
): Promise<{ checked: number; failed: number; markdown: string }> {
  const [header = '', ...lines] = objectsCsv.trim().split('\n')
  const columns = header.split(',')
  const at = (line: string, column: string): string =>
    line.split(',')[columns.indexOf(column)] ?? ''
  const rewritten = lines.filter(l => at(l, 'action') === 'rewritten')
  const sample = [
    ...new Set(
      [0, Math.floor(rewritten.length / 2), rewritten.length - 1]
        .map(i => rewritten[i])
        .filter((l): l is string => l !== undefined)
    ),
  ]
  const results: string[] = []
  let failed = 0
  for (const line of sample) {
    const path = at(line, 'path')
    let verdict: string
    try {
      const res = await fetchObject(`${cdnBase}/${path}`)
      if (res.status !== 200) verdict = `HTTP ${res.status}`
      else if (res.generation !== at(line, 'newGeneration')) {
        verdict = 'not the new generation'
      } else {
        const left = countKeys(parseObject(res.bytes))
        verdict =
          left.street + left.unrecognisedStreet > 0
            ? 'still has a street key'
            : roundCoordinates && left.coordinatesOver3dp > 0
              ? 'still has a long coordinate'
              : 'ok'
      }
    } catch (err) {
      verdict = err instanceof Error ? err.name : typeof err
    }
    if (verdict !== 'ok') failed++
    results.push(`- ${path}: ${verdict}`)
  }
  const markdown =
    [
      '## CDN check after the purge (#3593)',
      '',
      sample.length === 0
        ? 'No rewritten object to fetch.'
        : `${sample.length - failed} of ${sample.length} sampled objects are served clean.`,
      ...results,
    ].join('\n') + '\n'
  return { checked: sample.length, failed, markdown }
}

// ── Arguments ────────────────────────────────────────────────────────────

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

/** A YYYY-MM-DD date that exists. */
export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const t = Date.parse(`${value}T00:00:00Z`)
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === value
}

/**
 * "Re-run failed jobs" replays the old workflow, which restores with no
 * census, for longer than the restore's 13-day limit allows.
 */
const RERUN_DAYS = 13

/** Why a prod write is refused today, or null. */
function prodWriteRefusal(
  gate: StreetGate,
  roundCoordinates: boolean
): string | null {
  const { checkSince, today } = gate
  if (!gate.forwardRoundingMerged) {
    return 'a prod write waits for the forward rounding change (FORWARD_ROUNDING_MERGED)'
  }
  if (checkSince === null) {
    return 'a prod write is refused while the post-restore check is off (POST_RESTORE_CHECK_SINCE)'
  }
  if (!isRealDate(checkSince) || checkSince > today) {
    return 'POST_RESTORE_CHECK_SINCE is not a past date'
  }
  if (!roundCoordinates) {
    return 'a prod write rounds coordinates in the same pass (--round-coordinates)'
  }
  // Anything but the two modes that restore nothing counts as execute.
  const restores = !['off', 'dry-run'].includes(gate.autoRestore ?? '')
  const days = (Date.parse(today) - Date.parse(checkSince)) / 86_400_000
  if (restores && days <= RERUN_DAYS) {
    return `DATA_AUTO_RESTORE can restore: wait until more than ${RERUN_DAYS} days after ${checkSince}`
  }
  return null
}

/** Our own usage text on refusal; never text from an input file. */
/** What a prod write depends on. */
export interface StreetGate {
  forwardRoundingMerged: boolean
  checkSince: string | null
  /** The DATA_AUTO_RESTORE repository variable, as read. */
  autoRestore: string | undefined
  /** YYYY-MM-DD, UTC. */
  today: string
}

export const currentGate = (): StreetGate => ({
  forwardRoundingMerged: FORWARD_ROUNDING_MERGED,
  checkSince: POST_RESTORE_CHECK_SINCE,
  autoRestore: process.env['DATA_AUTO_RESTORE'],
  today: new Date().toISOString().slice(0, 10),
})

export function parseStreetArgs(
  argv: readonly string[],
  gate: StreetGate = currentGate()
): { ok: true; args: StreetArgs } | { ok: false; usage: string } {
  const refuse = (usage: string) => ({ ok: false as const, usage })
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
  }
  const from = value('--from') || null
  const to = value('--to') || null
  for (const d of [from, to]) {
    if (d !== null && !isRealDate(d)) {
      return refuse('dates must be real dates, YYYY-MM-DD')
    }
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
  const target = STREET_TARGETS[name]
  const noBackup = argv.includes('--no-backup')
  if (noBackup === target.backup) {
    return refuse('--no-backup goes with --bucket staging, and only with it')
  }
  const families = value('--families') || 'all'
  if (
    families !== 'all' &&
    !(STREET_FAMILIES as readonly string[]).includes(families)
  ) {
    return refuse(`--families must be all or ${STREET_FAMILIES.join(', ')}`)
  }
  const roundCoordinates = argv.includes('--round-coordinates')
  if (roundCoordinates && !gate.forwardRoundingMerged) {
    return refuse(
      '--round-coordinates is off until the forward rounding change is merged'
    )
  }
  const execute = argv.includes('--execute')
  if (execute && families === 'clubs-by-region' && !roundCoordinates) {
    return refuse('clubs-by-region has no street; it needs --round-coordinates')
  }
  if (execute && name === 'prod') {
    const why = prodWriteRefusal(gate, roundCoordinates)
    if (why !== null) return refuse(why)
  }
  if (execute && value('--confirm') !== target.confirm) {
    return refuse(`--execute on ${name} needs the confirmation phrase`)
  }
  if (
    execute &&
    roundCoordinates &&
    value('--confirm-rounding') !== target.confirmRounding
  ) {
    return refuse(`rounding on ${name} needs its own confirmation phrase`)
  }
  const stamp = value('--backup-stamp') ?? ''
  if (execute && target.backup && !STAMP.test(stamp)) {
    return refuse('--execute needs --backup-stamp YYYYMMDDTHHMMSSZ (UTC)')
  }
  return {
    ok: true,
    args: {
      target: name,
      from,
      to,
      families: families as FamilyInput,
      execute,
      roundCoordinates,
      backupStamp: execute && target.backup ? stamp : null,
      outDir,
      checkCensus: value('--check-census') ?? null,
      checkCdn: value('--check-cdn') ?? null,
    },
  }
}
