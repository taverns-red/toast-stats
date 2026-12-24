/**
 * CDN Client — Fetches pre-computed analytics directly from Cloud CDN
 *
 * The data pipeline writes JSON files to GCS which are served via Cloud CDN
 * at cdn.taverns.red. This client constructs URLs to these files and fetches
 * them directly, bypassing the Express backend for static analytics data.
 *
 * File layout in GCS:
 *   v1/latest.json                              → current snapshot date
 *   v1/dates.json                               → all available dates
 *   snapshots/{date}/analytics/district_{id}_{type}.json → per-district analytics
 *   config/district-snapshot-index.json          → date availability per district
 *
 * Fixes: #168 — Serve analytics via GCS + Cloud CDN
 */

import {
  MEETING_TIMES_FILE,
  parseMeetingTimes,
  type MeetingTimesView,
} from '../utils/meetingTimesRollup'
import {
  CLUBS_BY_REGION_DIR,
  CLUBS_BY_REGION_WORLD_FILE_NAME,
  ClubsByRegionShardReaderSchema,
  ClubsByRegionWorldReaderSchema,
  clubsByRegionShardFileName,
  DistrictRegionHistorySchema,
  DistrictReportsDatasetReaderSchema,
  EDUCATION_ROLLUP_INDEX_PATH,
  EducationRollupIndexReaderSchema,
  EducationRollupProgramYearReaderSchema,
  educationRollupObjectPath,
  EducationTimelineEntityReaderSchema,
  ClubEducationFileReaderSchema,
  clubEducationObjectPath,
  type ClubEducationFile,
  educationTimelineEntityPath,
  GlobalClubRaceReaderSchema,
  GlobalHistorySchema,
  GlobalTotalsSchema,
  GLOBAL_CLUB_RACE_FILE_NAME,
  GLOBAL_HISTORY_OBJECT_PATH,
  GLOBAL_TOTALS_FILE_NAME,
  REGION_ROLLUPS_FILE_NAME,
  REGION_ROLLUPS_REGION_SOURCE,
  RegionMembershipSeriesReaderSchema,
  RegionRollupsReaderSchema,
  regionMembershipSeriesPath,
  REPORTS_ROLLUPS_FILE_NAME,
  ReconciliationRevisionIndexSchema,
  REINSTATABLE_CLUBS_FILE_NAME,
  ReinstatableClubsReaderSchema,
  ReportsRollupsReaderSchema,
  SUSPENDED_CLUBS_FILE_NAME,
  SuspendedClubsReaderSchema,
  type ClubsByRegionShard,
  type ClubsByRegionWorld,
  type DistrictRegionHistory,
  type DistrictReportsDataset,
  type EducationRollupIndex,
  type EducationRollupProgramYear,
  type EducationTimelineEntity,
  type EducationTimelineEntityKind,
  type GlobalClubRace,
  type GlobalHistory,
  type GlobalTotals,
  type ReconciliationRevisionIndex,
  type RegionMembershipSeries,
  type RegionRollups,
  type ReinstatableClubs,
  type ReportsRollups,
  type SuspendedClubs,
} from '@taverns-red/shared-contracts'

import {
  snapshotDateFromManifest,
  type SnapshotDate,
} from '../types/snapshotDate'

import { recordCdnResponse } from './cdnCacheTracker'
import { CdnFetchError } from './cdnFetchError'

// CDN base URL — set via VITE_CDN_BASE_URL at build time (#316)
// Production build: https://cdn.taverns.red (default)
// PR preview build: https://cdn-staging.taverns.red (staging bucket via CDN, #1995)
const CDN_BASE_URL: string = __CDN_BASE_URL__

function cdnBaseUrl(): string {
  return CDN_BASE_URL
}

/**
 * CDN manifest — returned by v1/latest.json
 */
export interface CdnManifest {
  _format?: { version: string; type: string }
  latestSnapshotDate: string
  generatedAt: string
}

/**
 * CDN dates index — returned by v1/dates.json
 */
export interface CdnDatesIndex {
  _format?: { version: string; type: string }
  dates: string[]
  count: number
  generatedAt: string
}

// Cache the latest snapshot date to avoid re-fetching on every hook call
let cachedManifest: CdnManifest | null = null
let manifestPromise: Promise<CdnManifest> | null = null
const MANIFEST_TIMEOUT_MS = 5000

/**
 * Fetch the CDN manifest to discover the current snapshot date.
 * Caches the result for the lifetime of the page (SPA).
 */
export async function fetchCdnManifest(): Promise<CdnManifest> {
  if (cachedManifest) return cachedManifest
  if (manifestPromise) return manifestPromise

  // Pages wait on this read (#3195), so a stall must become an error. The
  // catch below clears manifestPromise, so the next call retries. Tested in
  // useDistrictCachedDates.manifestStall.test.tsx.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), MANIFEST_TIMEOUT_MS)
  manifestPromise = fetch(`${cdnBaseUrl()}/v1/latest.json`, {
    signal: controller.signal,
  })
    .then(res => {
      if (!res.ok) throw new Error(`CDN manifest fetch failed: ${res.status}`)
      recordCdnResponse(res)
      return res.json() as Promise<CdnManifest>
    })
    .then(manifest => {
      cachedManifest = manifest
      return manifest
    })
    .catch(err => {
      manifestPromise = null // Allow retry on next call
      throw err
    })
    .finally(() => clearTimeout(timer))

  return manifestPromise
}

