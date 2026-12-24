/**
 * Pre-promotion content gate — pure decision logic (#1715, plan S1-4).
 *
 * The count gate checks two integers and the value gate digests one file per
 * date; promotion then rsyncs the promoted prefixes wholesale. Three corrupt
 * promotions passed that way (#1702: nested-gzip time-series; #1704: every
 * district's `priorYearAvgClubSize` null). This gate reads the objects
 * promotion is about to copy — staging objects that differ from prod — the
 * way a browser reads them, and holds promotion (decision D8) when any fails:
 *
 * - **Bytes.** Exactly one gzip layer is peeled, and only when the object is
 *   stored `Content-Encoding: gzip` (what `curl --compressed` / a browser
 *   does). Anything still gzip after that is nested gzip.
 * - **Parse.** `JSON.parse`, plus the shared-contracts schema where one
 *   exists (time-series), via the S1-5 CDN-canary decoder.
 * - **Shape.** Per kind; see `checkObject`. Every rule is chosen so
 *   legitimate data never trips it (see the notes on each).
 *
 * No I/O here — `scripts/promotion-content-gate.ts` lists, reads and emits.
 */

import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'
import {
  CLUB_STANDING_FILE_NAME,
  CLUB_STANDING_LATEST_PATH,
  CLUB_STANDING_SCHEMA_VERSION,
  ClubStandingLatestSchema,
  ClubStandingSchema,
  clubStandingPath,
  CLUBS_BY_REGION_DIR,
  CLUBS_BY_REGION_UNASSIGNED,
  ClosedClubNameIndexSchema,
  ClubsByRegionShardSchema,
  DistrictReportsDatasetSchema,
  ClubsByRegionWorldPointsSchema,
  ClubsByRegionWorldSchema,
  clubsByRegionShardFileName,
  containsLink,
  containsMeetingCredential,
  ClubDistrictHistoryIndexSchema,
  ClubDistrictHistoryShardSchema,
  clubDistrictHistoryShardKey,
  CharterCohortSurvivalFileSchema,
  CharterCohortSurvivalRollupFileSchema,
  DistrictRegionHistorySchema,
  EDUCATION_ROLLUP_PREFIX,
  EDUCATION_TIMELINE_PREFIX,
  EducationRollupIndexSchema,
  EducationRollupProgramYearSchema,
  EducationTimelineEntitySchema,
  educationRollupObjectPath,
  educationTimelinePrefix,
  parseEducationTimelinePath,
  findClubContactField,
  MEETING_TIMES_FILE_NAME,
  MEETING_TIMES_MODES,
  MeetingTimesSchema,
  ProgramYearIndexFileSchema,
  RegionMembershipSeriesSchema,
  REGION_ROLLUPS_FILE_NAME,
  REPORTS_ROLLUPS_FILE_NAME,
  RegionRollupsSchema,
  ReconciliationRevisionIndexSchema,
  repairReportsPlaceText,
  ReportsRollupsSchema,
  roundCoordinate,
  type RegionRollupFigures,
  validateAllDistrictsRankings,
} from '@taverns-red/shared-contracts'
import { programYearForSnapshotDate } from './ceoReportSnapshotDates.js'
import { canonicalDistrictId } from '../../packages/analytics-core/src/rollup/globalRollup.js'
import { computeSnapshotDistinguishedCounts } from '../../packages/analytics-core/src/analytics/distinguishedCounts.js'
import {
  ANCHOR_DISTRICT,
  checkDistrictSnapshotIndex,
  checkTimeSeriesMetadata,
  decodeCdnJson,
  type DecodeResult,
} from './cdnSchemaCanary.js'
import { summarizeZodIssues } from './zodIssueSummary.js'
import { latestByPath, type RunManifestEntry } from './runManifest.js'
import { isReportSidecar } from './reportSidecarPlan.js'
import {
  REPORTS_ROLLUP_FIGURE_KEYS,
  sumReportsRollupFigures,
} from './reportsRollups.js'
import {
  isGzipped,
  peelGzipLayers,
} from '../../packages/collector-cli/src/utils/gzipLayers.js'
import {
  calculateProgramYear,
  getPriorProgramYear,
} from '../../packages/collector-cli/src/utils/CachePaths.js'

/** One listed object (GCS JSON API field names). */
export interface GcsObjectMeta {
  name: string
  size?: string | number
  crc32c?: string
  md5Hash?: string
  contentEncoding?: string
}

/** An object's stored bytes plus the Content-Encoding it is served with. */
export interface StoredObject {
  bytes: Uint8Array
  contentEncoding?: string
}

export type ObjectKind =
  | 'time-series-metadata'
  | 'time-series-program-year'
  | 'competitive-awards'
  | 'district-analytics'
  | 'snapshot-index'
  | 'district-region-history'
  | 'club-district-history-index'
  | 'club-district-history-shard'
  | 'charter-cohort-survival'
  | 'charter-cohort-survival-rollup'
  | 'closed-club-name-index'
  | 'region-rollups'
  | 'clubs-by-region-shard'
  | 'clubs-by-region-world'
  | 'clubs-by-region-world-points'
  | 'region-membership-series'
  | 'reports-rollups'
  | 'district-reports'
  | 'education-rollup-program-year'
  | 'education-rollup-index'
  | 'education-timeline'
  | 'meeting-times'
  | 'club-standing'
  | 'club-standing-latest'
  | 'reconciliation-revision'
  | 'reconciliation-revision-index'
  | 'reconciliation-revision-rankings'
  | 'latest'
  | 'json'

export interface PlannedCheck {
  path: string
  kind: ObjectKind
  /** Also read the prod copy (time-series last-point regression). */
  compareWithProd?: boolean
  /** A run-manifest object: its served bytes must hash to this (#1762). */
  expectedSha256?: string
}

export interface CheckContext {
  /** Staging `v1/latest.json` date, null when unreadable. */
  latestSnapshotDate: string | null
  /** Staging `v1/dates.json` dates, empty when unreadable. */
  availableDates: string[]
  /**
   * Club-district history shard keys present under
   * `config/club-district-history/` (#1782), from the two listings.
   */
  clubHistoryShards: { staging: readonly string[]; prod: readonly string[] }
  /**
   * Education rollup years retired on purpose (#3314, #3337): the staged
   * index may drop these from the years prod's index names, and no others.
   */
  retiredEducationProgramYears?: readonly string[]
}

export interface CheckResult {
  path: string
  kind: ObjectKind | 'cross-check'
  failure: string | null
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const TS_METADATA =
  /^time-series\/district_([A-Za-z0-9]+)\/index-metadata\.json$/
const TS_PROGRAM_YEAR =
  /^time-series\/district_([A-Za-z0-9]+)\/(\d{4}-\d{4})\.json$/
const AWARDS = /^snapshots\/(\d{4}-\d{2}-\d{2})\/competitive-awards\.json$/
const REGION_ROLLUPS = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${REGION_ROLLUPS_FILE_NAME.replace('.', '\\.')}$`
)
const CLUBS_BY_REGION_WORLD = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${CLUBS_BY_REGION_DIR}/world\\.json$`
)
const CLUBS_BY_REGION_WORLD_POINTS = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${CLUBS_BY_REGION_DIR}/world-points\\.json$`
)
const CLUBS_BY_REGION_SHARD = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${CLUBS_BY_REGION_DIR}/([A-Za-z0-9-]+)\\.json$`
)
const REGION_SERIES = /^time-series\/regions\/(\d{4}-\d{4})\.json$/
const REPORTS_ROLLUPS = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${REPORTS_ROLLUPS_FILE_NAME.replace('.', '\\.')}$`
)
const MEETING_TIMES = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${MEETING_TIMES_FILE_NAME.replace('.', '\\.')}$`
)
const CLUB_STANDING = new RegExp(
  `^snapshots/(\\d{4}-\\d{2}-\\d{2})/${CLUB_STANDING_FILE_NAME.replace('.', '\\.')}$`
)
/** The daily-reports sidecar (#1069, #1767): one district's reports. */
const DISTRICT_REPORTS =
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/district_([A-Za-z0-9]+)_reports\.json$/
/** The education rollup (#1801; gated since #2222): a year and its index. */
const EDUCATION_ROLLUP_YEAR = new RegExp(
  `^${EDUCATION_ROLLUP_PREFIX}/(\\d{4}-\\d{4})\\.json$`
)
const EDUCATION_ROLLUP_INDEX = `${EDUCATION_ROLLUP_PREFIX}/index.json`
/**
 * A month-end reconciliation revision's district file (#2475, #2486):
 * `snapshots/<monthEnd>/revisions/<asOf>/district_<id>.json`. A closing day
 * writes about 94 of them; they are write-once copies of month-end files,
 * so they get a small sample of their own, not a share of the generic one.
 */
const RECONCILIATION_REVISION =
  /^snapshots\/\d{4}-\d{2}-\d{2}\/revisions\/\d{4}-\d{2}-\d{2}\/district_[A-Za-z0-9]+\.json$/
/**
 * A month end's revision index and a revision's rankings file (#2475 phase
 * 3): one of each per revision day, so both are always read.
 */
const RECONCILIATION_REVISION_INDEX =
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/revisions\/index\.json$/
const RECONCILIATION_REVISION_RANKINGS =
  /^snapshots\/\d{4}-\d{2}-\d{2}\/revisions\/\d{4}-\d{2}-\d{2}\/all-districts-rankings\.json$/
const DISTRICT_ANALYTICS =
  /^snapshots\/\d{4}-\d{2}-\d{2}\/analytics\/district_[A-Za-z0-9]+_[a-z-]+\.json$/

/**
 * The prefixes `Promote run manifest to production` copies from (the
 * promoter's allow-list, scripts/lib/manifestPromotion.ts). A workflow contract
 * test keeps this list and the rsync calls identical. club-trends/ and
 * club-race/ are pipeline-internal and never promoted (#1738, D3).
 */
export const PROMOTED_PREFIXES = [
  'v1/',
  'snapshots/',
  'time-series/',
  'config/',
] as const

/**
 * Gated beyond PROMOTED_PREFIXES (#2222): the education rollup, which only
 * the report-sidecar promotion copies (`promote-run-manifest.ts
 * --education-rollup`). Every manifest object under it is read.
 */
export const EDUCATION_ROLLUP_GATED_PREFIX = `${EDUCATION_ROLLUP_PREFIX}/`
/** The timelines (#2591) ride the same promotion: gated the same way. */
export const EDUCATION_TIMELINE_GATED_PREFIX = `${EDUCATION_TIMELINE_PREFIX}/`

