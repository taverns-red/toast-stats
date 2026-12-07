/**
 * Scoped promotion — the plan (#1763, ADR-015 P6, migration step 5).
 *
 * Promotion copies exactly the objects this run wrote (the run manifest,
 * `runs/<run_id>/written.jsonl`, #1762) under the promoted prefixes, for the
 * dates the gates passed, instead of rsyncing four whole prefixes. Pure; the
 * I/O lives in scripts/promote-run-manifest.ts.
 *
 * Design decisions (each pinned in __tests__/manifestPromotion.test.ts):
 *
 * - **Allow-list.** A path is promotable only under PROMOTED_PREFIXES, the
 *   same constant the content gate reads by, so every promoted object was
 *   read by a gate in this run. Stores (club-trends/, club-race/, the awards
 *   file, D3/D4), raw inputs (raw-csv/, raw-fac/), derived/ and runs/ are
 *   never promoted. Staging path == prod path: there is no rename layer, so
 *   the prod twin of every promoted object equals the staged one.
 * - **Date-scoped vs global.** `snapshots/<date>/…` belongs to its date.
 *   `v1/`, `config/` and `time-series/` are global: they aggregate over every
 *   staged date. A held date holds itself, and — because a global computed
 *   from it would ship its values — every global too. Passing dates still
 *   promote (they are not yet indexed if new; re-derived files of an indexed
 *   date update in place, as the value gate approved).
 * - **No dangling index entries.** Globals also hold when staging's date
 *   index (v1/dates.json + v1/latest.json) names a date prod does not have
 *   and this run does not promote — e.g. a date an earlier run left held.
 *   Promoting the index would point the frontend at a missing directory.
 *   Remedy: re-derive that date (it then promotes through its own gates).
 * - **Order.** Dates first, then globals, then the entry phase: the index
 *   of a sharded object (the club-district history index, #1782) after its
 *   shards, a month end's reconciliation revision index (#2475) after its
 *   revisions/<asOf>/ files, and the v1/ entry points (dates.json,
 *   latest.json) last, so prod never references an object the promotion has
 *   not yet written (R15: the strongest signal last).
 * - **A revision index names only what prod holds (#3495).** A held daily
 *   can leave a revisions/<asOf>/ folder and its index entry in staging; a
 *   later run rewrites the index but promotes only its own folder. So a
 *   promoted revision index is checked first: every file staging's index
 *   names must be in prod or copied by this run, else the index holds
 *   (fail closed on an unreadable side). The held files are never carried:
 *   no gate of this run read them.
 * - **Additive, except a prune reconcile's deletes.** Nothing is renamed in
 *   prod, and nothing is deleted unless the run passes a delete manifest
 *   (the prune reconcile's plan, #1767, ADR-015 step 9): dated prefixes
 *   under the prune-deletable layers only (#1132), never a date the run
 *   writes. They are removed last, after the entry points, and only when
 *   the globals promoted and the run wrote the v1/ entry points, so prod's
 *   index stops naming a date before its directory goes. A staging index
 *   that still names a deleted date holds the globals and the deletes.
 * - **The education rollup (#2222).** `derived/education-rollup/` is not
 *   a promoted prefix: the pipeline's own promote never copies it (a
 *   rebuild's build is in its run manifest, unchecked against its reports
 *   date). Only the report-sidecar promotion passes `educationRollup`, from
 *   a manifest scripts/lib/educationRollupPlan.ts planned (held unless its
 *   reports date is in prod). It is neither dated nor global: no date or
 *   index verdict holds it, only a missing completeness verdict. Its years
 *   are copied in their own phase, after the globals, and its index in the
 *   entry phase, so prod never names a year it does not hold (R15).
 * - **The district share cards (#2304).** `og/v1/district/<id>.png` is not
 *   a promoted prefix either. Only the og-cards job passes `ogCards`, on
 *   its own manifest and a verdict that passes only when prod serves the
 *   exact rankings and awards the cards were drawn from. Neither dated nor
 *   global; copied in their own phase. Anything else under `og/` throws.
 * - **Fail closed.** A malformed path (wildcard, `..`, an undated
 *   snapshots/ object) throws; a missing completeness verdict holds
 *   everything; an unreadable index or prod listing holds the globals.
 */