/**
 * Fetch the pipeline's newest snapshot date, branded (#1323).
 *
 * The blessed mint for every "just give me the latest" read. `CdnManifest`
 * itself stays unbranded — it is a raw remote payload, and branding a field on
 * arrival would be laundering — so this is where the manifest's claim gets
 * validated exactly once instead of at each of its ~8 call sites.
 *
 * Throws if the manifest carries no usable date: a manifest we cannot trust is
 * a pipeline failure, and fetching `snapshots/undefined/…` would only turn it
 * into a confusing 404.
 */
export async function fetchLatestSnapshotDate(): Promise<SnapshotDate> {
  const manifest = await fetchCdnManifest()
  const latest = snapshotDateFromManifest(manifest)
  if (!latest) {
    throw new Error(
      `CDN manifest has no valid latestSnapshotDate: ${JSON.stringify(manifest.latestSnapshotDate)}`
    )
  }
  return latest
}

/**
 * Fetch all available snapshot dates from CDN.
 */
export async function fetchCdnDates(): Promise<CdnDatesIndex> {
  const res = await fetch(`${cdnBaseUrl()}/v1/dates.json`)
  if (!res.ok) throw new Error(`CDN dates fetch failed: ${res.status}`)
  recordCdnResponse(res)
  return res.json() as Promise<CdnDatesIndex>
}

/**
 * CDN rankings — returned by v1/rankings.json
 * Generated from all-districts-rankings.json during the data pipeline (#173)
 */
export interface CdnRankingsData {
  _format?: { version: string; type: string }
  rankings: Array<{
    districtId: string
    districtName: string
    region: string
    paidClubs: number
    paidClubBase: number
    clubGrowthPercent: number
    totalPayments: number
    paymentBase: number
    paymentGrowthPercent: number
    activeClubs: number
    distinguishedClubs: number
    selectDistinguished: number
    presidentsDistinguished: number
    distinguishedPercent: number
    clubsRank: number
    paymentsRank: number
    distinguishedRank: number
    aggregateScore: number
    overallRank: number
    /**
     * Clubs this district chartered since July 1 of the program year the file
     * belongs to — cumulative, and the input to the District Club Growth
     * Achievement (#1473). Published on every rankings row since #336
     * (`all-districts-rankings.schema.ts`) and populated on 94/94 live rows,
     * but undeclared here until #1475 — the wire had it, the type didn't.
     *
     * Optional because a pre-#336 archived file can omit it, and because
     * "absent" must stay distinguishable from `0`: a missing field is *not
     * available*, never *chartered nothing*.
     *
     * **Not monotonic per district.** Clubs chartered this program year MOVE
     * between districts, and the count follows them (9 decreases in PY
     * 2025-26; the global sum is strictly monotonic). So a checkpoint verdict
     * must be read from a dated file at the checkpoint (the first one after
     * TI's month-end close, #3445), never today's — see
     * `fetchCdnRankingsForDateExact` and `useClubGrowthMilestones`.
     *
     * Other fields the wire carries and this type still omits (R7 inventory,
     * 2026-08-31): `smedleyDistinguished`, `dspSubmitted`, `trainingMet`,
     * `marketAnalysisSubmitted`, `communicationPlanSubmitted`,
     * `regionAdvisorVisitMet`, `clubsWith20PlusMembers`, `newPayments`,
     * `aprilPayments`, `octoberPayments`, `latePayments`, `charterPayments`.
     */
    newCharteredClubs?: number
    /**
     * Clubs suspended this program year (#1497), from the same
     * `Charter Date/Suspend Date` column. Absent or a census-wide 0 means
     * not collected — unknown, never zero (#1757; see `readGrowthCounts`).
     */
    suspendedClubs?: number
  }>
  /**
   * The dashboard **as-of** date (`metadata.sourceCsvDate`). This advances past
   * the pinned snapshot date during month-end reconciliation — it is a
   * display/provenance value ONLY. Never key a per-snapshot fetch, query key, or
   * date comparison on it (that is the #1315 blank-UI class). Key those on the
   * page-owned snapshot date (`effectiveDate`) per R3.
   */
  asOfDate: string
  /** Snapshot used to build the latest rankings publication, when known. */
  sourceSnapshotDate?: string
  /**
   * The pinned snapshot date this data lives under. Set to its `date` argument
   * by `fetchCdnRankingsForDate`; `undefined` on the `fetchCdnRankings()` latest
   * path and whenever the per-date file 404s and we fall back to latest.
   */
  snapshotDate?: SnapshotDate
  generatedAt: string
}

/**
 * Fetch district rankings from CDN.
 * The pipeline writes v1/rankings.json from all-districts-rankings.json.
 */
export async function fetchCdnRankings(): Promise<CdnRankingsData> {
  const res = await fetch(`${cdnBaseUrl()}/v1/rankings.json`)
  if (!res.ok) throw new Error(`CDN rankings fetch failed: ${res.status}`)
  recordCdnResponse(res)
  const raw = (await res.json()) as {
    _format?: CdnRankingsData['_format']
    rankings: CdnRankingsData['rankings']
    date: string
    snapshotDate?: string
    generatedAt: string
  }
  // The latest file carries its as-of date as a bare `date`; expose it under the
  // unambiguous `asOfDate`. There is no pinned snapshot on the latest path.
  const data: CdnRankingsData = {
    rankings: raw.rankings,
    asOfDate: raw.date,
    generatedAt: raw.generatedAt,
  }
  if (raw.snapshotDate !== undefined) {
    data.sourceSnapshotDate = raw.snapshotDate
  }
  if (raw._format) data._format = raw._format
  return data
}