/** The prefixes a run manifest's objects are content-checked under. */
export const MANIFEST_GATED_PREFIXES = [
  ...PROMOTED_PREFIXES,
  EDUCATION_ROLLUP_GATED_PREFIX,
  EDUCATION_TIMELINE_GATED_PREFIX,
] as const

export const LATEST_PATH = 'v1/latest.json'
export const DATES_PATH = 'v1/dates.json'
export const SNAPSHOT_INDEX_PATH = 'config/district-snapshot-index.json'
/** District → region per program year (#1820), built by build-identity-history.sh. */
export const REGION_HISTORY_PATH = 'config/district-region-history.json'
/** The club-district history (#1782): `index.json` plus one `NN.json` per shard. */
export const CLUB_HISTORY_DIR = 'config/club-district-history/'
export const CLUB_HISTORY_INDEX_PATH = `${CLUB_HISTORY_DIR}index.json`
const CLUB_HISTORY_SHARD = /^config\/club-district-history\/(\d{2})\.json$/
/** One district's charter cohort survival file (#2061). */
const CHARTER_SURVIVAL =
  /^config\/charter-cohort-survival\/district_([A-Za-z0-9]+)\.json$/
/** A region's (`region_<NN>`) or the world's survival file (#1818). */
const CHARTER_SURVIVAL_ROLLUP =
  /^config\/charter-cohort-survival\/(region_\d{2}|world)\.json$/
/** Closed clubs by name for omni-search (#2062), derived from the club history. */
export const CLOSED_CLUB_NAMES_PATH = 'config/closed-club-names.json'

/** The shard keys in a listing (`config/club-district-history/NN.json`), sorted. */
export function clubHistoryShardKeys(names: Iterable<string>): string[] {
  const keys: string[] = []
  for (const n of names) {
    const m = CLUB_HISTORY_SHARD.exec(n)
    if (m) keys.push(m[1]!)
  }
  return keys.sort()
}

/** The kind of content check an object gets; null = not JSON, not checked. */
export function classifyObject(path: string): ObjectKind | null {
  if (!path.endsWith('.json')) return null
  if (TS_METADATA.test(path)) return 'time-series-metadata'
  if (TS_PROGRAM_YEAR.test(path)) return 'time-series-program-year'
  if (AWARDS.test(path)) return 'competitive-awards'
  if (DISTRICT_ANALYTICS.test(path)) return 'district-analytics'
  if (RECONCILIATION_REVISION.test(path)) return 'reconciliation-revision'
  if (RECONCILIATION_REVISION_INDEX.test(path)) {
    return 'reconciliation-revision-index'
  }
  if (RECONCILIATION_REVISION_RANKINGS.test(path)) {
    return 'reconciliation-revision-rankings'
  }
  if (REGION_ROLLUPS.test(path)) return 'region-rollups'
  if (CLUBS_BY_REGION_WORLD.test(path)) return 'clubs-by-region-world'
  if (CLUBS_BY_REGION_WORLD_POINTS.test(path))
    return 'clubs-by-region-world-points'
  if (CLUBS_BY_REGION_SHARD.test(path)) return 'clubs-by-region-shard'
  if (REGION_SERIES.test(path)) return 'region-membership-series'
  if (REPORTS_ROLLUPS.test(path)) return 'reports-rollups'
  if (DISTRICT_REPORTS.test(path)) return 'district-reports'
  if (MEETING_TIMES.test(path)) return 'meeting-times'
  if (CLUB_STANDING.test(path)) return 'club-standing'
  if (path === CLUB_STANDING_LATEST_PATH) return 'club-standing-latest'
  if (EDUCATION_ROLLUP_YEAR.test(path)) return 'education-rollup-program-year'
  if (path === EDUCATION_ROLLUP_INDEX) return 'education-rollup-index'
  if (parseEducationTimelinePath(path)) return 'education-timeline'
  if (path === SNAPSHOT_INDEX_PATH) return 'snapshot-index'
  if (path === REGION_HISTORY_PATH) return 'district-region-history'
  if (path === CLUB_HISTORY_INDEX_PATH) return 'club-district-history-index'
  if (CLUB_HISTORY_SHARD.test(path)) return 'club-district-history-shard'
  if (CHARTER_SURVIVAL.test(path)) return 'charter-cohort-survival'
  if (CHARTER_SURVIVAL_ROLLUP.test(path)) {
    return 'charter-cohort-survival-rollup'
  }
  if (path === CLOSED_CLUB_NAMES_PATH) return 'closed-club-name-index'
  if (path === LATEST_PATH) return 'latest'
  return 'json'
}

/**
 * Staging objects promotion would copy: absent from prod, or with different
 * bytes (hash, else size). Promotion is additive, so prod-only objects are
 * irrelevant. A held run's corrupt object stays in this set on the next run
 * — it is re-checked until it is fixed, never waved through as "old".
 */
export function diffChangedObjects(
  staging: readonly GcsObjectMeta[],
  prod: readonly GcsObjectMeta[]
): GcsObjectMeta[] {
  const prodByName = new Map(prod.map(o => [o.name, o]))
  return staging.filter(s => {
    const p = prodByName.get(s.name)
    if (!p) return true
    if (s.crc32c && p.crc32c) return s.crc32c !== p.crc32c
    if (s.md5Hash && p.md5Hash) return s.md5Hash !== p.md5Hash
    return String(s.size) !== String(p.size)
  })
}

export interface SamplingCaps {
  /** Districts whose time-series get the full check (D61 first). */
  timeSeriesDistricts: number
  /** competitive-awards files, newest dates first. */
  awards: number
  /** Every other changed JSON object, sampled (D61 first). */
  generic: number
  /** Month-end reconciliation revision district files (#2486), D61 first. */
  revisions: number
}

export const DEFAULT_CAPS: SamplingCaps = {
  timeSeriesDistricts: 200,
  awards: 30,
  generic: 150,
  revisions: 10,
}

export interface ContentCheckPlan {
  checks: PlannedCheck[]
  /** Changed objects in the promoted prefixes. */
  changedCount: number
  /** Changed objects that are not JSON (not content-checked). */
  notJson: number
  /** Changed JSON objects left out by the sample caps. */
  sampledOut: number
  /** latest.json or the snapshot index changed: cross-check the pair. */
  crossCheckLatest: boolean
}

const isAnchor = (path: string) =>
  path.includes(`district_${ANCHOR_DISTRICT}/`) ||
  path.includes(`district_${ANCHOR_DISTRICT}.`) ||
  path.includes(`district_${ANCHOR_DISTRICT}_`)

/** Take `n` items, anchors first, the rest picked by `random`. */
function sample<T extends { path: string }>(
  items: T[],
  n: number,
  random: () => number
): T[] {
  const anchors = items.filter(i => isAnchor(i.path))
  const pool = items.filter(i => !isAnchor(i.path))
  const picked = anchors.slice(0, n)
  while (picked.length < n && pool.length > 0) {
    const index = Math.min(Math.floor(random() * pool.length), pool.length - 1)
    picked.push(...pool.splice(index, 1))
  }
  return picked
}

/**
 * Choose which changed objects to read. Bounded so a full rebuild (every
 * object changed) costs a few hundred reads, not the bucket:
 * - every changed time-series district (up to the cap): its index-metadata
 *   and its newest changed program-year file, compared with prod;
 * - the newest changed competitive-awards dates;
 * - latest + snapshot index whenever either changed;
 * - the district-region history whenever it changed (one small object that
 *   every region page and rollup reads, #1820);
 * - the club-district history index and every changed shard (#1782): at
 *   most 101 small objects (~9 MB raw in all), and a broken shard is a
 *   broken club page for 1% of clubs, so none is sampled out;
 * - every changed charter cohort survival file (#2061): one small object
 *   per district (~2 KB gzip each), and a broken one is a broken survival
 *   page for that district; likewise every region and world one (#1818);
 * - a random sample of everything else (older program years, district
 *   snapshots, analytics, club stores), D61 always included.
 */
export function planContentChecks(
  changed: readonly GcsObjectMeta[],
  opts: { random?: () => number; caps?: Partial<SamplingCaps> } = {}
): ContentCheckPlan {
  const random = opts.random ?? Math.random
  const caps = { ...DEFAULT_CAPS, ...opts.caps }

  const json: PlannedCheck[] = []
  let notJson = 0
  for (const o of changed) {
    const kind = classifyObject(o.name)
    if (kind === null) notJson++
    else json.push({ path: o.name, kind })
  }

  const checks: PlannedCheck[] = []
  const rest: PlannedCheck[] = []

  // Time-series: group by district.
  const byDistrict = new Map<string, PlannedCheck[]>()
  const awards: PlannedCheck[] = []
  const revisionChecks: PlannedCheck[] = []
  for (const c of json) {
    const ts = TS_METADATA.exec(c.path) ?? TS_PROGRAM_YEAR.exec(c.path)
    if (c.kind === 'reconciliation-revision') {
      revisionChecks.push(c)
    } else if (ts) {
      const list = byDistrict.get(ts[1]!) ?? []
      list.push(c)
      byDistrict.set(ts[1]!, list)
    } else if (c.kind === 'competitive-awards') {
      awards.push(c)
    } else if (
      c.kind === 'latest' ||
      c.kind === 'snapshot-index' ||
      c.kind === 'district-region-history' ||
      c.kind === 'club-district-history-index' ||
      c.kind === 'club-district-history-shard' ||
      c.kind === 'charter-cohort-survival' ||
      c.kind === 'charter-cohort-survival-rollup' ||
      c.kind === 'closed-club-name-index' ||
      c.kind === 'region-rollups' ||
      c.kind === 'clubs-by-region-shard' ||
      c.kind === 'clubs-by-region-world' ||
      c.kind === 'clubs-by-region-world-points' ||
      c.kind === 'region-membership-series' ||
      c.kind === 'reports-rollups' ||
      c.kind === 'meeting-times' ||
      c.kind === 'club-standing' ||
      c.kind === 'club-standing-latest' ||
      c.kind === 'reconciliation-revision-index' ||
      c.kind === 'reconciliation-revision-rankings'
    ) {
      checks.push(c)
    } else {
      rest.push(c)
    }
  }

  const districts = sample(
    [...byDistrict.keys()].map(id => ({ path: `district_${id}/`, id })),
    caps.timeSeriesDistricts,
    random
  )
  const chosen = new Set(districts.map(d => d.id))
  for (const [id, list] of byDistrict) {
    if (!chosen.has(id)) {
      rest.push(...list)
      continue
    }
    const years = list
      .filter(c => c.kind === 'time-series-program-year')
      .sort((a, b) => a.path.localeCompare(b.path))
    const newest = years[years.length - 1]
    for (const c of list) {
      if (c.kind === 'time-series-metadata') checks.push(c)
      else if (c === newest) checks.push({ ...c, compareWithProd: true })
      else rest.push(c)
    }
  }

  awards.sort((a, b) => b.path.localeCompare(a.path))
  checks.push(...awards.slice(0, caps.awards))
  rest.push(...awards.slice(caps.awards))

  const sampled = sample(rest, caps.generic, random)
  checks.push(...sampled)

  // #2486: revisions have their own small sample, so ~94 of them cannot
  // displace month-end objects from the generic budget.
  const sampledRevisions = sample(revisionChecks, caps.revisions, random)
  checks.push(...sampledRevisions)

  return {
    checks,
    changedCount: changed.length,
    notJson,
    sampledOut:
      rest.length -
      sampled.length +
      (revisionChecks.length - sampledRevisions.length),
    crossCheckLatest: json.some(
      c => c.kind === 'latest' || c.kind === 'snapshot-index'
    ),
  }
}