import { PROMOTED_PREFIXES } from './promotionContentGate.js'
import {
  EDUCATION_ROLLUP_INDEX_PATH,
  RECONCILIATION_REVISIONS_DIR,
  RECONCILIATION_REVISION_INDEX_FILE_NAME,
  ReconciliationRevisionIndexSchema,
  reconciliationRevisionDistrictPath,
} from '@taverns-red/shared-contracts'
import { isEducationRollupObject } from './educationRollupPlan.js'
import { isOgDistrictCardPath, OG_PREFIX } from './ogCardPaths.js'
import { assertPruneDeletionScope } from './pruneGcsDeletions.js'
import { latestByPath, type RunManifestEntry } from './runManifest.js'

/** The frontend's entry points: copied last, in their own `cp`. */
export const ENTRY_POINT_PATHS = ['v1/dates.json', 'v1/latest.json'] as const

/**
 * Indexes that name sibling shards (#1782): copied in the entry phase, after
 * every globals batch has written the shards, and before the v1/ entry
 * points (their directories sort first; the entry phase runs one `cp` at a
 * time).
 */
export const SHARD_INDEX_PATHS = [
  'config/club-district-history/index.json',
] as const

/** Sources per `gcloud storage cp` call (well under ARG_MAX). */
export const MAX_SOURCES_PER_COPY = 500

export type PromotionClass =
  | { kind: 'date'; date: string }
  | { kind: 'global' }
  | { kind: 'education-rollup' }
  | { kind: 'og-card' }
  | { kind: 'excluded'; reason: string }

const EDUCATION_ROLLUP_DIR = 'derived/education-rollup/'
/** The timelines (#2591) promote with the rollup, from the same plan. */
const EDUCATION_TIMELINE_DIR = 'derived/education-timeline/'
const DATED = /^snapshots\/(\d{4}-\d{2}-\d{2})\/[^/]/
/** `snapshots/<monthEnd>/revisions/index.json` (#2475). */
const REVISION_INDEX = new RegExp(
  `^snapshots/\\d{4}-\\d{2}-\\d{2}/${RECONCILIATION_REVISIONS_DIR}/${RECONCILIATION_REVISION_INDEX_FILE_NAME.replace('.', '\\.')}$`
)
/** True for `snapshots/<monthEnd>/revisions/index.json` (#2475). */
export function isRevisionIndexPath(path: string): boolean {
  return REVISION_INDEX.test(path)
}

/** The rankings copy a revision holds when its index entry says `rankings`. */
const REVISION_RANKINGS_FILE_NAME = 'all-districts-rankings.json'

/**
 * Every object a revision index names (#3495): each revision's
 * `district_<id>.json` per `successfulDistricts`, and its rankings copy when
 * flagged. Full paths, for the index at `indexPath`. Throws when the index
 * does not parse or names another month end.
 */
export function revisionIndexObjects(
  indexPath: string,
  json: string
): string[] {
  const monthEnd = /^snapshots\/(\d{4}-\d{2}-\d{2})\//.exec(indexPath)?.[1]
  if (!monthEnd || !REVISION_INDEX.test(indexPath)) {
    throw new Error(`${indexPath} is not a revision index path`)
  }
  const index = ReconciliationRevisionIndexSchema.parse(JSON.parse(json))
  if (index.monthEnd !== monthEnd) {
    throw new Error(
      `${indexPath} names month end ${index.monthEnd}, not ${monthEnd}`
    )
  }
  return index.revisions.flatMap(r => [
    ...r.successfulDistricts.map(id =>
      reconciliationRevisionDistrictPath(monthEnd, r.asOf, id)
    ),
    ...(r.rankings
      ? [
          `snapshots/${monthEnd}/${RECONCILIATION_REVISIONS_DIR}/${r.asOf}/${REVISION_RANKINGS_FILE_NAME}`,
        ]
      : []),
  ])
}