/**
 * Fetch district rankings for a specific snapshot date — **exactly**, with no
 * substitution (#1475).
 *
 * A missing per-date file returns `null`, which the caller must render as "not
 * available". This is the variant every *historical verdict* has to use: the
 * falling-back sibling below would answer a September 30 question with today's
 * cumulative numbers, which reads as a milestone earned on a day it wasn't.
 * (`newCharteredClubs` is not per-district monotonic — clubs chartered this
 * program year move districts — so "today's number" is not even a safe upper
 * bound for a past date.)
 */
export async function fetchCdnRankingsForDateExact(
  date: SnapshotDate
): Promise<CdnRankingsData | null> {
  const url = `${cdnBaseUrl()}/snapshots/${date}/all-districts-rankings.json`
  const res = await fetch(url)
  if (!res.ok) return null
  recordCdnResponse(res)
  const raw = (await res.json()) as {
    metadata?: { sourceCsvDate?: string; calculatedAt?: string }
    rankings: CdnRankingsData['rankings']
  }
  return {
    rankings: raw.rankings,
    // The file lives under `date` (the pinned snapshot); its `sourceCsvDate` is
    // the advancing as-of date. During closing these DIVERGE — keep them apart.
    // Live checkpoint files show it plainly: `snapshots/2025-09-30/` carries
    // sourceCsvDate 2025-10-10, `snapshots/2026-03-31/` carries 2026-04-07.
    snapshotDate: date,
    asOfDate: raw.metadata?.sourceCsvDate || date,
    generatedAt: raw.metadata?.calculatedAt || new Date().toISOString(),
  }
}

/**
 * Fetch district rankings for a specific snapshot date.
 * Falls back to v1/rankings.json if the per-date file doesn't exist.
 *
 * That fallback is deliberate for "show the page something" reads, and is a
 * hazard for anything that draws a conclusion about a specific date — it
 * signals itself only by leaving `snapshotDate` unset (see
 * `useDistrictRanking`). Prefer {@link fetchCdnRankingsForDateExact} whenever
 * the wrong date's numbers would be worse than no numbers.
 */
export async function fetchCdnRankingsForDate(
  date: SnapshotDate
): Promise<CdnRankingsData> {
  const exact = await fetchCdnRankingsForDateExact(date)
  return exact ?? fetchCdnRankings()
}

/**
 * Single ranked entry in a competitive award leaderboard (#330)
 */
export interface CompetitiveAwardRanking {
  districtId: string
  districtName: string
  region: string
  rank: number
  value: number
  isWinner: boolean
}

/**
 * Per-district summary of competitive award standings (#330)
 */
export interface CompetitiveAwardsByDistrict {
  extensionRank: number
  extensionValue: number
  extensionIsWinner: boolean
  twentyPlusRank: number
  twentyPlusValue: number
  twentyPlusIsWinner: boolean
  retentionRank: number
  retentionValue: number
  retentionIsWinner: boolean
  /** President's Membership Retention Award estimate (#1614). Absent before
      April, on older files, and for districts left out of the ranking. */
  membershipRetentionRank?: number
  membershipRetentionValue?: number
  membershipRetentionIsWinner?: boolean
}

/** Where the President's Membership Retention Award estimate stands (#1614). */
export type MembershipRetentionStatus =
  'not-started' | 'in-progress' | 'final' | 'baseline-missing'

/** One ranked district in the membership retention estimate (#1614). */
export interface MembershipRetentionStanding extends CompetitiveAwardRanking {
  /** April renewals */
  retained: number
  /** October + late renewals + new and charter members as of March 31 */
  base: number
}

/** President's Membership Retention Award, Toast Stats estimate (#1614). */
export interface MembershipRetentionAward {
  status: MembershipRetentionStatus
  /** The March 31 close the baseline came from (YYYY-03-31) */
  baselineDate?: string
  standings: MembershipRetentionStanding[]
}

/**
 * Distinguished District tier (#332)
 */
export type DistinguishedDistrictTier =
  | 'Unknown'
  | 'NotDistinguished'
  | 'Distinguished'
  | 'Select'
  | 'Presidents'
  | 'Smedley'

export interface DistinguishedDistrictPrerequisites {
  dspSubmitted: boolean
  trainingMet: boolean
  marketAnalysisSubmitted: boolean
  communicationPlanSubmitted: boolean
  regionAdvisorVisitMet: boolean
}

export interface DistinguishedDistrictGap {
  tier: DistinguishedDistrictTier
  paymentGrowthGap: number
  clubGrowthGap: number
  distinguishedPercentGap: number
  netClubGrowthGap: number
  /**
   * Program-year baselines, propagated by analytics-core (#555) so the
   * UI can derive concrete unit counts from gap percentages. Optional
   * to tolerate older CDN snapshots that predate the field.
   */
  paidClubBase?: number
  paymentBase?: number
}

export interface DistinguishedDistrictStatus {
  districtId: string
  currentTier: DistinguishedDistrictTier
  allPrerequisitesMet: boolean
  prerequisites: DistinguishedDistrictPrerequisites
  nextTierGap: DistinguishedDistrictGap | null
  /**
   * Signed actual net change in paid clubs this program year
   * (`paidClubs − paidClubBase`). Distinct from `nextTierGap`'s
   * clamped `netClubGrowthGap` (#684). Optional to tolerate CDN
   * snapshots written before the field existed — consumers fall back
   * to deriving it from the rankings row.
   */
  netClubGrowth?: number
  /**
   * Absolute counts remaining to the *minimum* (Distinguished) tier for
   * the three headline metrics (#686, epic #683 F4). `max(0, target −
   * current)` against the Distinguished tier thresholds; 0 means that
   * metric's minimum is met. Optional to tolerate CDN snapshots written
   * before the fields existed — consumers derive from the rankings row.
   */
  paymentsRemaining?: number
  paidClubsRemaining?: number
  distinguishedClubsRemaining?: number
}