export interface ManifestCheckPlan extends ContentCheckPlan {
  /** Manifest objects under the promoted prefixes: every one is read. */
  manifestCount: number
}

const isPromoted = (path: string) =>
  MANIFEST_GATED_PREFIXES.some(prefix => path.startsWith(prefix))

/**
 * Plan with the run manifest (#1762, ADR-015 P5, D-13): EVERY object the run
 * wrote under a promoted prefix is read — no sampling — and must hash to
 * what the run uploaded; each program-year file is compared with prod.
 * Objects outside the promoted prefixes (raw-csv, raw-fac, internal stores)
 * are never promoted and are not read.
 *
 * Objects an earlier, held run left in staging are not in this run's
 * manifest. Scoped promotion (#1763) no longer copies them, but they keep
 * the bounded, sampled plan of `planContentChecks`: conservative, a hold on
 * one is a hold on state the next re-derive would ship.
 */
export function planManifestChecks(
  written: readonly RunManifestEntry[],
  changed: readonly GcsObjectMeta[],
  opts: { random?: () => number; caps?: Partial<SamplingCaps> } = {}
): ManifestCheckPlan {
  const promoted = [...latestByPath(written).values()].filter(e =>
    isPromoted(e.path)
  )
  const writtenPaths = new Set(promoted.map(e => e.path))
  const checks: PlannedCheck[] = []
  let notJson = 0
  for (const e of promoted) {
    const kind = classifyObject(e.path)
    if (kind === null) {
      notJson++
      continue
    }
    checks.push({
      path: e.path,
      kind,
      expectedSha256: e.sha256,
      ...(kind === 'time-series-program-year' ||
      kind === 'education-rollup-index'
        ? { compareWithProd: true }
        : {}),
    })
  }
  // A changed sidecar the run did not write is left out (#2227): scoped
  // promotion never copies it, and promote-reports, the one path that does,
  // content-gates it per date. Sampling it here held the whole daily
  // promotion on a staging-only object. Still counted as changed.
  const carried = planContentChecks(
    changed.filter(o => !writtenPaths.has(o.name) && !isReportSidecar(o.name)),
    opts
  )
  return {
    checks: [...checks, ...carried.checks],
    changedCount: changed.length,
    notJson: notJson + carried.notJson,
    sampledOut: carried.sampledOut,
    crossCheckLatest:
      carried.crossCheckLatest ||
      checks.some(c => c.kind === 'latest' || c.kind === 'snapshot-index'),
    manifestCount: promoted.length,
  }
}

/**
 * The bytes a browser gets back: one `Content-Encoding: gzip` layer peeled.
 * The run manifest hashes exactly these (gcs-upload.sh hashes the file
 * before `-Z` compresses it).
 */
function servedBytes(object: StoredObject): Uint8Array {
  return object.contentEncoding === 'gzip' && isGzipped(object.bytes)
    ? gunzipSync(object.bytes)
    : object.bytes
}

function checkWrittenHash(
  object: StoredObject,
  expected: string
): string | null {
  let actual: string
  try {
    actual = createHash('sha256').update(servedBytes(object)).digest('hex')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return `Content-Encoding gzip body: ${message}`
  }
  return actual === expected
    ? null
    : `served bytes have sha256 ${actual.slice(0, 12)}…, but the run manifest says this run uploaded ${expected.slice(0, 12)}… (rewritten since, or corrupted in transit)`
}

/**
 * Decode stored bytes exactly as a browser receives them: peel ONE gzip layer
 * when the object is served `Content-Encoding: gzip`, then hand the body to
 * the S1-5 canary decoder, which names leftover gzip as nested gzip.
 * (If the bytes are already plain despite the header, the read was
 * transcoded server-side — the same single layer a browser would lose.)
 */
export function decodeStoredObject(object: StoredObject): DecodeResult {
  let body = object.bytes
  if (object.contentEncoding === 'gzip' && isGzipped(body)) {
    try {
      body = gunzipSync(body)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return { ok: false, reason: `Content-Encoding gzip body: ${message}` }
    }
  }
  const decoded = decodeCdnJson({ ok: true, body })
  if (decoded.ok || !isGzipped(body)) return decoded
  // Name the depth, using the #1703 layer peeler, so the alert says how bad.
  try {
    const { layers } = peelGzipLayers(Buffer.from(body))
    return { ok: false, reason: `${decoded.reason}; ${layers} extra layer(s)` }
  } catch {
    return decoded
  }
}

/** UTC epoch ms for a real calendar YYYY-MM-DD, or null (rejects 02-30). */
function calendarDate(value: unknown): number | null {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return null
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (Number.isNaN(ms)) return null
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null
}

function lastPointDate(value: unknown): string | null {
  const parsed = ProgramYearIndexFileSchema.safeParse(value)
  if (!parsed.success) return null
  const last = parsed.data.dataPoints[parsed.data.dataPoints.length - 1]
  return last && calendarDate(last.date) !== null ? last.date : null
}

/**
 * A changed program-year file must validate and end in a real-dated point,
 * and that point must not be older than the one prod serves now (the #1111
 * one-point overwrite, or a store that lost points). Equal is fine: a run
 * that added no point (holiday, TI-footer lag, #1681) rewrites the same
 * last point. A prod copy that is itself unreadable is not compared.
 *
 * A date in `sourceGapDates` is accounted for (#2070): a #1671 gap date's 0
 * point was removed and the date recorded, so the file's last accounted-for
 * date is the later of its last point and its last gap date, and a file of
 * gap dates only has no point to end in.
 */
function checkProgramYear(
  value: unknown,
  prod: StoredObject | null
): string | null {
  const parsed = ProgramYearIndexFileSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const points = parsed.data.dataPoints
  const last = points[points.length - 1]
  const gapDates = parsed.data.sourceGapDates ?? []
  const invalidGap = gapDates.find(d => calendarDate(d) === null)
  if (invalidGap !== undefined) {
    return `sourceGapDates has an invalid date: ${JSON.stringify(invalidGap)}`
  }
  const lastGap = [...gapDates].sort().pop()
  if (last === undefined && lastGap === undefined) {
    return 'no data points — the file has no last point'
  }
  if (last !== undefined && calendarDate(last.date) === null) {
    return `last data point has an invalid date: ${JSON.stringify(last.date)}`
  }
  const lastAccounted = [last?.date, lastGap]
    .filter((d): d is string => d !== undefined)
    .sort()
    .pop()!
  if (prod) {
    const decodedProd = decodeStoredObject(prod)
    const prodLast = decodedProd.ok ? lastPointDate(decodedProd.value) : null
    if (prodLast !== null && lastAccounted < prodLast) {
      return `last data point ${last?.date ?? '(none)'} is older than production's ${prodLast}`
    }
  }
  return null
}

/**
 * competitive-awards.json: Club Strength must list districts, and — for the
 * current program year only — not have `priorYearAvgClubSize` null for every
 * one (#1704: the transform read the awards history before it was synced).
 * Older years are exempt: the history store may not reach back to their
 * prior year, so all-null there can be legitimate. The rule also needs the
 * dataset to contain a prior-program-year date at all.
 */
function checkAwards(
  path: string,
  value: unknown,
  ctx: CheckContext
): string | null {
  const allDistricts = (
    value as { clubStrengthAward?: { allDistricts?: unknown } } | null
  )?.clubStrengthAward?.allDistricts
  if (!Array.isArray(allDistricts) || allDistricts.length === 0) {
    return 'clubStrengthAward.allDistricts is missing or empty'
  }

  const date = AWARDS.exec(path)?.[1]
  if (!date || !ctx.latestSnapshotDate) return null
  const programYear = calculateProgramYear(date)
  if (programYear !== calculateProgramYear(ctx.latestSnapshotDate)) return null
  const priorYear = getPriorProgramYear(programYear)
  if (!ctx.availableDates.some(d => calculateProgramYear(d) === priorYear)) {
    return null
  }

  const allNull = allDistricts.every(
    d =>
      (d as { priorYearAvgClubSize?: unknown } | null)?.priorYearAvgClubSize ==
      null
  )
  return allNull
    ? `clubStrengthAward: priorYearAvgClubSize is null for all ${allDistricts.length} districts although ${priorYear} is in the dataset (#1704: awards history not loaded)`
    : null
}

function checkDistrictAnalytics(value: unknown): string | null {
  const v = value as { metadata?: unknown; data?: unknown } | null
  if (typeof v?.metadata !== 'object' || v.metadata === null) {
    return 'missing a `metadata` object'
  }
  if (typeof v.data !== 'object' || v.data === null) {
    return 'missing a `data` object'
  }
  return null
}

/**
 * config/district-region-history.json (#1820): the shared-contracts schema,
 * and at least one district — the fold refuses empty input, so an empty
 * history is a broken writer, not a quiet year. A conflict (a district in
 * two regions in one PY) is reported data, not a failure.
 */
function checkRegionHistory(value: unknown): string | null {
  const parsed = DistrictRegionHistorySchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  return Object.keys(parsed.data.districts).length === 0
    ? 'no districts — the region history folded nothing'
    : null
}

/**
 * config/club-district-history/index.json (#1782): the schema, at least one
 * club and shard, every listed shard staged (promotion would publish an
 * index naming a missing object), and no shard prod serves dropped (clubs
 * are never removed from the history, so a shard key never disappears).
 */