/**
 * What a revision index this run would promote needs checked (#3495): the
 * objects staging's index names, and the objects prod holds under that
 * month end's revisions/. null = could not be read.
 */
export interface RevisionIndexCheck {
  named: readonly string[] | null
  prodHas: ReadonlySet<string> | null
}

/** Characters an object path may hold here; no gcloud wildcard (`*?[]`). */
const SAFE_PATH = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/

export function classifyPromotionPath(path: string): PromotionClass {
  if (
    !SAFE_PATH.test(path) ||
    path.split('/').some(s => s === '..' || s === '.')
  ) {
    throw new Error(`refusing to promote '${path}': not a plain object path`)
  }
  if (
    path.startsWith(EDUCATION_ROLLUP_DIR) ||
    path.startsWith(EDUCATION_TIMELINE_DIR)
  ) {
    if (!isEducationRollupObject(path)) {
      throw new Error(
        `refusing to promote '${path}': under ${EDUCATION_ROLLUP_DIR} only <PY>.json and index.json are, and under ${EDUCATION_TIMELINE_DIR} only <PY>/{world,region-<n>,district-<id>}.json`
      )
    }
    return { kind: 'education-rollup' }
  }
  if (path.startsWith(OG_PREFIX)) {
    if (!isOgDistrictCardPath(path)) {
      throw new Error(
        `refusing to promote '${path}': under ${OG_PREFIX} only og/v1/district/<id>.png is`
      )
    }
    return { kind: 'og-card' }
  }
  const prefix = PROMOTED_PREFIXES.find(p => path.startsWith(p))
  if (!prefix) {
    return {
      kind: 'excluded',
      reason: 'internal to staging (not under a promoted prefix)',
    }
  }
  if (prefix === 'snapshots/') {
    const m = DATED.exec(path)
    if (!m) {
      throw new Error(
        `refusing to promote '${path}': snapshots/ objects must be under a date`
      )
    }
    return { kind: 'date', date: m[1]! }
  }
  return { kind: 'global' }
}

/** The completeness gate result fields this reads (see dateCompletenessGate). */
export interface CompletenessVerdict {
  promote: boolean
  heldDates?: string[]
}

export interface HeldDates {
  /** true: hold every object (the gate could not judge per date). */
  all: boolean
  dates: string[]
}

export function resolveHeldDates(
  verdict: CompletenessVerdict | null
): HeldDates {
  if (!verdict) return { all: true, dates: [] }
  if (verdict.promote) return { all: false, dates: [] }
  const dates = [...new Set(verdict.heldDates ?? [])].sort()
  return dates.length > 0 ? { all: false, dates } : { all: true, dates: [] }
}

export interface PromotionInputs {
  entries: readonly RunManifestEntry[]
  held: HeldDates
  /** Dates staging's v1/dates.json + v1/latest.json name; null = unreadable. */
  indexDates: readonly string[] | null
  /** Dates prod has a snapshots/<date>/ directory for; null = unreadable. */
  prodDates: ReadonlySet<string> | null
  /**
   * Prod prefixes to delete after the copies (`raw-csv/<date>`,
   * `snapshots/<date>`): the prune reconcile's plan (#1767). Omitted in
   * every other mode.
   */
  deletes?: readonly string[]
  /**
   * Per revision index path (#3495): what staging's index names and what
   * prod holds. A promoted index with no check here, an unreadable side, or
   * a named object that is neither in prod nor copied by this run is held:
   * an earlier, held run can leave a revision in staging's index that prod
   * never got.
   */
  revisionIndexChecks?: ReadonlyMap<string, RevisionIndexCheck>
  /**
   * Promote the education rollup (#2222): the report-sidecar promotion
   * only. Omitted, its objects are excluded.
   */
  educationRollup?: boolean
  /**
   * Promote the district share cards (#2304): the og-cards job only, on
   * its own manifest and source-data verdict. Omitted, they are excluded.
   */
  ogCards?: boolean
  /**
   * Withhold v1/latest.json when this promotion promotes a date and its
   * globals: promote-reports moves it after the sidecars (`latestPointer`).
   * Pinned by promoteRunManifest.test.ts and dataPipelineLatestAfterSidecars.test.ts.
   */
  deferLatest?: boolean
  /**
   * Move only v1/latest.json, as promote-reports' last step. `date` is what
   * staging's latest.json names (null throws); the date must be one of
   * `promotedDates` and not held by the verdict, else it is held.
   * Pinned by promoteRunManifest.test.ts.
   */
  latestPointer?: {
    date: string | null
    promotedDates: readonly string[]
  }
}