/**
 * Competitive award standings + Distinguished District status for a snapshot
 * (#330, #332)
 */
export interface CompetitiveAwardStandings {
  metadata: {
    snapshotId: string
    calculatedAt: string
    totalDistricts: number
  }
  extensionAward: CompetitiveAwardRanking[]
  twentyPlusAward: CompetitiveAwardRanking[]
  retentionAward: CompetitiveAwardRanking[]
  /** Absent on files built before #1614. */
  membershipRetentionAward?: MembershipRetentionAward
  byDistrict: Record<string, CompetitiveAwardsByDistrict>
  /** Per-district Distinguished District tier status (#332) */
  distinguishedDistrict?: Record<string, DistinguishedDistrictStatus>
  /** District Club Strength Award — 10%+ avg club size growth YoY (#333) */
  clubStrengthAward?: {
    qualifyingDistricts: Array<{
      districtId: string
      districtName: string
      region: string
      currentAvgClubSize: number
      priorYearAvgClubSize: number | null
      growthPercent: number | null
      qualifies: boolean
    }>
    allDistricts: Array<{
      districtId: string
      growthPercent: number | null
      qualifies: boolean
    }>
  }
  /** District Leadership Excellence Award — 3+ consecutive Distinguished years (#333) */
  leadershipExcellenceAward?: {
    qualifyingDistricts: Array<{
      districtId: string
      districtName: string
      region: string
      consecutiveYears: number
      qualifies: boolean
    }>
    allDistricts: Array<{
      districtId: string
      consecutiveYears: number
      qualifies: boolean
      /** Mid-year: on course to receive the award at the close (#1609).
          Absent on snapshots built before #1609. */
      onTrack?: boolean
    }>
  }
  /** Officer Awards — PQD and CGD (#333) */
  officerAwards?: {
    educationTraining: Array<{
      districtId: string
      districtName: string
      region: string
      qualifies: boolean
    }>
    clubGrowth: Array<{
      districtId: string
      districtName: string
      region: string
      qualifies: boolean
    }>
  }
  /** Payment breakdown per district (#327) */
  paymentBreakdown?: Record<
    string,
    {
      newPayments: number
      aprilPayments: number
      octoberPayments: number
      latePayments: number
      charterPayments: number
      totalPayments: number
    }
  >
}

/**
 * Fetch competitive award standings for a specific snapshot date (#330).
 * Returns null if the file does not exist (legacy snapshots).
 */
export async function fetchCdnCompetitiveAwards(
  date: SnapshotDate
): Promise<CompetitiveAwardStandings | null> {
  const url = `${cdnBaseUrl()}/snapshots/${date}/competitive-awards.json`
  const res = await fetch(url)
  if (!res.ok) {
    return null
  }
  recordCdnResponse(res)
  return res.json() as Promise<CompetitiveAwardStandings>
}

/**
 * The per-district analytics files the pipeline still writes. The other 8
 * (membership, clubhealth, …, club-trends-index) were retired in #1798.
 */
export type CdnAnalyticsType = 'analytics' | 'performance-targets'

/**
 * Construct a CDN URL for a pre-computed analytics file.
 *
 * @param date - Snapshot date (YYYY-MM-DD)
 * @param districtId - District ID
 * @param type - Analytics file type: 'analytics' or 'performance-targets'
 *   (the only two per-district files still written, #1798)
 * @returns Full CDN URL
 */
export function cdnAnalyticsUrl(
  date: SnapshotDate,
  districtId: string,
  type: CdnAnalyticsType
): string {
  return `${cdnBaseUrl()}/snapshots/${date}/analytics/district_${districtId}_${type}.json`
}

/**
 * Construct a CDN URL for a district snapshot file.
 */
export function cdnSnapshotUrl(date: SnapshotDate, districtId: string): string {
  return `${cdnBaseUrl()}/snapshots/${date}/district_${districtId}.json`
}

/**
 * Construct a CDN URL for the district snapshot index.
 */
export function cdnSnapshotIndexUrl(): string {
  return `${cdnBaseUrl()}/config/district-snapshot-index.json`
}

/**
 * Fetch a JSON file from CDN with typing.
 * Throws on non-OK responses for the caller to handle (e.g. fallback to Express).
 */
export async function fetchFromCdn<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) {
    throw new CdnFetchError(res.status, url)
  }
  recordCdnResponse(res)
  return res.json() as Promise<T>
}

/**
 * Construct a CDN URL for a district's de-identified Daily Reports dataset
 * (epic #1062, Sprint 3 #1065). Persisted SEPARATELY from the base snapshot
 * (no `analytics/` subfolder), so the daily-reports cadence + provenance stay
 * distinct and the read-time overlay (Sprint 4 #1069) never touches the base.
 */
export function cdnDistrictReportsUrl(
  date: SnapshotDate,
  districtId: string
): string {
  return `${cdnBaseUrl()}/snapshots/${date}/district_${districtId}_reports.json`
}

/**
 * The body of an optional CDN file, or null when we don't have it (a 4xx) or
 * it isn't JSON. A failed request (network or 5xx) throws.
 */