function checkClubHistoryIndex(
  value: unknown,
  ctx: CheckContext
): string | null {
  const parsed = ClubDistrictHistoryIndexSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const { totalClubs, shards } = parsed.data
  if (totalClubs === 0 || shards.length === 0) {
    return 'no clubs or no shards — the club history folded nothing'
  }
  const staged = new Set(ctx.clubHistoryShards.staging)
  const missing = shards.filter(k => !staged.has(k))
  if (missing.length > 0) {
    return `names shard ${missing.join(', ')}, not in staging (the index would dangle)`
  }
  const listed = new Set(shards)
  const dropped = ctx.clubHistoryShards.prod.filter(k => !listed.has(k))
  if (dropped.length > 0) {
    return `drops shard ${dropped.join(', ')}, which prod serves (a shard key never disappears)`
  }
  return null
}

/**
 * config/club-district-history/NN.json (#1782): the schema, `shard` equal to
 * the file's key, at least one club, and every club in the shard its id maps
 * to (the readers' `clubDistrictHistoryShardKey`).
 */
function checkClubHistoryShard(path: string, value: unknown): string | null {
  const parsed = ClubDistrictHistoryShardSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const key = CLUB_HISTORY_SHARD.exec(path)?.[1]
  if (parsed.data.shard !== key) {
    return `holds shard ${parsed.data.shard} but is served as ${key}.json`
  }
  const ids = Object.keys(parsed.data.clubs)
  if (ids.length === 0)
    return 'no clubs — the writer only writes shards with clubs'
  const stray = ids.find(id => clubDistrictHistoryShardKey(id) !== key)
  return stray === undefined
    ? null
    : `club ${stray} belongs in shard ${clubDistrictHistoryShardKey(stray)}, not ${key}`
}

/**
 * config/charter-cohort-survival/district_<id>.json (#2061): the schema, the
 * district it names equal to the one in its path (the page reads it by
 * path), and curves for every program year it lists (the page looks one up).
 */
function checkCharterSurvival(path: string, value: unknown): string | null {
  const parsed = CharterCohortSurvivalFileSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const id = CHARTER_SURVIVAL.exec(path)?.[1]
  if (parsed.data.districtId !== id) {
    return `holds district ${parsed.data.districtId} but is served as district_${id}.json`
  }
  const missing = parsed.data.programYears.filter(
    py => !parsed.data.byThroughProgramYear[py]
  )
  return missing.length === 0
    ? null
    : `no curves through ${missing.join(', ')}, which it lists`
}

/**
 * config/charter-cohort-survival/{region_<NN>,world}.json (#1818): the
 * schema, the scope it names equal to the one in its path, and curves for
 * every program year it lists.
 */
function checkCharterSurvivalRollup(
  path: string,
  value: unknown
): string | null {
  const parsed = CharterCohortSurvivalRollupFileSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const served = CHARTER_SURVIVAL_ROLLUP.exec(path)?.[1]
  const scope = parsed.data.scope
  const holds = scope.kind === 'world' ? 'world' : `region_${scope.regionId}`
  if (holds !== served) {
    const name =
      scope.kind === 'world' ? 'the world' : `region ${scope.regionId}`
    return `holds ${name} but is served as ${served}.json`
  }
  const missing = parsed.data.programYears.filter(
    py => !parsed.data.byThroughProgramYear[py]
  )
  return missing.length === 0
    ? null
    : `no curves through ${missing.join(', ')}, which it lists`
}

/**
 * config/closed-club-names.json (#2062): the schema (a row is exactly id,
 * name, lastSeen — no contact column), `totalClubs` equal to the rows, and
 * no club listed twice (a club closes once, in one PY and district). An
 * empty index is valid shape-wise; the history fold refuses empty input.
 */
function checkClosedClubNames(value: unknown): string | null {
  const parsed = ClosedClubNameIndexSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const seen = new Set<string>()
  let rows = 0
  for (const byDistrict of Object.values(parsed.data.programYears)) {
    for (const list of Object.values(byDistrict)) {
      for (const [clubId] of list) {
        rows++
        if (seen.has(clubId)) return `club ${clubId} is listed twice`
        seen.add(clubId)
      }
    }
  }
  return parsed.data.totalClubs === rows
    ? null
    : `totalClubs is ${parsed.data.totalClubs}, but ${rows} rows are listed`
}

/** Every count of a block, flattened, for the world = Σ districts check. */
function figureCounts(f: RegionRollupFigures): Array<[string, number | null]> {
  const out: Array<[string, number | null]> = [
    ['clubs', f.clubs],
    ['membership', f.membership],
    ['payments', f.payments],
  ]
  for (const group of [
    'health',
    'clubStatus',
    'distinguished',
    'compliance',
    'growth',
  ] as const) {
    for (const [k, v] of Object.entries(f[group])) {
      out.push([`${group}.${k}`, v as number | null])
    }
  }
  // Confirmed / provisional Distinguished (#2563): absent on files written
  // before #2553, so only a block that carries the field is checked; null
  // (not collected) sums like any figure.
  if (f.distinguishedCounts !== undefined) {
    const c = f.distinguishedCounts
    out.push(
      ['distinguishedCounts.confirmed', c === null ? null : c.confirmed],
      ['distinguishedCounts.provisional', c === null ? null : c.provisional]
    )
    for (const tier of [
      'distinguished',
      'select',
      'presidents',
      'smedley',
    ] as const) {
      for (const k of ['confirmed', 'provisional'] as const) {
        out.push([
          `distinguishedCounts.byTier.${tier}.${k}`,
          c === null ? null : c.byTier[tier][k],
        ])
      }
    }
  }
  // Officer training (#2296): absent on files written before the field, so
  // only a block that carries it is checked; null sums like any figure.
  if (f.officerTraining !== undefined) {
    for (const round of ['round1', 'round2'] as const) {
      for (let i = 0; i < 8; i++) {
        out.push([
          `officerTraining.${round}.${i}`,
          f.officerTraining === null
            ? null
            : (f.officerTraining[round][i] ?? 0),
        ])
      }
    }
  }
  return out
}

/** Σ rows figure by figure; a null in any row makes that figure null. */
function sumFigures(
  rows: readonly RegionRollupFigures[]
): Map<string, number | null> {
  const sums = new Map<string, number | null>()
  for (const row of rows) {
    for (const [k, v] of figureCounts(row)) {
      const prev = sums.has(k) ? sums.get(k)! : 0
      sums.set(k, prev === null || v === null ? null : prev + v)
    }
  }
  return sums
}

function firstMismatch(
  block: RegionRollupFigures,
  sums: Map<string, number | null>
): string | null {
  for (const [k, v] of figureCounts(block)) {
    const want = sums.has(k) ? sums.get(k)! : 0
    if (v !== want) return `${k} is ${v}, its districts sum to ${want}`
  }
  return null
}

/**
 * snapshots/<date>/region-rollups.json (#1799): the shared-contracts schema;
 * served under its own date, with that LOGICAL date's program year (a June
 * close is collected in July — the #1284 slip); world = Σ districts; and
 * each region lists only districts placed in it, summing to them.
 */
function checkRegionRollups(path: string, value: unknown): string | null {
  const parsed = RegionRollupsSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const r = parsed.data
  const date = REGION_ROLLUPS.exec(path)?.[1]
  if (r.snapshotDate !== date) {
    return `holds snapshotDate ${r.snapshotDate} but is served under ${date}`
  }
  const programYear = programYearForSnapshotDate(r.snapshotDate)
  if (r.programYear !== programYear) {
    return `programYear ${r.programYear}, but ${r.snapshotDate} is in ${programYear}`
  }
  const rows = Object.values(r.districts)
  if (r.world.districts !== rows.length) {
    return `world.districts is ${r.world.districts}, but ${rows.length} districts are listed`
  }
  const world = firstMismatch(r.world, sumFigures(rows))
  if (world !== null) return `world: ${world}`
  for (const [region, block] of Object.entries(r.regions ?? {})) {
    const members = block.districtIds.map(id => r.districts[id])
    const stray = block.districtIds.find(
      (id, i) => members[i]?.region !== region
    )
    if (stray !== undefined) {
      return `region ${region} lists district ${stray}, which is not placed in it`
    }
    const mismatch = firstMismatch(
      block,
      sumFigures(members as RegionRollupFigures[])
    )
    if (mismatch !== null) return `region ${region}: ${mismatch}`
  }
  return null
}

/**
 * Region rollups against the same date's rankings (#2563): a district's
 * `distinguishedCounts.confirmed` equals its rankings `distinguishedClubs`.
 */
export function checkRollupsMatchRankings(
  rollups: unknown,
  rankings: unknown
): string | null {
  const parsed = RegionRollupsSchema.safeParse(rollups)
  // A rollups file that does not parse is reported by its own check.
  if (!parsed.success) return null
  const withCounts = Object.entries(parsed.data.districts).filter(
    ([, d]) => d.distinguishedCounts != null
  )
  // Older files carry no counts: nothing to compare.
  if (withCounts.length === 0) return null

  const rows = (rankings as { rankings?: unknown } | null)?.rankings
  if (!Array.isArray(rows)) {
    return 'the rollups publish distinguishedCounts, but the rankings carry no rows to compare'
  }
  const ranked = new Map<string, number | null>()
  for (const row of rows as Array<{
    districtId?: unknown
    distinguishedClubs?: unknown
  }>) {
    if (typeof row?.districtId !== 'string') continue
    ranked.set(
      canonicalDistrictId(row.districtId),
      typeof row.distinguishedClubs === 'number' ? row.distinguishedClubs : null
    )
  }
  for (const [id, district] of withCounts) {
    const confirmed = district.distinguishedCounts!.confirmed
    const key = canonicalDistrictId(id)
    if (!ranked.has(key)) {
      return `district ${id} publishes counts, but the rankings do not list it`
    }
    const want = ranked.get(key)
    if (want === null || want === undefined) {
      return `district ${id} publishes counts, but its rankings row has no numeric distinguishedClubs`
    }
    if (confirmed !== want) {
      return `district ${id} confirmed ${confirmed}, but the rankings' distinguishedClubs is ${want}`
    }
  }
  return null
}

/** Whether the rankings list districts and every one shows 0 Distinguished. */
export function rankingsShowNoDistinguished(rankings: unknown): boolean {
  const rows = (rankings as { rankings?: unknown } | null)?.rankings
  return (
    Array.isArray(rows) &&
    rows.length > 0 &&
    rows.every(
      r => (r as { distinguishedClubs?: unknown })?.distinguishedClubs === 0
    )
  )
}