export type CopyPhase = 'dates' | 'globals' | 'rollup' | 'og' | 'entry'

export interface CopyBatch {
  phase: CopyPhase
  /** Destination directory, with a trailing slash (the `cp` container). */
  dir: string
  paths: string[]
}

export interface PromotionPlan {
  promotedDates: string[]
  heldDates: string[]
  /** Set when nothing at all is promoted; the reason. */
  heldAll: string | null
  globals: { promote: boolean; reason: string; paths: string[] }
  /** Promotable objects not copied (held), with why. */
  held: Array<{ path: string; reason: string }>
  /** Manifest objects that are never promoted, with why. */
  excluded: Array<{ path: string; reason: string }>
  batches: CopyBatch[]
  objectCount: number
  /** Prod prefixes removed after the entry phase (#1767). */
  deletes: { promote: boolean; reason: string; paths: string[] }
  /** Objects this promotion leaves for a later one (#3183), with why. */
  deferred: Array<{ path: string; reason: string }>
}

export const LATEST_POINTER_PATH = 'v1/latest.json'

function planLatestPointer(inputs: PromotionInputs): PromotionPlan {
  const { date, promotedDates } = inputs.latestPointer!
  const paths = [...latestByPath(inputs.entries).keys()]
  const wrote = paths.includes(LATEST_POINTER_PATH)
  const excluded = paths
    .filter(p => p !== LATEST_POINTER_PATH)
    .sort()
    .map(path => ({
      path,
      reason: 'only v1/latest.json moves in this promotion (#3183)',
    }))
  let heldAll: string | null = null
  if (wrote) {
    if (inputs.held.all) {
      heldAll =
        'no sidecar verdict (missing, unreadable or it could not run): v1/latest.json stays on the previous date'
    } else if (date === null) {
      throw new Error(
        "staging's v1/latest.json could not be read: it stays on the previous date"
      )
    } else if (!promotedDates.includes(date)) {
      heldAll = `${date} is not a date this run promoted: v1/latest.json stays on the previous date`
    } else if (inputs.held.dates.includes(date)) {
      heldAll = `${date} is held, so its report sidecars are not in prod: v1/latest.json stays on the previous date`
    }
  }
  const batches: CopyBatch[] =
    wrote && heldAll === null ? batch('entry', [LATEST_POINTER_PATH]) : []
  return {
    promotedDates: [],
    heldDates: [],
    heldAll,
    globals: { promote: true, reason: 'not applicable', paths: [] },
    held: [],
    excluded,
    batches,
    objectCount: batches.reduce((n, b) => n + b.paths.length, 0),
    deletes: { promote: false, reason: 'no deletes requested', paths: [] },
    deferred: [],
  }
}

function dirOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1)
}

function batch(phase: CopyPhase, paths: readonly string[]): CopyBatch[] {
  const byDir = new Map<string, string[]>()
  for (const p of [...paths].sort()) {
    const d = dirOf(p)
    byDir.set(d, [...(byDir.get(d) ?? []), p])
  }
  const out: CopyBatch[] = []
  for (const dir of [...byDir.keys()].sort()) {
    const all = byDir.get(dir)!
    for (let i = 0; i < all.length; i += MAX_SOURCES_PER_COPY) {
      out.push({ phase, dir, paths: all.slice(i, i + MAX_SOURCES_PER_COPY) })
    }
  }
  return out
}