async function readOptionalJson(url: string): Promise<unknown> {
  const res = await fetch(url)
  if (res.status >= 500) {
    throw new Error(`CDN fetch failed: ${res.status} for ${url}`)
  }
  if (!res.ok) return null
  recordCdnResponse(res)
  try {
    return await res.json()
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

/** A district's reports dataset for a reader that offers a retry (#3619). */
export async function fetchCdnDistrictReportsOrThrow(
  date: SnapshotDate,
  districtId: string
): Promise<DistrictReportsDataset | null> {
  const body = await readOptionalJson(cdnDistrictReportsUrl(date, districtId))
  const parsed = DistrictReportsDatasetReaderSchema.safeParse(body)
  return parsed.success ? parsed.data : null
}

/**
 * Fetch a district's reports dataset, **tolerantly**. The reports file is
 * additive and may be absent (no scheduled pipeline run yet for this snapshot)
 * or, defensively, malformed — neither must break the analytics read path that
 * joins this overlay. Returns `null` (→ no overlay) on any non-OK response,
 * schema-validation failure, or network error; only a valid dataset resolves.
 */
export async function fetchCdnDistrictReports(
  date: SnapshotDate,
  districtId: string
): Promise<DistrictReportsDataset | null> {
  try {
    return await fetchCdnDistrictReportsOrThrow(date, districtId)
  } catch {
    return null
  }
}

/**
 * A district's education awards per club for a past program year (#3619).
 * `null` means "not available", never zero; a failed request throws.
 */
export async function fetchCdnClubEducation(
  programYear: string,
  districtId: string
): Promise<ClubEducationFile | null> {
  const path = clubEducationObjectPath(programYear, districtId)
  const body = await readOptionalJson(`${cdnBaseUrl()}/${path}`)
  const parsed = ClubEducationFileReaderSchema.safeParse(body)
  return parsed.success ? parsed.data : null
}

/** `snapshots/{date}/suspended-clubs.json` (#1953) — the clubs suspended in
 *  the snapshot's program year, per district. */
export function cdnSuspendedClubsUrl(date: SnapshotDate): string {
  return `${cdnBaseUrl()}/snapshots/${date}/${SUSPENDED_CLUBS_FILE_NAME}`
}

/**
 * Fetch a date's suspended-clubs list (#1953) for the Club Growth funnel's
 * Suspended stage (#1794), **tolerantly**. Only recent dates carry the file;
 * older ones lack it until they are re-derived. So `null` — on a 404, a
 * contract failure or a network error — means "not measured for this date",
 * and the caller must never render it as an empty list (a measured zero).
 */
export async function fetchCdnSuspendedClubs(
  date: SnapshotDate
): Promise<SuspendedClubs | null> {
  try {
    const res = await fetch(cdnSuspendedClubsUrl(date))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = SuspendedClubsReaderSchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** `snapshots/{date}/reinstatable-clubs.json` (#3007) — the suspended and
 *  closed clubs that can still reinstate, per district. */
export function cdnReinstatableClubsUrl(date: SnapshotDate): string {
  return `${cdnBaseUrl()}/snapshots/${date}/${REINSTATABLE_CLUBS_FILE_NAME}`
}

/**
 * Fetch a date's reinstatable-clubs list (#3007) for the Club Growth page's
 * "Can reinstate" section, **tolerantly**. The pipeline started writing the
 * file in 2.94.0, so older dates lack it. `null` (a 404, a contract failure
 * or a network error) means "not measured for this date"; the caller must
 * never render it as an empty list.
 */
export async function fetchCdnReinstatableClubs(
  date: SnapshotDate
): Promise<ReinstatableClubs | null> {
  try {
    const res = await fetch(cdnReinstatableClubsUrl(date))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = ReinstatableClubsReaderSchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * The worldwide program-year series — `v1/global-history.json` (#1499),
 * consumed by the `/history` worldwide scoreboard (#1500).
 *
 * ONE fetch for the whole five-to-ten-year scoreboard: the artifact is
 * pre-assembled by the pipeline, so nothing is re-derived here.
 *
 * Returns `null` — never throws — when the artifact is absent (the pipeline
 * has not run since #1499 merged) or fails its contract. The page renders a
 * fixed-height "not yet published" placeholder for that case, which is a
 * different thing from an empty world.
 */
export async function fetchCdnGlobalHistory(): Promise<GlobalHistory | null> {
  try {
    const res = await fetch(`${cdnBaseUrl()}/${GLOBAL_HISTORY_OBJECT_PATH}`)
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = GlobalHistorySchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * A date's worldwide rollup — `snapshots/{date}/global-totals.json` (#1498).
 *
 * The `/history` scoreboard reads it for clubs-by-country ONLY, and only for
 * the latest snapshot: country enrichment collapses on historical year-ends
 * (45% unknown at 2026-06-30 vs ~2% at 2026-08-30), so a per-year country
 * series would describe our coverage rather than Toastmasters.
 *
 * Absent (a 404) is `null`; an off-contract body is `null` too. Any other
 * failure (server error, network) throws, so a page can say the load failed
 * instead of "not available".
 */
export async function fetchCdnGlobalTotals(
  date: SnapshotDate
): Promise<GlobalTotals | null> {
  const url = `${cdnBaseUrl()}/snapshots/${date}/${GLOBAL_TOTALS_FILE_NAME}`
  const res = await fetch(url)
  if (res.status === 404) return null
  if (!res.ok) throw new CdnFetchError(res.status, url)
  recordCdnResponse(res)
  const parsed = GlobalTotalsSchema.safeParse(await res.json())
  return parsed.success ? parsed.data : null
}

/**
 * A date's worldwide race to Distinguished —
 * `snapshots/{date}/global-club-race.json` (#1556).
 *
 * The ONE request the whole `/clubs` area makes. Absent (a 404: a date
 * before the feature, or a skipped fold) is `null`, and an off-contract body
 * is `null` too, never a half-rendered race. Any other failure (server
 * error, network) throws, so the page says the load failed.
 */
export async function fetchCdnGlobalClubRace(
  date: SnapshotDate
): Promise<GlobalClubRace | null> {
  const url = `${cdnBaseUrl()}/snapshots/${date}/${GLOBAL_CLUB_RACE_FILE_NAME}`
  const res = await fetch(url)
  if (res.status === 404) return null
  if (!res.ok) throw new CdnFetchError(res.status, url)
  recordCdnResponse(res)
  const parsed = GlobalClubRaceReaderSchema.safeParse(await res.json())
  return parsed.success ? parsed.data : null
}

/** `snapshots/{date}/region-rollups.json` (#1799) — region and world
 *  rollups of the district figures. */
export function cdnRegionRollupsUrl(date: SnapshotDate): string {
  return `${cdnBaseUrl()}/snapshots/${date}/${REGION_ROLLUPS_FILE_NAME}`
}

/**
 * A date's region and world rollups (#1815, data from #1799), **tolerantly**.
 * ONE request feeds `/regions/health` and every `/region/:n/health`. A date
 * before the artifact existed, an off-contract body or a network error is
 * `null` — "not published for this date" — never a block of zeros.
 */
export async function fetchCdnRegionRollups(
  date: SnapshotDate
): Promise<RegionRollups | null> {
  try {
    const res = await fetch(cdnRegionRollupsUrl(date))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = RegionRollupsReaderSchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** `snapshots/{date}/meeting-times.json` (#1814) — per-district meeting
 *  counts for the region and world heatmaps. */
export function cdnMeetingTimesUrl(date: SnapshotDate): string {
  return `${cdnBaseUrl()}/snapshots/${date}/${MEETING_TIMES_FILE}`
}

/**
 * A date's meeting-time counts (#1814), **tolerantly**: ONE request feeds
 * `/regions/meetings` and every `/region/:n/meetings`. A date before the
 * artifact existed (404), an off-contract body or a network error is `null`
 * — "not available yet" — never a grid of zeros; one unreadable district is
 * left out and named, not the whole file (#2183).
 */
export async function fetchCdnMeetingTimes(
  date: SnapshotDate
): Promise<MeetingTimesView | null> {
  try {
    const res = await fetch(cdnMeetingTimesUrl(date))
    if (!res.ok) return null
    recordCdnResponse(res)
    return parseMeetingTimes(await res.json())
  } catch {
    return null
  }
}

/** `snapshots/{date}/clubs-by-region/<region>.json` (#1800) — one region's
 *  clubs. The id is encoded: it comes from the URL. */
export function cdnClubsByRegionShardUrl(
  date: SnapshotDate,
  region: string
): string {
  const file = clubsByRegionShardFileName(encodeURIComponent(region))
  return `${cdnBaseUrl()}/snapshots/${date}/${CLUBS_BY_REGION_DIR}/${file}`
}

/**
 * One region's clubs for a date (#1808, data from #1800). A missing shard
 * (4xx: the date predates the artifact, or it is not promoted yet) or an
 * off-contract body is `null`: "not available for this date yet". A server
 * or network failure rejects, so the page can say so and retry instead of
 * claiming the data does not exist.
 */
export async function fetchCdnClubsByRegionShard(
  date: SnapshotDate,
  region: string
): Promise<ClubsByRegionShard | null> {
  const res = await fetch(cdnClubsByRegionShardUrl(date, region))
  if (res.status >= 400 && res.status < 500) return null
  if (!res.ok) throw new Error(`Region clubs: HTTP ${res.status}`)
  recordCdnResponse(res)
  const parsed = ClubsByRegionShardReaderSchema.safeParse(await res.json())
  return parsed.success ? parsed.data : null
}

/** `snapshots/{date}/clubs-by-region/world.json` (#1800) — the world
 *  explorer's first file (#1809): totals, per-region counts and the top-50
 *  seed rows, so the list renders before any shard. */
export function cdnClubsByRegionWorldUrl(date: SnapshotDate): string {
  return `${cdnBaseUrl()}/snapshots/${date}/${CLUBS_BY_REGION_DIR}/${CLUBS_BY_REGION_WORLD_FILE_NAME}`
}

/** The world file for a date (#1809): `null` when missing (4xx) or off
 *  contract ("not available yet"); a server failure rejects, for a retry. */
export async function fetchCdnClubsByRegionWorld(
  date: SnapshotDate
): Promise<ClubsByRegionWorld | null> {
  const res = await fetch(cdnClubsByRegionWorldUrl(date))
  if (res.status >= 400 && res.status < 500) return null
  if (!res.ok) throw new Error(`World clubs: HTTP ${res.status}`)
  recordCdnResponse(res)
  const parsed = ClubsByRegionWorldReaderSchema.safeParse(await res.json())
  return parsed.success ? parsed.data : null
}

/** `time-series/regions/{PY}.json` (#2127) — the region and world
 *  membership series for one program year. */
export function cdnRegionMembershipSeriesUrl(programYear: string): string {
  return `${cdnBaseUrl()}/${regionMembershipSeriesPath(programYear)}`
}

/**
 * A program year's region and world membership series (#2127),
 * **tolerantly**. ONE request feeds every region sparkline on `/regions`
 * (instead of ~94 district series). A year with no file — every year until
 * the pipeline has published it to prod — an off-contract body or a network
 * error is `null`: the page draws no sparkline, never a flat line.
 */
export async function fetchCdnRegionMembershipSeries(
  programYear: string
): Promise<RegionMembershipSeries | null> {
  if (!/^\d{4}-\d{4}$/.test(programYear)) return null
  try {
    const res = await fetch(cdnRegionMembershipSeriesUrl(programYear))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = RegionMembershipSeriesReaderSchema.safeParse(
      await res.json()
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** `derived/education-rollup/<PY>.json` (#1801) — one program year's
 *  education awards per district, region and world. Same path in both
 *  buckets: the build writes staging, promote-reports promotes it to prod
 *  (#1810, #2222). Throws on a string that is not a program year. */
export function cdnEducationRollupUrl(programYear: string): string {
  return `${cdnBaseUrl()}/${educationRollupObjectPath(programYear)}`
}

/** `derived/education-rollup/index.json` — every PY's world totals and the
 *  multi-year trend per district and region. */
export function cdnEducationRollupIndexUrl(): string {
  return `${cdnBaseUrl()}/${EDUCATION_ROLLUP_INDEX_PATH}`
}

/**
 * A program year's education rollup (#1810), **tolerantly**: a 404 (not in
 * this bucket yet, or a PY the rollup omitted), an off-contract body or a
 * network error is `null` — "not available yet" — never a block of zeros.
 */
export async function fetchCdnEducationRollup(
  programYear: string
): Promise<EducationRollupProgramYear | null> {
  try {
    const res = await fetch(cdnEducationRollupUrl(programYear))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = EducationRollupProgramYearReaderSchema.safeParse(
      await res.json()
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The education rollup index (#1810), tolerantly like the per-PY reader. */
export async function fetchCdnEducationRollupIndex(): Promise<EducationRollupIndex | null> {
  try {
    const res = await fetch(cdnEducationRollupIndexUrl())
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = EducationRollupIndexReaderSchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** `derived/education-timeline/<PY>/{world,region-<n>,district-<id>}.json`
 *  (#2592, from #2591) — one entity's cumulative education awards at each
 *  snapshot date of a program year, plus its prior-year ghost. Same path in
 *  both buckets. Throws on a program year or id that is not one. */
export function cdnEducationTimelineUrl(
  programYear: string,
  kind: EducationTimelineEntityKind,
  id: string | null
): string {
  const objectPath = educationTimelineEntityPath(programYear, kind, id)
  return `${cdnBaseUrl()}/${objectPath}`
}

/**
 * One entity's education timeline (#2592), **tolerantly**: the file may be
 * absent even when the rollup index names the program year (a first PY whose
 * set promotion refused, or before the backfill), so a 404, an off-contract
 * body or a network error is `null` -- "not available yet" -- never a zero
 * line and never a thrown error.
 */
export async function fetchCdnEducationTimeline(
  programYear: string,
  kind: EducationTimelineEntityKind,
  id: string | null
): Promise<EducationTimelineEntity | null> {
  try {
    const res = await fetch(cdnEducationTimelineUrl(programYear, kind, id))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = EducationTimelineEntityReaderSchema.safeParse(
      await res.json()
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** `snapshots/{date}/reports-rollups.json` (#2012) — region and world
 *  rollups of the daily-reports figures (prospective, coached, dues, officer
 *  lists, sponsors/mentors). */
export function cdnReportsRollupsUrl(date: SnapshotDate): string {
  return `${cdnBaseUrl()}/snapshots/${date}/${REPORTS_ROLLUPS_FILE_NAME}`
}

/**
 * A date's reports rollups (#1812, #1813), **tolerantly**: one request feeds
 * `/regions/growth` and every `/region/:n/growth`. A date before the artifact
 * existed (it is promoted only once #2117 lands), an off-contract body or a
 * network error is `null` — "not available yet" — never a block of zeros.
 */
export async function fetchCdnReportsRollups(
  date: SnapshotDate
): Promise<ReportsRollups | null> {
  try {
    const res = await fetch(cdnReportsRollupsUrl(date))
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = ReportsRollupsReaderSchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/**
 * Reset the cached manifest (useful for testing or forced refresh).
 */
export function resetCdnManifestCache(): void {
  cachedManifest = null
  manifestPromise = null
}

/**
 * Fetch a district snapshot from CDN.
 * Returns the full snapshot JSON (DistrictStatistics shape).
 */
export async function fetchCdnDistrictSnapshot<T>(
  date: SnapshotDate,
  districtId: string
): Promise<T> {
  return fetchFromCdn<T>(cdnSnapshotUrl(date, districtId))
}

/**
 * Construct a CDN URL for one reconciliation revision of a district snapshot
 * (`snapshots/<monthEnd>/revisions/<asOf>/district_<id>.json`, #2475).
 */
export function cdnRevisionSnapshotUrl(
  date: SnapshotDate,
  asOf: string,
  districtId: string
): string {
  return `${cdnBaseUrl()}/snapshots/${date}/revisions/${asOf}/district_${districtId}.json`
}

/** Fetch one reconciliation revision of a district snapshot (#2475). */
export async function fetchCdnRevisionDistrictSnapshot<T>(
  date: SnapshotDate,
  asOf: string,
  districtId: string
): Promise<T> {
  return fetchFromCdn<T>(cdnRevisionSnapshotUrl(date, asOf, districtId))
}

/**
 * Fetch a month end's revision index (#2475). Resolves `null` when there is
 * none (the common case: most month ends were never reconciled live) or when
 * it does not match the contract, so a bad file reads as "no revisions".
 */
export async function fetchCdnRevisionIndex(
  monthEnd: string
): Promise<ReconciliationRevisionIndex | null> {
  const res = await fetch(
    `${cdnBaseUrl()}/snapshots/${monthEnd}/revisions/index.json`
  )
  if (!res.ok) return null
  recordCdnResponse(res)
  const parsed = ReconciliationRevisionIndexSchema.safeParse(await res.json())
  if (!parsed.success || parsed.data.monthEnd !== monthEnd) return null
  return parsed.data
}

/**
 * The `collectionDate` a snapshot's `metadata.json` records (#2814): the asOf
 * the data under `snapshots/<date>/` was collected on. Resolves `null` when
 * the file or field is missing, so a bad read never throws.
 */
export async function fetchCdnSnapshotCollectionDate(
  date: SnapshotDate
): Promise<string | null> {
  const res = await fetch(`${cdnBaseUrl()}/snapshots/${date}/metadata.json`)
  if (!res.ok) return null
  recordCdnResponse(res)
  const body = (await res.json()) as { collectionDate?: unknown }
  return typeof body.collectionDate === 'string' ? body.collectionDate : null
}

/**
 * Fetch a pre-computed analytics file for a district.
 * @param type - Analytics type: 'analytics' or 'performance-targets'. The
 *   other 8 per-district types are no longer written (#1798).
 */
export async function fetchCdnDistrictAnalytics<T>(
  date: SnapshotDate,
  districtId: string,
  type: CdnAnalyticsType
): Promise<T> {
  return fetchFromCdn<T>(cdnAnalyticsUrl(date, districtId, type))
}

/**
 * CDN snapshot index — maps districtIds to their available snapshot dates.
 */
export interface CdnSnapshotIndex {
  [districtId: string]: string[]
}

/**
 * Fetch the district snapshot index from CDN.
 * Returns a map of districtId → list of available dates.
 * Normalizes both flat ({ "10": [...] }) and nested ({ districts: { "10": [...] } }) formats.
 */
export async function fetchCdnSnapshotIndex(): Promise<CdnSnapshotIndex> {
  const raw = await fetchFromCdn<Record<string, unknown>>(cdnSnapshotIndexUrl())
  // New nested format: { generatedAt, districts: { ... } }
  const districts = raw['districts']
  if (districts && typeof districts === 'object' && !Array.isArray(districts)) {
    return districts as CdnSnapshotIndex
  }
  // Legacy flat format: { "10": [...], "11": [...] }
  return raw as unknown as CdnSnapshotIndex
}

/**
 * CDN rank history — pre-computed per-district rank history.
 * Generated by the data pipeline from all historical snapshot rankings.
 */
export interface CdnRankHistoryData {
  districtId: string
  districtName: string
  history: Array<{
    date: string
    aggregateScore: number
    clubsRank: number
    paymentsRank: number
    distinguishedRank: number
    totalDistricts: number
    overallRank?: number
    clubsTied?: boolean
    paymentsTied?: boolean
    distinguishedTied?: boolean
  }>
}

/**
 * Fetch pre-computed rank history for a district from CDN.
 */
/**
 * Fetch the club-to-district index from CDN (#320).
 */
export async function fetchCdnClubIndex(): Promise<{
  clubs: Record<string, { districtId: string; clubName: string }>
}> {
  const url = `${cdnBaseUrl()}/config/club-index.json`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`CDN club index fetch failed: ${res.status}`)
  recordCdnResponse(res)
  return res.json()
}

/** Shape of config/divisions-areas-index.json (#1134, epic #1101). */
export interface CdnDivisionsAreasIndexData {
  generatedAt: string
  snapshotDate: string
  totalDivisions: number
  totalAreas: number
  /** districtId → divisionId → sorted areaIds in that division. */
  districts: Record<string, Record<string, string[]>>
}

/**
 * Fetch the global divisions/areas index from CDN (#1134 → #1135).
 */
export async function fetchCdnDivisionsAreasIndex(): Promise<CdnDivisionsAreasIndexData> {
  return fetchFromCdn<CdnDivisionsAreasIndexData>(
    `${cdnBaseUrl()}/config/divisions-areas-index.json`
  )
}

export async function fetchCdnRankHistory(
  districtId: string
): Promise<CdnRankHistoryData> {
  const url = `${cdnBaseUrl()}/v1/rank-history/${districtId}.json`
  return fetchFromCdn<CdnRankHistoryData>(url)
}

/**
 * District → region history — `config/district-region-history.json` (#1820).
 *
 * Each program year's own region membership (#1821): region pages filter
 * the selected PY's districts by it, and the district page names the
 * regions a district moved between. Resolves `null` — never throws — when
 * absent or off-contract; callers then fall back to the rankings row's
 * `region`.
 */
export async function fetchCdnDistrictRegionHistory(): Promise<DistrictRegionHistory | null> {
  try {
    const res = await fetch(`${cdnBaseUrl()}/${REGION_ROLLUPS_REGION_SOURCE}`)
    if (!res.ok) return null
    recordCdnResponse(res)
    const parsed = DistrictRegionHistorySchema.safeParse(await res.json())
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