/** The district ids a rankings file lists. */
export function rankedDistrictIds(rankings: unknown): string[] {
  const rows = (rankings as { rankings?: unknown } | null)?.rankings
  return (Array.isArray(rows) ? rows : []).flatMap(r => {
    const id = (r as { districtId?: unknown })?.districtId
    return typeof id === 'string' ? [id] : []
  })
}

/**
 * Clubs a stored district snapshot confirms by the rankings' own rule (April
 * renewals). Throws when the file carries no club list.
 */
export function confirmedInDistrictFile(value: unknown, date: string): number {
  const clubs = (value as { data?: { clubs?: unknown } } | null)?.data?.clubs
  if (!Array.isArray(clubs)) throw new Error('no club list')
  return computeSnapshotDistinguishedCounts(
    {
      clubs: clubs as Parameters<
        typeof computeSnapshotDistinguishedCounts
      >[0]['clubs'],
      snapshotDate: date,
    },
    'april-renewals'
  ).district.confirmed
}

/** Served under its own date, with that LOGICAL date's program year. */
function datedArtifact(
  snapshotDate: string,
  programYear: string,
  date: string | undefined
): string | null {
  if (snapshotDate !== date) {
    return `holds snapshotDate ${snapshotDate} but is served under ${date}`
  }
  const expected = programYearForSnapshotDate(snapshotDate)
  return programYear === expected
    ? null
    : `programYear ${programYear}, but ${snapshotDate} is in ${expected}`
}

/**
 * snapshots/<date>/club-standing.json: the strict schema (its keys are the
 * allowlist), the path's date, this release's schemaVersion, at least one
 * club, each under its own number, no place beyond its group.
 */
function checkClubStanding(path: string, value: unknown): string | null {
  const parsed = ClubStandingSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const file = parsed.data
  const served = CLUB_STANDING.exec(path)?.[1]
  if (file.date !== served) {
    return `holds date ${file.date} but is served under ${served}`
  }
  if (file.schemaVersion !== CLUB_STANDING_SCHEMA_VERSION) {
    return `schemaVersion ${file.schemaVersion}, but this release writes ${CLUB_STANDING_SCHEMA_VERSION}`
  }
  const entries = Object.entries(file.clubs)
  if (entries.length === 0) return 'has no clubs'
  for (const [key, club] of entries) {
    if (club.clubNumber !== key) {
      return `club ${key} is filed under a different number, ${club.clubNumber}`
    }
    for (const [measure, m] of Object.entries(club.standing)) {
      for (const group of ['area', 'division', 'district'] as const) {
        const rank = m[group]
        if (rank && rank.rank > rank.of) {
          return `club ${key} ${measure}: ${group} place ${rank.rank} is beyond ${rank.of} clubs`
        }
      }
    }
  }
  return null
}

/**
 * v1/club-standing-latest.json: the schema, the named date's own path, and a
 * date staging lists. The workflow writes it only after the file exists.
 */
function checkClubStandingLatest(
  value: unknown,
  ctx: CheckContext
): string | null {
  const parsed = ClubStandingLatestSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const { date, path } = parsed.data
  if (path !== clubStandingPath(date)) {
    return `path ${path} is not ${clubStandingPath(date)}`
  }
  if (!ctx.availableDates.includes(date)) {
    return ctx.availableDates.length === 0
      ? `cannot check ${date}: staging's ${DATES_PATH} lists no dates`
      : `names ${date}, which staging's ${DATES_PATH} does not list`
  }
  return null
}

/**
 * snapshots/<date>/clubs-by-region/<region>.json (#1800): the strict
 * shared-contracts schema (explorer fields only); served under its own date
 * and region key, with that date's program year; counts equal to its rows;
 * every club from a district the shard lists, with the shard's region; no
 * link left in a name or city, and no meeting credential in a city (#2157).
 */
function checkClubsByRegionShard(path: string, value: unknown): string | null {
  const parsed = ClubsByRegionShardSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const s = parsed.data
  const [, date, key] = CLUBS_BY_REGION_SHARD.exec(path) ?? []
  const dated = datedArtifact(s.snapshotDate, s.programYear, date)
  if (dated !== null) return dated
  if (s.region !== key) {
    return `holds region ${s.region} but is served as ${key}.json`
  }
  const mapped = s.clubs.filter(c => c.lat !== null).length
  const want = {
    clubs: s.clubs.length,
    mapped,
    unmapped: s.clubs.length - mapped,
  }
  for (const k of ['clubs', 'mapped', 'unmapped'] as const) {
    if (s.counts[k] !== want[k]) {
      return `counts.${k} is ${s.counts[k]}, its rows give ${want[k]}`
    }
  }
  const listed = new Set(s.districtIds)
  const region = s.region === CLUBS_BY_REGION_UNASSIGNED ? null : s.region
  const ids = new Set<string>()
  for (const c of s.clubs) {
    if (!listed.has(c.d)) {
      return `club ${c.id} is from district ${c.d}, which the shard does not list`
    }
    if (c.region !== region) {
      return `club ${c.id} has region ${c.region}, not ${region}`
    }
    if (ids.has(c.id)) return `club ${c.id} is listed twice`
    ids.add(c.id)
    if (containsLink(c.name) || (c.city !== null && containsLink(c.city))) {
      return `club ${c.id} still carries a link in its name or city`
    }
    if (c.city !== null && containsMeetingCredential(c.city)) {
      return `club ${c.id} still carries a meeting credential in its city`
    }
  }
  return null
}

/**
 * snapshots/<date>/clubs-by-region/world.json (#1800): the schema (no map
 * points: they are world-points.json); its date and program year; the
 * shard entries (at their own paths) summing to the totals.
 */
function checkClubsByRegionWorld(path: string, value: unknown): string | null {
  const parsed = ClubsByRegionWorldSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const w = parsed.data
  const date = CLUBS_BY_REGION_WORLD.exec(path)?.[1]
  const dated = datedArtifact(w.snapshotDate, w.programYear, date)
  if (dated !== null) return dated
  const t = w.totals
  if (t.clubs !== t.mapped + t.unmapped) {
    return `totals.clubs is ${t.clubs}, but mapped + unmapped is ${t.mapped + t.unmapped}`
  }
  if (w.shards !== null) {
    const sum = { clubs: 0, mapped: 0, unmapped: 0 }
    for (const [key, entry] of Object.entries(w.shards)) {
      const expected = `${CLUBS_BY_REGION_DIR}/${clubsByRegionShardFileName(key)}`
      if (entry.path !== expected) {
        return `shard ${key} is listed at path ${entry.path}, not ${expected}`
      }
      const h = entry.health
      if (h.thriving + h.vulnerable + h.interventionRequired !== entry.clubs) {
        return `shard ${key}: health counts do not sum to its ${entry.clubs} clubs`
      }
      sum.clubs += entry.clubs
      sum.mapped += entry.mapped
      sum.unmapped += entry.unmapped
    }
    for (const k of ['clubs', 'mapped', 'unmapped'] as const) {
      if (sum[k] !== t[k]) {
        return `shards sum to ${sum[k]} ${k}, but totals.${k} is ${t[k]}`
      }
    }
  }
  return null
}

/**
 * snapshots/<date>/clubs-by-region/world-points.json (#1800): the schema;
 * its date and program year; `count` = the points; no club twice.
 */
function checkClubsByRegionWorldPoints(
  path: string,
  value: unknown
): string | null {
  const parsed = ClubsByRegionWorldPointsSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const p = parsed.data
  const date = CLUBS_BY_REGION_WORLD_POINTS.exec(path)?.[1]
  const dated = datedArtifact(p.snapshotDate, p.programYear, date)
  if (dated !== null) return dated
  if (p.count !== p.points.length) {
    return `count is ${p.count}, but ${p.points.length} points are listed`
  }
  const ids = new Set<string>()
  for (const [id] of p.points) {
    if (ids.has(id)) return `club ${id} is listed twice`
    ids.add(id)
  }
  return null
}

/**
 * time-series/regions/<PY>.json (#2127): the shared-contracts schema; served
 * under its own program year, every date inside that year (a June close is
 * collected in July — the #1284 slip), dates strictly ascending; each
 * district in one region; and world = Σ regions at every date, null exactly
 * where a region is (a gap is never summed as 0).
 */
function checkRegionSeries(path: string, value: unknown): string | null {
  const parsed = RegionMembershipSeriesSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const s = parsed.data
  const servedAs = REGION_SERIES.exec(path)?.[1]
  if (s.programYear !== servedAs) {
    return `holds programYear ${s.programYear} but is served under ${servedAs}`
  }
  for (const [i, date] of s.dates.entries()) {
    if (programYearForSnapshotDate(date) !== s.programYear) {
      return `date ${date} is not in ${s.programYear}`
    }
    if (i > 0 && date <= s.dates[i - 1]!) {
      return `dates are not strictly ascending at ${date}`
    }
  }
  const regions = Object.entries(s.regions ?? {})
  const seen = new Map<string, string>()
  for (const [region, block] of regions) {
    for (const id of block.districtIds) {
      const other = seen.get(id)
      if (other !== undefined) {
        return `district ${id} is listed in regions ${other} and ${region}`
      }
      seen.set(id, region)
    }
  }
  if (s.regions !== null && s.world.districts !== seen.size) {
    return `world.districts is ${s.world.districts}, but the regions list ${seen.size}`
  }
  if (s.regions === null) return null
  for (const [i, date] of s.dates.entries()) {
    const values = regions.map(([, block]) => block.membership[i])
    const want = values.some(v => v === null)
      ? null
      : values.reduce<number>((sum, v) => sum + (v as number), 0)
    if (s.world.membership[i] !== want) {
      return `world at ${date} is ${s.world.membership[i]}, its regions sum to ${want}`
    }
  }
  return null
}

/**
 * snapshots/<date>/reports-rollups.json (#2012): the shared-contracts schema;
 * served under its own date with that LOGICAL date's program year; a
 * district without usable reports reads null for every figure; world = Σ
 * districts and each region = Σ the districts placed in it, a figure null as
 * soon as one district's is.
 */