function globalsVerdict(
  inputs: PromotionInputs,
  promotedDates: readonly string[],
  deletedSnapshotDates: readonly string[]
): { promote: boolean; reason: string } {
  if (inputs.held.dates.length > 0) {
    return {
      promote: false,
      reason: `held with date(s) ${inputs.held.dates.join(', ')}: the globals aggregate over every staged date`,
    }
  }
  if (!inputs.indexDates) {
    return {
      promote: false,
      reason: "staging's v1/dates.json or v1/latest.json could not be read",
    }
  }
  if (!inputs.prodDates) {
    return {
      promote: false,
      reason: "prod's snapshots/ listing could not be read",
    }
  }
  const indexedDeletes = deletedSnapshotDates
    .filter(d => inputs.indexDates!.includes(d))
    .sort()
  if (indexedDeletes.length > 0) {
    return {
      promote: false,
      reason:
        `staging's date index still names ${indexedDeletes.join(', ')}, which this run deletes from prod ` +
        '— regenerate the index after the staging prune',
    }
  }
  const promoted = new Set(promotedDates)
  const dangling = [...new Set(inputs.indexDates)]
    .filter(d => !inputs.prodDates!.has(d) && !promoted.has(d))
    .sort()
  if (dangling.length > 0) {
    return {
      promote: false,
      reason:
        dangling
          .map(d => `date ${d} is in staging dates.json but not in prod`)
          .join('; ') +
        ' and this run does not promote it — prune it from staging and ' +
        'regenerate the index (a restore removed it from prod), or re-derive ' +
        'it so it promotes through its own gates; see "Staging after a ' +
        'restore" in docs/runbooks/data-restore.md',
    }
  }
  return {
    promote: true,
    reason:
      'no held dates; every indexed date is in prod or promoted by this run',
  }
}

/**
 * Why a promoted revision index holds (#3495), or null when every object it
 * names is in prod or copied by this run. Fails closed on a missing or
 * unreadable check.
 */
function revisionIndexHold(
  check: RevisionIndexCheck | undefined,
  copied: ReadonlySet<string>
): string | null {
  if (!check) return 'its named revision files were not checked against prod'
  if (!check.named) return "staging's revision index could not be read"
  if (!check.prodHas) return "prod's revisions/ listing could not be read"
  const missing = check.named.filter(
    p => !check.prodHas!.has(p) && !copied.has(p)
  )
  if (missing.length === 0) return null
  return (
    `it names ${missing.length} file(s) prod does not hold and this run does not promote ` +
    `(${missing.join(', ')}): an earlier, held run wrote them to staging. ` +
    'Check them and copy them to prod; the next run that writes the index then promotes it'
  )
}

const DELETED_SNAPSHOT_DATE = /^snapshots\/(\d{4}-\d{2}-\d{2})$/
const DELETED_DATE = /^[^/]+\/(\d{4}-\d{2}-\d{2})$/

/** Validated, sorted, unique delete prefixes; throws on any out of scope. */
function resolveDeletes(deletes: readonly string[] | undefined): string[] {
  const paths = [...new Set(deletes ?? [])].sort()
  assertPruneDeletionScope(paths)
  return paths
}

function deletesVerdict(
  paths: readonly string[],
  globals: { promote: boolean; reason: string },
  globalPaths: readonly string[]
): { promote: boolean; reason: string } {
  if (paths.length === 0) {
    return { promote: false, reason: 'no deletes requested' }
  }
  const missing = ENTRY_POINT_PATHS.filter(p => !globalPaths.includes(p))
  if (missing.length > 0) {
    return {
      promote: false,
      reason: `the run did not write ${missing.join(' and ')}: prod's index would still name the deleted dates`,
    }
  }
  if (!globals.promote) {
    return {
      promote: false,
      reason: `the regenerated index did not promote (${globals.reason}): prod's index would still name the deleted dates`,
    }
  }
  return {
    promote: true,
    reason: "after the regenerated index: prod's index no longer names them",
  }
}