function checkReportsRollups(path: string, value: unknown): string | null {
  const parsed = ReportsRollupsSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const r = parsed.data
  const date = REPORTS_ROLLUPS.exec(path)?.[1]
  const dated = datedArtifact(r.snapshotDate, r.programYear, date)
  if (dated !== null) return dated
  const ids = Object.keys(r.districts).sort()
  if (r.world.districts !== ids.length) {
    return `world.districts is ${r.world.districts}, but ${ids.length} districts are listed`
  }
  for (const id of ids) {
    const row = r.districts[id]!
    if (row.reports === 'available') continue
    const k = REPORTS_ROLLUP_FIGURE_KEYS.find(key => row[key] !== null)
    if (k !== undefined) {
      return `district ${id} has no reports (${row.reports}) but reads ${k}`
    }
  }
  const mismatch = (
    label: string,
    block: (typeof r)['world'] | NonNullable<(typeof r)['regions']>[string],
    members: readonly string[]
  ): string | null => {
    const want = sumReportsRollupFigures(members.map(id => r.districts[id]!))
    for (const k of REPORTS_ROLLUP_FIGURE_KEYS) {
      const got = JSON.stringify(block[k])
      const sum = JSON.stringify(want[k])
      if (got !== sum)
        return `${label}: ${k} is ${got}, its districts sum to ${sum}`
    }
    const without = members.filter(
      id => r.districts[id]!.reports !== 'available'
    )
    if (
      JSON.stringify(block.districtsWithoutReports) !== JSON.stringify(without)
    ) {
      return `${label}: districtsWithoutReports is ${JSON.stringify(block.districtsWithoutReports)}, its districts say ${JSON.stringify(without)}`
    }
    return null
  }
  const world = mismatch('world', r.world, ids)
  if (world !== null) return world
  for (const [region, block] of Object.entries(r.regions ?? {})) {
    const stray = block.districtIds.find(
      id => r.districts[id]?.region !== region
    )
    if (stray !== undefined) {
      return `region ${region} lists district ${stray}, which is not placed in it`
    }
    const m = mismatch(`region ${region}`, block, block.districtIds)
    if (m !== null) return m
  }
  return null
}

/**
 * derived/education-rollup/<PY>.json (#1801; gated since #2222): the
 * shared-contracts schema the frontend reads it by, and the program year
 * its path names.
 */
function checkEducationRollupYear(path: string, value: unknown): string | null {
  const parsed = EducationRollupProgramYearSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const py = EDUCATION_ROLLUP_YEAR.exec(path)?.[1]
  if (parsed.data.programYear !== py) {
    return `programYear is "${parsed.data.programYear}", but its path names ${py}`
  }
  return null
}

/**
 * derived/education-rollup/index.json (#1807; gated since #2222): the
 * schema, and every row pointing at its own year's object, each year once,
 * so the index never sends the frontend anywhere else. It also keeps every
 * program year prod's index names (#3314), unless that year is named as
 * retired, and holds when prod's years cannot be read. Enforced by
 * "checkObject — an index must not drop a year prod names (#3314)" in
 * promotionContentGateEducationRollup.test.ts.
 */
function checkEducationRollupIndex(
  value: unknown,
  prod: StoredObject | null,
  ctx: CheckContext
): string | null {
  const parsed = EducationRollupIndexSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const seen = new Set<string>()
  for (const [i, row] of parsed.data.programYears.entries()) {
    const want = educationRollupObjectPath(row.programYear)
    if (row.path !== want) {
      return `programYears[${i}] (${row.programYear}) points at "${row.path}", not "${want}"`
    }
    if (seen.has(row.programYear)) {
      return `programYears names ${row.programYear} twice`
    }
    seen.add(row.programYear)
  }
  // The timelines it names (#2591): each at its own PY prefix, once.
  const seenTimelines = new Set<string>()
  for (const [i, row] of (parsed.data.timelines ?? []).entries()) {
    const want = educationTimelinePrefix(row.programYear)
    if (row.prefix !== want) {
      return `timelines[${i}] (${row.programYear}) points at "${row.prefix}", not "${want}"`
    }
    if (seenTimelines.has(row.programYear)) {
      return `timelines names ${row.programYear} twice`
    }
    seenTimelines.add(row.programYear)
  }
  return prod === null ? null : checkEducationRollupKeepsYears(seen, prod, ctx)
}

/**
 * CONTENT_GATE_RETIRE_EDUCATION_YEARS (#3314): program years, comma or
 * space separated. Anything else throws, so the gate fails closed
 * ("parseRetiredEducationYears" tests in
 * promotionContentGateEducationRollup.test.ts).
 */
export function parseRetiredEducationYears(raw: string | undefined): string[] {
  const years = new Set<string>()
  for (const token of (raw ?? '').split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d{4})-(\d{4})$/.exec(token)
    if (!m || Number(m[2]) !== Number(m[1]) + 1) {
      throw new Error(
        `CONTENT_GATE_RETIRE_EDUCATION_YEARS: "${token}" is not a program year (YYYY-YYYY)`
      )
    }
    years.add(token)
  }
  return [...years].sort()
}

/**
 * `programYears[].programYear` only, without the full schema: prod's index
 * was written by the previous release, which a tightened schema may reject
 * (ADR 0019 expand/contract). Null when even that cannot be read.
 */
function readProgramYearsLoosely(prod: StoredObject): string[] | null {
  const decoded = decodeStoredObject(prod)
  if (!decoded.ok) return null
  const rows = (decoded.value as { programYears?: unknown } | null)
    ?.programYears
  if (!Array.isArray(rows)) return null
  const years: string[] = []
  for (const row of rows) {
    const py = (row as { programYear?: unknown } | null)?.programYear
    if (typeof py !== 'string') return null
    years.push(py)
  }
  return years
}

function checkEducationRollupKeepsYears(
  staged: ReadonlySet<string>,
  prod: StoredObject,
  ctx: CheckContext
): string | null {
  const prodYears = readProgramYearsLoosely(prod)
  if (prodYears === null) {
    return "cannot read the program years production's index names, so it cannot show this index keeps them"
  }
  const retired = new Set(ctx.retiredEducationProgramYears ?? [])
  const dropped = prodYears
    .filter(py => !staged.has(py) && !retired.has(py))
    .sort()
  if (dropped.length === 0) return null
  const years = dropped.length === 1 ? 'year' : 'years'
  return `drops program ${years} ${dropped.join(', ')}, which production's index names; to retire a year on purpose, name it in CONTENT_GATE_RETIRE_EDUCATION_YEARS`
}

/**
 * derived/education-timeline/<PY>/{world,region-<n>,district-<id>}.json
 * (#2591): the shared-contracts schema the Education page reads it by (strict:
 * counts only), and the program year and entity its path names.
 */
function checkEducationTimeline(path: string, value: unknown): string | null {
  const parsed = EducationTimelineEntitySchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const named = parseEducationTimelinePath(path)
  if (!named) return `"${path}" is not an education timeline entity path`
  if (parsed.data.programYear !== named.programYear) {
    return `programYear is "${parsed.data.programYear}", but its path names ${named.programYear}`
  }
  const { kind, id } = parsed.data.entity
  if (kind !== named.kind || id !== named.id) {
    return `entity is ${kind}${id === null ? '' : ` ${id}`}, but its path names ${named.kind}${named.id === null ? '' : ` ${named.id}`}`
  }
  return null
}

/**
 * snapshots/<date>/district_<id>_reports.json (#1069; content-checked since
 * #1767, D-16): read the way the frontend reads it — fetchCdnDistrictReports
 * drops a file that fails DistrictReportsDatasetSchema, silently, so a file
 * that fails it is a missing overlay. Also the district its path names, the
 * program year of its LOGICAL date (a June close collected in July is the
 * June year's, as the pipeline places it), and no link, email or meeting
 * credential left in a place-text field (#2097): the reports scrubber must
 * find nothing to remove.
 */
function checkDistrictReports(path: string, value: unknown): string | null {
  const parsed = DistrictReportsDatasetSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const m = DISTRICT_REPORTS.exec(path)
  const r = parsed.data
  if (m && r.districtId !== m[2]) {
    return `districtId is ${JSON.stringify(r.districtId)}, but its path names district ${m[2]}`
  }
  if (m) {
    const want = programYearForSnapshotDate(m[1]!)
    if (r.programYear !== want) {
      return `programYear is ${JSON.stringify(r.programYear)}, but ${m[1]} is in ${want}`
    }
  }
  const scrub = repairReportsPlaceText(value)
  if (scrub.scrubbed > 0) {
    return `${scrub.scrubbed} place text value(s) carry a link, email or meeting credential (#2097)`
  }
  return null
}

/**
 * snapshots/<date>/meeting-times.json (#1814): the shared-contracts schema;
 * served under its own date with that logical date's program year; totals
 * = Σ districts; per district, scheduled ≤ clubs, the KPIs and every cell
 * ≤ scheduled, and every mode cell ≤ the all-meetings cell (a hybrid club
 * is in both mode grids, never more than once in a cell).
 */
function checkMeetingTimes(path: string, value: unknown): string | null {
  const parsed = MeetingTimesSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const m = parsed.data
  const dated = datedArtifact(
    m.snapshotDate,
    m.programYear,
    MEETING_TIMES.exec(path)?.[1]
  )
  if (dated !== null) return dated
  const rows = Object.entries(m.districts)
  const sum = (k: 'clubs' | 'scheduled') =>
    rows.reduce((n, [, d]) => n + d[k], 0)
  for (const [k, want] of [
    ['districts', rows.length],
    ['clubs', sum('clubs')],
    ['scheduled', sum('scheduled')],
  ] as const) {
    if (m.totals[k] !== want) {
      return `totals.${k} is ${m.totals[k]}, its districts sum to ${want}`
    }
  }
  for (const [id, d] of rows) {
    if (d.scheduled > d.clubs) {
      return `district ${id}: scheduled ${d.scheduled} > clubs ${d.clubs}`
    }
    if (d.inPerson > d.scheduled || d.onlineCapable > d.scheduled) {
      return `district ${id}: in person/online-capable above scheduled ${d.scheduled}`
    }
    if (m.regionMembership === null && d.region !== null) {
      return `district ${id}: region ${d.region} without a region membership`
    }
    const all = d.modes.all
    for (const mode of MEETING_TIMES_MODES) {
      const g = d.modes[mode]
      const cells = [...g.counts.flat(), ...g.noTime, g.modeNotStated]
      if (cells.some(n => n > d.scheduled)) {
        return `district ${id}: the ${mode} grid has a count above scheduled ${d.scheduled}`
      }
      if (mode === 'all') continue
      for (let day = 0; day < 7; day++) {
        for (let h = 0; h < 24; h++) {
          if (g.counts[day]![h]! > all.counts[day]![h]!) {
            return `district ${id}: ${mode} cell [${day}][${h}] is above the all-meetings cell`
          }
        }
      }
    }
  }
  return null
}

/**
 * The families that can carry a club's free-text `location`: district
 * snapshots and month-end revisions, analytics, reports sidecars and the
 * clubs-by-region files. The first four are the families the #3460 rewrite
 * cleaned; clubs-by-region was not touched by it and is gated as a
 * precaution. The test for each is promotionContentGateLocation.test.ts.
 */
const LOCATION_FAMILIES: readonly RegExp[] = [
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/district_[A-Za-z0-9]+\.json$/,
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/revisions\/\d{4}-\d{2}-\d{2}\/district_[A-Za-z0-9]+\.json$/,
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/analytics\/district_[A-Za-z0-9]+_[a-z-]+\.json$/,
  DISTRICT_REPORTS,
  /^snapshots\/(\d{4}-\d{2}-\d{2})\/clubs-by-region\/[A-Za-z0-9-]+\.json$/,
]

const SAFE_WORD = /^[A-Za-z0-9_]{1,40}$/

/**
 * Only a blank string, null or a missing key leaks nothing. Anything else
 * (text, or a number, array or object that could wrap text) is refused: the
 * analytics and clubPerformance files have no schema to catch an odd shape.
 * Enforced by promotionContentGateLocation.test.ts.
 */
function leaksText(value: unknown): boolean {
  if (value === null || value === undefined) return false
  return typeof value !== 'string' || value.trim() !== ''
}

/** Whether `key`, held by the object under `parent`, must publish nothing. */
type UnpublishedKey = (key: string, parent: string) => boolean

const isLocation: UnpublishedKey = key => key.toLowerCase() === 'location'

const isAddressStreet: UnpublishedKey = (key, parent) =>
  key.toLowerCase() === 'street' && parent.toLowerCase() === 'address'

/**
 * Where the first leaking value of an unpublished key is, or null. The key
 * matches in any casing at any depth; an empty or missing one passes, since
 * it leaks nothing. Returns only a path of safe key names and the nearest
 * club id, never the value: the step summary goes to CI logs.
 */
function findNonEmpty(
  value: unknown,
  unpublished: UnpublishedKey
): { path: string; club: string } | null {
  const walk = (
    node: unknown,
    path: string,
    club: string,
    parent: string
  ): { path: string; club: string } | null => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${path}[${i}]`, club, parent)
        if (hit) return hit
      }
      return null
    }
    if (typeof node !== 'object' || node === null) return null
    const row = node as Record<string, unknown>
    let here = club
    for (const key of ['clubId', 'club', 'clubNumber', 'Club Number', 'id']) {
      const id = row[key]
      if (
        (typeof id === 'string' || typeof id === 'number') &&
        /^[A-Za-z0-9]{1,12}$/.test(String(id))
      ) {
        here = String(id)
        break
      }
    }
    for (const [key, child] of Object.entries(row)) {
      const name = SAFE_WORD.test(key) ? key : '?'
      const at = path ? `${path}.${name}` : name
      if (unpublished(key, parent) && leaksText(child)) {
        return { path: at, club: here }
      }
      const hit = walk(child, at, here, key)
      if (hit) return hit
    }
    return null
  }
  return walk(value, '', '?', '')
}

/**
 * A promoted object must carry no non-empty club `location`: clubs type a
 * contact person into TI's Location (#3460), so it must not reach the public
 * CDN. Enforced by promotionContentGateLocation.test.ts.
 */
function checkNoClubLocation(path: string, value: unknown): string | null {
  const family = LOCATION_FAMILIES.find(f => f.test(path))
  if (!family) return null
  const hit = findNonEmpty(value, isLocation)
  if (!hit) return null
  const date = family.exec(path)![1]
  const file = path.slice(path.lastIndexOf('/') + 1)
  return `${date} ${file}: club ${hit.club} (${hit.path}) carries a free-text location; it can hold people's names and is never promoted (#3472, #3460)`
}

/**
 * The club id of the first point finer than the published precision: an
 * object's `lat`/`lng`, or a world-points `[id, lat, lng, …]` tuple.
 */
function findFineCoordinate(node: unknown, club = '?'): string | null {
  if (typeof node !== 'object' || node === null) return null
  const fine = (v: unknown) => typeof v === 'number' && roundCoordinate(v) !== v
  const row = node as Record<string, unknown>
  const id = row['clubId'] ?? row['Club Number'] ?? row['id'] ?? row['0']
  const here =
    typeof id === 'string' && /^[A-Za-z0-9]{1,12}$/.test(id) ? id : club
  const tuple = Array.isArray(node) && typeof node[0] === 'string'
  if (fine(row['lat']) || fine(row['lng'])) return here
  if (tuple && (fine(node[1]) || fine(node[2]))) return here
  for (const child of Object.values(row)) {
    const hit = findFineCoordinate(child, here)
    if (hit !== null) return hit
  }
  return null
}

/**
 * A written file must carry no club point finer than about 100 m: it can give
 * away a home address (#3593). Never names the point.
 */
function checkCoordinatePrecision(path: string, value: unknown): string | null {
  if (!LOCATION_FAMILIES.some(f => f.test(path))) return null
  const club = findFineCoordinate(value)
  return club === null
    ? null
    : `${path}: club ${club} has coordinates finer than 3 decimal places, which are never promoted (#3593)`
}

/**
 * A promoted object must carry no non-empty `address.street`: clubs type
 * home addresses there (#3593). Every family is checked, since a month-end
 * revision 0 is a byte copy of a file an older release may have written.
 * Enforced by promotionContentGateLocation.test.ts.
 */
function checkNoClubStreet(path: string, value: unknown): string | null {
  const hit = findNonEmpty(value, isAddressStreet)
  if (!hit) return null
  return `${path}: club ${hit.club} (${hit.path}) carries a street; it can be a home address and is never promoted (#3593)`
}

function checkLatest(value: unknown): string | null {
  const date = (value as { latestSnapshotDate?: unknown } | null)
    ?.latestSnapshotDate
  return calendarDate(date) === null
    ? `latestSnapshotDate is not a YYYY-MM-DD date: ${JSON.stringify(date)?.slice(0, 40)}`
    : null
}

/** Content-check one object. Returns the failure reason, or null. */
export function checkObject(
  check: PlannedCheck,
  object: StoredObject,
  prod: StoredObject | null,
  ctx: CheckContext
): string | null {
  if (check.expectedSha256 !== undefined) {
    const hash = checkWrittenHash(object, check.expectedSha256)
    if (hash !== null) return hash
  }
  const decoded = decodeStoredObject(object)
  if (!decoded.ok) return decoded.reason
  const value = decoded.value

  // #2026: club contact email/phone are never promoted. Names the path,
  // never the value, so the step summary stays safe to read.
  const contact = findClubContactField(value)
  if (contact !== null) {
    return `${contact} is a non-empty club contact field; email/phone are never promoted (#2026)`
  }

  // The objects this run promotes carry a manifest hash, carried sidecars
  // included; sampled objects do not. Enforced by
  // promotionContentGateLocation.test.ts.
  if (check.expectedSha256 !== undefined) {
    const location = checkNoClubLocation(check.path, value)
    if (location !== null) return location
    const precision = checkCoordinatePrecision(check.path, value)
    if (precision !== null) return precision
    const street = checkNoClubStreet(check.path, value)
    if (street !== null) return street
  }

  switch (check.kind) {
    case 'time-series-metadata':
      return checkTimeSeriesMetadata({ ok: true, body: JSON.stringify(value) })
        .failure
    case 'time-series-program-year':
      return checkProgramYear(value, prod)
    case 'competitive-awards':
      return checkAwards(check.path, value, ctx)
    case 'district-analytics':
      return checkDistrictAnalytics(value)
    case 'snapshot-index':
      return checkDistrictSnapshotIndex({
        ok: true,
        body: JSON.stringify(value),
      })
    case 'district-region-history':
      return checkRegionHistory(value)
    case 'club-district-history-index':
      return checkClubHistoryIndex(value, ctx)
    case 'club-district-history-shard':
      return checkClubHistoryShard(check.path, value)
    case 'charter-cohort-survival':
      return checkCharterSurvival(check.path, value)
    case 'charter-cohort-survival-rollup':
      return checkCharterSurvivalRollup(check.path, value)
    case 'closed-club-name-index':
      return checkClosedClubNames(value)
    case 'region-rollups':
      return checkRegionRollups(check.path, value)
    case 'clubs-by-region-shard':
      return checkClubsByRegionShard(check.path, value)
    case 'clubs-by-region-world':
      return checkClubsByRegionWorld(check.path, value)
    case 'clubs-by-region-world-points':
      return checkClubsByRegionWorldPoints(check.path, value)
    case 'region-membership-series':
      return checkRegionSeries(check.path, value)
    case 'reports-rollups':
      return checkReportsRollups(check.path, value)
    case 'district-reports':
      return checkDistrictReports(check.path, value)
    case 'meeting-times':
      return checkMeetingTimes(check.path, value)
    case 'club-standing':
      return checkClubStanding(check.path, value)
    case 'club-standing-latest':
      return checkClubStandingLatest(value, ctx)
    case 'education-rollup-program-year':
      return checkEducationRollupYear(check.path, value)
    case 'education-rollup-index':
      return checkEducationRollupIndex(value, prod, ctx)
    case 'education-timeline':
      return checkEducationTimeline(check.path, value)
    case 'reconciliation-revision-index':
      return checkRevisionIndex(check.path, value)
    case 'reconciliation-revision-rankings':
      return checkRevisionRankings(value)
    case 'latest':
      return checkLatest(value)
    case 'reconciliation-revision':
    case 'json':
      return null
  }
}

/**
 * `snapshots/<monthEnd>/revisions/index.json` (#2475): the shared contract
 * (strictly ascending revisions, `final` a listed revision) and the month
 * end its path names, so What Changed never reads another month's index.
 */
function checkRevisionIndex(path: string, value: unknown): string | null {
  const parsed = ReconciliationRevisionIndexSchema.safeParse(value)
  if (!parsed.success) {
    return `schema validation failed: ${summarizeZodIssues(parsed.error.issues)}`
  }
  const served = RECONCILIATION_REVISION_INDEX.exec(path)?.[1]
  return parsed.data.monthEnd === served
    ? null
    : `indexes ${parsed.data.monthEnd} but is served under ${served}`
}

/**
 * `snapshots/<monthEnd>/revisions/<asOf>/all-districts-rankings.json`
 * (#2475 phase 3): a copy of the month end's rankings file, so the same
 * contract, and at least one district (the transform never writes an empty
 * rankings file).
 */