export function planManifestPromotion(inputs: PromotionInputs): PromotionPlan {
  if (inputs.latestPointer) return planLatestPointer(inputs)
  const deletePaths = resolveDeletes(inputs.deletes)
  const deletedSnapshotDates = deletePaths
    .map(p => DELETED_SNAPSHOT_DATE.exec(p)?.[1])
    .filter((d): d is string => d !== undefined)
  const latest = [...latestByPath(inputs.entries).keys()].sort()
  const excluded: PromotionPlan['excluded'] = []
  const dated = new Map<string, string[]>()
  const globalPaths: string[] = []
  const rollupPaths: string[] = []
  const ogPaths: string[] = []
  for (const p of latest) {
    const c = classifyPromotionPath(p)
    if (c.kind === 'excluded') excluded.push({ path: p, reason: c.reason })
    else if (c.kind === 'education-rollup') {
      if (inputs.educationRollup) rollupPaths.push(p)
      else
        excluded.push({
          path: p,
          reason:
            'the education rollup promotes only through the report-sidecar manifest, after its reports-date check (#2222)',
        })
    } else if (c.kind === 'og-card') {
      if (inputs.ogCards) ogPaths.push(p)
      else
        excluded.push({
          path: p,
          reason:
            'district share cards promote only through the og-cards job, after its source-data gate (#2304)',
        })
    } else if (c.kind === 'global') globalPaths.push(p)
    else dated.set(c.date, [...(dated.get(c.date) ?? []), p])
  }
  const deletedDates = new Set(deletePaths.map(p => DELETED_DATE.exec(p)![1]!))
  const both = [...dated.keys()].filter(d => deletedDates.has(d)).sort()
  if (both.length > 0) {
    throw new Error(
      `refusing to promote: the run both writes and deletes ${both.join(', ')}`
    )
  }

  if (inputs.held.all) {
    const reason =
      'the completeness gate gave no per-date verdict (missing, unreadable or it could not run): nothing is promoted'
    return {
      promotedDates: [],
      heldDates: [...dated.keys()].sort(),
      heldAll: reason,
      globals: { promote: false, reason, paths: globalPaths },
      held: [
        ...[...dated.values()].flat(),
        ...globalPaths,
        ...rollupPaths,
        ...ogPaths,
      ]
        .sort()
        .map(path => ({ path, reason })),
      excluded,
      batches: [],
      objectCount: 0,
      deletes: {
        promote: false,
        reason: deletePaths.length > 0 ? reason : 'no deletes requested',
        paths: deletePaths,
      },
      deferred: [],
    }
  }

  const heldSet = new Set(inputs.held.dates)
  const promotedDates = [...dated.keys()].filter(d => !heldSet.has(d)).sort()
  const heldDates = [...dated.keys()].filter(d => heldSet.has(d)).sort()
  const globals = globalsVerdict(inputs, promotedDates, deletedSnapshotDates)

  const held: PromotionPlan['held'] = []
  for (const d of heldDates) {
    for (const p of dated.get(d)!) {
      held.push({ path: p, reason: `date ${d} held by the completeness gate` })
    }
  }
  const entry = new Set<string>([...SHARD_INDEX_PATHS, ...ENTRY_POINT_PATHS])
  // A promoted month end's reconciliation revision index (#2475) names its
  // revisions/<asOf>/ files: it goes in the sequential entry phase, after
  // every dates batch has landed and before the v1/ entry points (R15). It
  // is date-scoped, so it promotes with its date whatever the globals do.
  const datePaths = (d: string) =>
    dated.get(d)!.filter(p => !REVISION_INDEX.test(p))
  const copiedDatePaths = new Set(promotedDates.flatMap(datePaths))
  const revisionIndexes = promotedDates
    .flatMap(d => dated.get(d)!.filter(p => REVISION_INDEX.test(p)))
    .filter(p => {
      const reason = revisionIndexHold(
        inputs.revisionIndexChecks?.get(p),
        copiedDatePaths
      )
      if (reason) held.push({ path: p, reason })
      return reason === null
    })
  const batches: CopyBatch[] = [
    ...promotedDates.flatMap(d => batch('dates', datePaths(d))),
    ...batch('entry', revisionIndexes),
  ]
  const deferred: PromotionPlan['deferred'] = []
  if (globals.promote) {
    const withhold =
      inputs.deferLatest === true &&
      promotedDates.length > 0 &&
      globalPaths.includes(LATEST_POINTER_PATH)
    if (withhold) {
      deferred.push({
        path: LATEST_POINTER_PATH,
        reason:
          "left for promote-reports, which moves it after this run's report sidecars are in prod (#3183)",
      })
    }
    batches.push(
      ...batch(
        'globals',
        globalPaths.filter(p => !entry.has(p))
      )
    )
    batches.push(
      ...batch(
        'entry',
        globalPaths.filter(
          p => entry.has(p) && !(withhold && p === LATEST_POINTER_PATH)
        )
      )
    )
  } else {
    for (const p of globalPaths) held.push({ path: p, reason: globals.reason })
  }
  // The education rollup (#2222): its years, then its index, alone.
  batches.push(
    ...batch(
      'rollup',
      rollupPaths.filter(p => p !== EDUCATION_ROLLUP_INDEX_PATH)
    ),
    ...batch(
      'entry',
      rollupPaths.filter(p => p === EDUCATION_ROLLUP_INDEX_PATH)
    ),
    // The district share cards (#2304): a flat set, no index, alone.
    ...batch('og', ogPaths)
  )

  return {
    promotedDates,
    heldDates,
    heldAll: null,
    globals: { ...globals, paths: globalPaths },
    held,
    excluded,
    batches,
    objectCount: batches.reduce((n, b) => n + b.paths.length, 0),
    deletes: {
      ...deletesVerdict(deletePaths, globals, globalPaths),
      paths: deletePaths,
    },
    deferred,
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** Dates named by v1/dates.json (`dates[]`) and v1/latest.json. Throws on shape. */
export function parseIndexDates(
  datesJson: string,
  latestJson: string
): string[] {
  const dates = (JSON.parse(datesJson) as { dates?: unknown }).dates
  if (
    !Array.isArray(dates) ||
    !dates.every(d => typeof d === 'string' && DATE.test(d))
  ) {
    throw new Error('v1/dates.json: `dates` is not a list of YYYY-MM-DD')
  }
  const latest = (JSON.parse(latestJson) as { latestSnapshotDate?: unknown })
    .latestSnapshotDate
  if (typeof latest !== 'string' || !DATE.test(latest)) {
    throw new Error('v1/latest.json: latestSnapshotDate is not YYYY-MM-DD')
  }
  return [...new Set([...(dates as string[]), latest])].sort()
}

/** Date directories in a `gcloud storage ls gs://<b>/snapshots/` listing. */
export function parseSnapshotDateListing(ls: string): Set<string> {
  const out = new Set<string>()
  for (const line of ls.split('\n')) {
    const m = /^gs:\/\/[^/]+\/snapshots\/(\d{4}-\d{2}-\d{2})\/$/.exec(
      line.trim()
    )
    if (m) out.add(m[1]!)
  }
  return out
}

/**
 * The dry run: one tab-separated line per object, in copy order —
 * `copy\t<phase>\t<gs://src>\t<gs://dst>`, then `delete\t<gs://prod/prefix/>`
 * for each planned delete (#1767), then `hold\t<path>\t<reason>` (a held
 * delete as `hold\t<prefix>/\t<reason>`) and `skip\t<path>\t<reason>` for
 * everything in the manifest not copied.
 */
export function formatPromotionPlan(
  plan: PromotionPlan,
  staging: string,
  prod: string
): string {
  const lines: string[] = []
  for (const b of plan.batches) {
    for (const p of b.paths) {
      lines.push(`copy\t${b.phase}\tgs://${staging}/${p}\tgs://${prod}/${p}`)
    }
  }
  for (const d of plan.deletes.paths) {
    lines.push(
      plan.deletes.promote
        ? `delete\tgs://${prod}/${d}/`
        : `hold\t${d}/\t${plan.deletes.reason}`
    )
  }
  for (const d of plan.deferred) lines.push(`defer\t${d.path}\t${d.reason}`)
  for (const h of plan.held) lines.push(`hold\t${h.path}\t${h.reason}`)
  for (const e of plan.excluded) lines.push(`skip\t${e.path}\t${e.reason}`)
  return lines.join('\n') + '\n'
}