function checkRevisionRankings(value: unknown): string | null {
  const result = validateAllDistrictsRankings(value)
  if (!result.success || !result.data) {
    return result.error ?? 'not an all-districts rankings file'
  }
  return result.data.rankings.length === 0
    ? 'no district — a rankings file always lists the districts it ranked'
    : null
}

/**
 * `v1/latest.json` must name a date the snapshot index lists for at least
 * one district, or the frontend opens on a date it has no district data for.
 * (Not "equals the index's max date": a run can legitimately add a dated
 * directory with no district file, e.g. global-only outputs.)
 */
export function checkLatestAgreesWithIndex(
  latest: StoredObject,
  index: StoredObject
): string | null {
  const l = decodeStoredObject(latest)
  const i = decodeStoredObject(index)
  if (!l.ok) return `${LATEST_PATH}: ${l.reason}`
  if (!i.ok) return `${SNAPSHOT_INDEX_PATH}: ${i.reason}`
  const date = (l.value as { latestSnapshotDate?: unknown } | null)
    ?.latestSnapshotDate
  const districts = (i.value as { districts?: unknown } | null)?.districts
  if (typeof date !== 'string' || typeof districts !== 'object' || !districts) {
    return 'latest manifest or snapshot index has the wrong shape'
  }
  const listed = Object.values(districts as Record<string, unknown>).some(
    dates => Array.isArray(dates) && dates.includes(date)
  )
  return listed
    ? null
    : `${LATEST_PATH} names ${date}, but no district in ${SNAPSHOT_INDEX_PATH} lists that date`
}

export interface ContentGateInput {
  changedCount: number
  results: CheckResult[]
  notJson?: number
  sampledOut?: number
  /** Run-manifest objects under the promoted prefixes (all read, #1762). */
  manifestCount?: number
  /** Set when the gate could not list or read: fail closed. */
  error?: string
  /** Education years retired by override (#3314), for the record. */
  retiredEducationProgramYears?: readonly string[]
  /** Storage retries the run spent, against its budget (#3269). */
  retries?: RetriesSpent
}

export interface RetriesSpent {
  spent: number
  budget: number
}

export interface ContentGateResult {
  promote: boolean
  changedCount: number
  checked: CheckResult[]
  failures: Array<{ path: string; reason: string }>
  notJson: number
  sampledOut: number
  manifestCount: number
  reason: string
  /** Education years retired by override (#3314). */
  retiredEducationProgramYears: string[]
  /** Null when the gate stopped before it could count them. */
  retries: RetriesSpent | null
}

export function evaluateContentGate(
  input: ContentGateInput
): ContentGateResult {
  const failures = input.results
    .filter(r => r.failure !== null)
    .map(r => ({ path: r.path, reason: r.failure as string }))
  const base = {
    changedCount: input.changedCount,
    checked: input.results,
    notJson: input.notJson ?? 0,
    sampledOut: input.sampledOut ?? 0,
    manifestCount: input.manifestCount ?? 0,
    retiredEducationProgramYears: [
      ...(input.retiredEducationProgramYears ?? []),
    ],
    retries: input.retries ? { ...input.retries } : null,
  }

  if (input.error) {
    return {
      ...base,
      promote: false,
      failures: [{ path: '(gate)', reason: input.error }],
      reason: `content gate could not run — failing closed: ${input.error}`,
    }
  }

  return {
    ...base,
    promote: failures.length === 0,
    failures,
    reason:
      failures.length === 0
        ? `all ${input.results.length} checked object(s) decode, parse and have the expected shape`
        : `${failures.length} of ${input.results.length} checked object(s) fail decoding, parsing or shape`,
  }
}

/** What each kind asserts, for the step summary. */
export const ASSERTIONS: Record<ObjectKind | 'cross-check', string> = {
  'time-series-metadata':
    'one Content-Encoding layer peeled, no gzip left, JSON, TimeSeriesIndexMetadataSchema, a program year listed',
  'time-series-program-year':
    'decoded as above, ProgramYearIndexFileSchema, a last point with a real date, not older than production’s last point',
  'competitive-awards':
    'decoded, clubStrengthAward.allDistricts non-empty; current PY: priorYearAvgClubSize not null for every district (#1704)',
  'district-analytics': 'decoded, has `metadata` and `data` objects',
  'snapshot-index': 'decoded, `districts` maps ids to YYYY-MM-DD arrays',
  'district-region-history':
    'decoded, DistrictRegionHistorySchema, at least one district (#1820)',
  'club-district-history-index':
    'decoded, ClubDistrictHistoryIndexSchema, at least one club and shard, every listed shard staged, no shard prod serves dropped (#1782)',
  'club-district-history-shard':
    'decoded, ClubDistrictHistoryShardSchema, the shard its path names, at least one club, every club in the shard its id maps to (#1782)',
  'charter-cohort-survival':
    'decoded, CharterCohortSurvivalFileSchema, the district its path names, curves for every program year it lists (#2061)',
  'charter-cohort-survival-rollup':
    'decoded, CharterCohortSurvivalRollupFileSchema, the scope its path names, curves for every program year it lists (#1818)',
  'closed-club-name-index':
    'decoded, ClosedClubNameIndexSchema (id, name, lastSeen only), totalClubs = its rows, no club listed twice (#2062)',
  'region-rollups':
    'decoded, RegionRollupsSchema, served under its snapshotDate with that date’s program year, world = Σ districts, each region = Σ its districts (#1799)',
  'clubs-by-region-shard':
    'decoded, ClubsByRegionShardSchema (strict rows: no contact, link or meeting field), served under its snapshotDate and region key with that date’s program year, counts = its rows, every club from a listed district, no link in a name (#1800)',
  'clubs-by-region-world':
    'decoded, ClubsByRegionWorldSchema (no map points), served under its snapshotDate with that date’s program year, shards at their own paths summing to the totals (#1800)',
  'clubs-by-region-world-points':
    'decoded, ClubsByRegionWorldPointsSchema, served under its snapshotDate with that date’s program year, count = its points, no club twice (#1800)',
  'region-membership-series':
    'decoded, RegionMembershipSeriesSchema, served under its programYear, every date in that year and ascending, each district in one region, world = Σ regions (null where a region is) (#2127)',
  'district-reports':
    'decoded, DistrictReportsDatasetSchema (what the frontend accepts), the districtId its path names, its logical date’s program year, no link, email or meeting credential in place text (#1767)',
  'reports-rollups':
    'decoded, ReportsRollupsSchema, served under its snapshotDate with that date’s program year, a district without reports null throughout, world = Σ districts, each region = Σ its districts, null when any district is (#2012)',
  'education-rollup-program-year':
    'decoded, EducationRollupProgramYearSchema (what the frontend reads), the program year its path names (#2222)',
  'education-rollup-index':
    'decoded, EducationRollupIndexSchema, every program year once, each row at derived/education-rollup/<PY>.json (#2222), no program year production’s index names dropped unless named as retired (#3314)',
  'education-timeline':
    'decoded, EducationTimelineEntitySchema (strict: counts only), the program year and entity its path names (#2591)',
  'meeting-times':
    'decoded, MeetingTimesSchema, served under its snapshotDate with that date’s program year, totals = Σ districts, each district’s counts within its clubs and every mode cell within the all-meetings cell (#1814)',
  'club-standing':
    'decoded, ClubStandingSchema (strict: the allowlisted keys, no street, location, link or person field), served under its snapshotDate, this release’s schemaVersion, at least one club, each filed under its own club number with every place inside its group (#3595)',
  'club-standing-latest':
    'decoded, ClubStandingLatestSchema, naming the file for its date at snapshots/<date>/club-standing.json, a date staging lists (#3595)',
  'reconciliation-revision':
    'decoded, JSON, no club contact field; a sample of its own so revisions never displace month-end objects (#2486)',
  'reconciliation-revision-index':
    'decoded, ReconciliationRevisionIndexSchema (ascending revisions, final a listed revision), the month end its path names; always checked (#2475)',
  'reconciliation-revision-rankings':
    'decoded, the all-districts rankings contract (validateAllDistrictsRankings), at least one district; always checked (#2475)',
  latest: 'decoded, latestSnapshotDate is a real date',
  json: 'decoded (no nested gzip) and parses as JSON; every kind: no non-empty club email/phone (#2026)',
  'cross-check': 'latest.json’s date is listed by the snapshot index',
}

const MAX_LISTED = 300

export function buildContentGateSummary(result: ContentGateResult): string {
  const lines = [
    '## 🧪 Content gate (staging objects promotion would copy, #1715)',
    '',
    `- **Result**: ${result.promote ? '✅ pass' : '❌ **HOLD**'} — ${result.reason}`,
    `- Written by this run (run manifest, every one read): ${result.manifestCount} · changed objects vs production: ${result.changedCount} · checked: ${result.checked.length} · not JSON: ${result.notJson} · not written by this run and outside the sample: ${result.sampledOut}`,
    ...(result.retries
      ? [
          `- Storage retries: ${result.retries.spent} of ${result.retries.budget} spent`,
        ]
      : []),
    ...(result.retiredEducationProgramYears.length > 0
      ? [
          `- **Education program years retired by override** (CONTENT_GATE_RETIRE_EDUCATION_YEARS, #3314): ${result.retiredEducationProgramYears.join(', ')}`,
        ]
      : []),
    '',
    '| Kind | Checked | Failed | Asserted |',
    '| --- | ---: | ---: | --- |',
  ]
  const kinds = [...new Set(result.checked.map(c => c.kind))].sort()
  for (const kind of kinds) {
    const of = result.checked.filter(c => c.kind === kind)
    const failed = of.filter(c => c.failure !== null).length
    lines.push(`| ${kind} | ${of.length} | ${failed} | ${ASSERTIONS[kind]} |`)
  }
  lines.push('')

  if (result.failures.length > 0) {
    lines.push('### Failures', '', '| Object | Reason |', '| --- | --- |')
    const cell = (s: string) => s.replaceAll('|', '\\|')
    for (const f of result.failures.slice(0, MAX_LISTED)) {
      lines.push(`| ${cell(f.path)} | ${cell(f.reason)} |`)
    }
    lines.push('')
  }

  lines.push('<details><summary>Objects checked</summary>', '')
  for (const c of result.checked.slice(0, MAX_LISTED)) {
    lines.push(`- ${c.failure === null ? '✅' : '❌'} \`${c.path}\``)
  }
  if (result.checked.length > MAX_LISTED) {
    lines.push(`- _…and ${result.checked.length - MAX_LISTED} more_`)
  }
  lines.push('', '</details>', '')
  return lines.join('\n')
}
