/**
 * PruneService — Removes non-month-end raw-csv and derived data (#181)
 *
 * Toastmasters data is relevant at month-end boundaries. Daily data
 * between month-ends can be pruned to save storage.
 *
 * IMPORTANT: raw-csv dates ≠ derived data (snapshot) dates.
 * Closing period detection maps raw-csv (collection date, e.g., 2026-02-13)
 * to snapshot date (e.g., 2026-01-31). A raw-csv date is a "month-end keeper"
 * if its derived snapshot date falls on the last day of a month.
 *
 * The prune logic:
 * 1. List all raw-csv/{date}/ directories
 * 2. For each, read metadata.json to detect closing period → snapshot date
 * 3. Keep two snapshots per month (#1280): the month-end (last day) AND the
 *    first published snapshot of the month (earliest snapshotDate in the
 *    month group with a snapshots/ dir, #3484 — a set-level decision, see
 *    applyFirstOfMonthKeep). This replaced the old {penultimate, month-end}
 *    pair (#203).
 * 4. Delete raw-csv/{date}/ for non-keepers
 * 5. Delete snapshots/{snapshot-date}/ for non-keepers
 * 6. Regenerate CDN manifests and indexes after pruning
 *
 * Fail-closed rule (#1131): a date with NO metadata.json can never prove its
 * raw→snapshot mapping, so it is never classified deletable. The closing-date
 * registry (docs/month-end-closing-dates.json) refines the verdict for dates
 * inside a known closing window.
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { Logger } from '@taverns-red/analytics-core'
import {
  ClosingPeriodDetector,
  type ClosingPeriodInfo,
} from '../utils/ClosingPeriodDetector.js'
import type { CacheMetadata } from '../types/collector.js'
import type { ClosingDateEntry } from '../utils/ClosingDateRegistry.js'
import { resolveClosingWindow } from '../utils/closingWindowResolver.js'
import {
  evaluatePruneClosingGuard,
  type PruneClosingGuardVerdict,
} from '../utils/pruneClosingGuard.js'

/**
 * Classification of a raw-csv date for pruning
 */
export interface DateClassification {
  /** The raw-csv collection date */
  rawCsvDate: string
  /** The derived snapshot date (may differ due to closing period) */
  snapshotDate: string
  /** Whether this is a closing period */
  isClosingPeriod: boolean
  /** Whether the snapshot date is the last day of its month */
  isMonthEnd: boolean
  /** Whether this date should be kept */
  keep: boolean
  /** Reason for keep/prune decision */
  reason: string
  /**
   * Whether the raw→snapshot mapping is proven by an authority — a
   * metadata.json or a registry closing window (#1178). A metadata-less
   * date outside any known window reports its raw date as snapshotDate,
   * but that mapping is a guess and must never count as completed-month
   * evidence for the thinning boundary.
   */
  mappingProven: boolean
}

/**
 * Layer scope of a prune run (#1132): which GCS/cache layers the prune may
 * delete from, and which derived layers are retained by design. Reported in
 * every prune result so the retention asymmetry is never a silent gap.
 */
export interface PruneLayerScope {
  pruned: string[]
  retained: string[]
  note: string
}

/**
 * The one layer-scope statement every prune result carries (#1132).
 * Mirrors scripts/lib/pruneGcsDeletions.ts PRUNE_DELETABLE_LAYERS /
 * PRUNE_RETAINED_LAYERS — kept duplicated because scripts/ must not depend
 * on this package's build (Lesson 140); each side pins the values in tests.
 */
export const PRUNE_LAYER_SCOPE: PruneLayerScope = {
  pruned: ['raw-csv', 'snapshots'],
  retained: ['time-series', 'club-trends', 'club-race', 'v1/rank-history'],
  // D5 (#1741): v1/rank-history is not a retained store — it is rebuilt from
  // the surviving snapshots, so only the accumulating stores stay daily.
  note: 'Layers prune never deletes (#1132) — time-series, club-trends and club-race keep full daily resolution; v1/rank-history is rebuilt from the surviving snapshots each run, so it thins to their dates (D5)',
}

/**
 * Result of a prune operation
 */
export interface PruneResult {
  success: boolean
  /**
   * Closing-period guard verdict for the run date (#1133). A destructive
   * run with `allowed: false` is refused before any classification; a
   * dry-run proceeds (read-only) but carries the refused verdict so the
   * operator knows a real run would block.
   */
  closingGuard: PruneClosingGuardVerdict
  /** True when the closing-period guard refused this destructive run (#1133). */
  blocked: boolean
  /** Layer scope of this run — retained derived layers stated explicitly (#1132). */
  layerScope: PruneLayerScope
  totalDates: number
  keptDates: number
  prunedDates: number
  classifications: DateClassification[]
  deletedRawCsv: string[]
  deletedSnapshots: string[]
  errors: string[]
  duration_ms: number
}

const noopLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
}

/**
 * Check if a date string (YYYY-MM-DD) is the last day of its month.
 */
export function isLastDayOfMonth(dateStr: string): boolean {
  const [yearStr, monthStr, dayStr] = dateStr.split('-')
  if (!yearStr || !monthStr || !dayStr) return false

  const year = parseInt(yearStr, 10)
  const month = parseInt(monthStr, 10)
  const day = parseInt(dayStr, 10)

  if (isNaN(year) || isNaN(month) || isNaN(day)) return false

  // Last day of month N = day 0 of month N+1 (UTC)
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day === lastDay
}

/**
 * Check if a date string (YYYY-MM-DD) is the penultimate (second-to-last) day of its month.
 *
 * Examples: Jan 30, Feb 27 (non-leap), Feb 28 (leap), Mar 30, Apr 29
 */
export function isPenultimateDayOfMonth(dateStr: string): boolean {
  const [yearStr, monthStr, dayStr] = dateStr.split('-')
  if (!yearStr || !monthStr || !dayStr) return false

  const year = parseInt(yearStr, 10)
  const month = parseInt(monthStr, 10)
  const day = parseInt(dayStr, 10)

  if (isNaN(year) || isNaN(month) || isNaN(day)) return false

  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  return day === lastDay - 1
}

/**
 * In-progress-month exemption (#1178), applied over a full classification set.
 *
 * Set-level boundary: the most recent PROVEN month-end snapshot in the
 * classifications (metadata-backed or registry-remapped — an unproven
 * metadata-less dir that merely LOOKS month-end-dated must not count, or a
 * crashed scrape on the 30th/31st would un-protect its whole month). Every
 * non-kept date whose snapshot falls AFTER that boundary (or every date,
 * when no proven month-end exists at all) is re-marked keep with an
 * explicit reason — never silently. Dates at or before the boundary keep
 * the per-date rules unchanged.
 *
 * A month-end counts only when it is published (#3486). Since #3480 a closing
 * daily that fails compute leaves raw only, so a proven month-end mapping
 * can exist with no `snapshots/<month-end>/`. When `publishedSnapshotDates`
 * (the staging snapshots/ listing) is given and non-empty, such a month-end
 * is not a boundary, and its month stays protected until it is rebuilt.
 * Without the listing (or with an empty one, which prune() refuses), any
 * proven month-end counts, as before.
 *
 * Mutates and returns the same array (classifyAll's single consumer).
 */
export function applyInProgressMonthExemption(
  classifications: DateClassification[],
  publishedSnapshotDates?: ReadonlySet<string>
): DateClassification[] {
  const published = hasPublishedListing(publishedSnapshotDates)
    ? publishedSnapshotDates
    : undefined
  let latestMonthEnd: string | undefined
  for (const c of classifications) {
    if (
      c.isMonthEnd &&
      c.mappingProven &&
      (!published || published.has(c.snapshotDate)) &&
      (!latestMonthEnd || c.snapshotDate > latestMonthEnd)
    ) {
      latestMonthEnd = c.snapshotDate
    }
  }

  for (const c of classifications) {
    if (c.keep) continue
    if (latestMonthEnd === undefined || c.snapshotDate > latestMonthEnd) {
      const boundary =
        latestMonthEnd === undefined
          ? 'no completed month-end snapshot exists yet'
          : `after the latest completed month-end (${latestMonthEnd})`
      c.keep = true
      c.reason = `In-progress month (${c.snapshotDate.slice(0, 7)}): ${boundary} — thinning deferred until the month closes (#1178)`
    }
  }

  return classifications
}

/**
 * First-of-month keep (#1280), applied over a full classification set.
 *
 * The second per-month retention anchor (replacing the old penultimate, #203):
 * for each calendar month present, keep the EARLIEST available snapshot —
 * the "new cycle started" anchor, a far better change-digest delta partner
 * than the near-redundant day-before-month-end.
 *
 * This is SET-relative, not a per-date predicate: the keeper is whichever
 * date has the minimum `snapshotDate` within its YYYY-MM group, so it falls
 * out naturally even when no calendar "1st" was ever collected. Grouping on
 * `snapshotDate` (post-closing-remap) — never `rawCsvDate` — means a date
 * collected early next month but remapped back to the prior month-end belongs
 * to the prior month's group, not this one (the closing-window invariant).
 *
 * Purely additive: it only ever sets `keep = true`, never false, so it can
 * never move a destructive boundary (Lesson 163) — an already-kept earliest
 * date (in-progress-protected, or a single-snapshot month whose first IS its
 * month-end) keeps its existing reason. Apply AFTER
 * applyInProgressMonthExemption so a live-month daily that is also its month's
 * earliest retains the in-progress reason.
 *
 * A raw date is not always a published date (#3484): since #3480 a daily
 * that fails compute still uploads its raw, so `raw-csv/<date>/` can exist
 * with no `snapshots/<date>/`. When `publishedSnapshotDates` (the staging
 * snapshots/ listing) is given, the month's earliest PUBLISHED date is the
 * first-of-month keeper. An earlier raw-only date is kept as well, never
 * instead of it. Without the listing, only the earliest raw date is kept.
 *
 * Mutates and returns the same array (classifyAll's single consumer).
 */
export function applyFirstOfMonthKeep(
  classifications: DateClassification[],
  publishedSnapshotDates?: ReadonlySet<string>
): DateClassification[] {
  const earliestByMonth = new Map<string, DateClassification>()
  const earliestPublishedByMonth = new Map<string, DateClassification>()
  for (const c of classifications) {
    const month = c.snapshotDate.slice(0, 7)
    const existing = earliestByMonth.get(month)
    if (!existing || c.snapshotDate < existing.snapshotDate) {
      earliestByMonth.set(month, c)
    }
    if (publishedSnapshotDates?.has(c.snapshotDate)) {
      const published = earliestPublishedByMonth.get(month)
      if (!published || c.snapshotDate < published.snapshotDate) {
        earliestPublishedByMonth.set(month, c)
      }
    }
  }

  for (const c of earliestPublishedByMonth.values()) {
    if (c.keep) continue
    c.keep = true
    c.reason = `First-of-month snapshot (${c.snapshotDate}) — first published of ${c.snapshotDate.slice(0, 7)} (#1280, #3484)`
  }

  for (const [month, c] of earliestByMonth) {
    if (c.keep) continue
    c.keep = true
    c.reason = earliestPublishedByMonth.has(month)
      ? `Raw-only first date of ${c.snapshotDate.slice(0, 7)} (${c.snapshotDate}, no published snapshot) — kept alongside the first published date, never instead of it (#3484)`
      : `First-of-month snapshot (${c.snapshotDate}) — first available of ${c.snapshotDate.slice(0, 7)} (#1280)`
  }

  return classifications
}

/**
 * Unpublished month-end keep (#3486), applied over a full classification set.
 *
 * A month is thinned down to its two anchors only when its month-end
 * snapshot (`snapshots/<YYYY-MM-last-day>/`) is published. When it is not —
 * the closing daily failed compute (#3480), or no closing daily was ever
 * collected — two more dates are kept alongside the usual keepers:
 * - the month's LATEST published date, its best remaining published state;
 * - the month's LATEST raw date, its newest data and the source for a
 *   rebuild. That is the closing raw when one was collected (already kept by
 *   the per-date month-end rule), or else a later raw-only daily.
 *
 * Without a non-empty `publishedSnapshotDates` listing nothing is known about
 * publication, so this pass does nothing (prune() refuses an empty listing).
 *
 * Purely additive: it only ever sets `keep = true`. Apply after
 * applyFirstOfMonthKeep so an already-kept date keeps its existing reason.
 *
 * Mutates and returns the same array (classifyAll's single consumer).
 */
export function applyUnpublishedMonthEndKeep(
  classifications: DateClassification[],
  publishedSnapshotDates?: ReadonlySet<string>
): DateClassification[] {
  if (!hasPublishedListing(publishedSnapshotDates)) return classifications

  const latestPublishedByMonth = new Map<string, DateClassification>()
  const latestRawByMonth = new Map<string, DateClassification>()
  for (const c of classifications) {
    const month = c.snapshotDate.slice(0, 7)
    const latestRaw = latestRawByMonth.get(month)
    if (!latestRaw || c.rawCsvDate > latestRaw.rawCsvDate) {
      latestRawByMonth.set(month, c)
    }
    if (!publishedSnapshotDates.has(c.snapshotDate)) continue
    const latest = latestPublishedByMonth.get(month)
    if (!latest || c.snapshotDate > latest.snapshotDate) {
      latestPublishedByMonth.set(month, c)
    }
  }

  for (const [month, c] of latestPublishedByMonth) {
    const monthEnd = lastDayOfMonth(month)
    if (publishedSnapshotDates.has(monthEnd)) continue
    if (c.keep) continue
    c.keep = true
    c.reason = `Latest published snapshot of ${month} (${c.snapshotDate}) — the month-end ${monthEnd} is not published, so the month is not thinned past it (#3486)`
  }

  for (const [month, c] of latestRawByMonth) {
    const monthEnd = lastDayOfMonth(month)
    if (publishedSnapshotDates.has(monthEnd)) continue
    if (c.keep) continue
    c.keep = true
    c.reason = `Latest raw date of ${month} (${c.rawCsvDate}) — the month-end ${monthEnd} is not published, and this raw is the newest source to rebuild it from (#3486)`
  }

  return classifications
}

function hasPublishedListing(
  publishedSnapshotDates?: ReadonlySet<string>
): publishedSnapshotDates is ReadonlySet<string> {
  return publishedSnapshotDates !== undefined && publishedSnapshotDates.size > 0
}

/** The last day (YYYY-MM-DD) of a YYYY-MM month, in UTC. */
function lastDayOfMonth(month: string): string {
  const [yearStr, monthStr] = month.split('-')
  const lastDay = new Date(
    Date.UTC(parseInt(yearStr ?? '', 10), parseInt(monthStr ?? '', 10), 0)
  ).getUTCDate()
  return `${month}-${String(lastDay).padStart(2, '0')}`
}

export class PruneService {
  private readonly cacheDir: string
  private readonly logger: Logger
  private readonly closingPeriodDetector: ClosingPeriodDetector
  private readonly closingDateRegistry: ClosingDateEntry[]
  private readonly today: string

  constructor(options: {
    cacheDir: string
    logger?: Logger
    /** Registry months from docs/month-end-closing-dates.json (#1131) */
    closingDateRegistry?: ClosingDateEntry[]
    /**
     * Run date (YYYY-MM-DD) for the closing-period guard (#1133).
     * Injectable for tests; defaults to the current UTC date.
     */
    today?: string
  }) {
    this.cacheDir = options.cacheDir
    this.logger = options.logger ?? noopLogger
    this.closingPeriodDetector = new ClosingPeriodDetector()
    this.closingDateRegistry = options.closingDateRegistry ?? []
    this.today = options.today ?? new Date().toISOString().slice(0, 10)
  }

  /**
   * Read metadata.json for a raw-csv date.
   */
  private async readMetadata(date: string): Promise<CacheMetadata | null> {
    const metadataPath = path.join(
      this.cacheDir,
      'raw-csv',
      date,
      'metadata.json'
    )
    try {
      const content = await fs.readFile(metadataPath, 'utf-8')
      return JSON.parse(content) as CacheMetadata
    } catch {
      return null
    }
  }

  /**
   * Classify a single raw-csv date for pruning.
   *
   * Per-date keep is month-end only (#1280). The first-of-month second anchor
   * is a set-level decision (applyFirstOfMonthKeep in classifyAll), so a lone
   * mid-month date classified here is NOT a keeper on its own.
   */
  async classifyDate(rawCsvDate: string): Promise<DateClassification> {
    const metadata = await this.readMetadata(rawCsvDate)

    // No metadata.json → the raw→snapshot mapping is unprovable. Deletion is
    // irreversible, so fail closed: never classify deletable (#1131). The
    // registry (the third authority in the #1129 chain) refines the verdict:
    // a date inside a known closing window remaps to its month-end snapshot.
    if (metadata === null) {
      return this.classifyMetadataLessDate(rawCsvDate)
    }

    const closingInfo: ClosingPeriodInfo = this.closingPeriodDetector.detect(
      rawCsvDate,
      metadata
    )

    // Lesson 158: legacy metadata may carry a laundered isClosingPeriod:false
    // (a parser default persisted as a decision). When it contradicts a
    // registry closing window, warn — the keep rules stay unchanged, but the
    // operator should verify the date before trusting a deletion of it.
    if (
      !closingInfo.isClosingPeriod &&
      resolveClosingWindow(rawCsvDate, this.closingDateRegistry).kind ===
        'closing'
    ) {
      this.logger.warn(
        `Metadata for ${rawCsvDate} says non-closing, but the date falls inside a registry closing window — possible laundered default (#1129/#1131); verify before trusting its deletion`
      )
    }

    const snapshotDate = closingInfo.snapshotDate
    const isMonthEnd = isLastDayOfMonth(snapshotDate)
    // Per-date keep is month-end only (#1280). The second per-month anchor —
    // the first available snapshot of the month — is a SET-level decision
    // (applyFirstOfMonthKeep), not a per-date predicate, so it is applied in
    // classifyAll, not here. The old penultimate keeper is retired (#203 → #1280).
    const keep = isMonthEnd

    return {
      rawCsvDate,
      snapshotDate,
      isClosingPeriod: closingInfo.isClosingPeriod,
      isMonthEnd,
      keep,
      mappingProven: true,
      reason: isMonthEnd
        ? `Month-end snapshot (${snapshotDate})`
        : `Non-month-end snapshot (${snapshotDate})`,
    }
  }

  /**
   * Classify a raw-csv date that has no metadata.json (#1131).
   *
   * Always protected (keep = true): without metadata the raw→snapshot
   * mapping cannot be proven, and prune deletes irreversibly. The
   * closing-date registry refines the verdict:
   * - inside a closing window → remap to the data month's month-end
   *   (ClosingPeriodDetector owns the last-day math)
   * - non-closing / unknown → snapshot date stays the raw date
   */
  private classifyMetadataLessDate(rawCsvDate: string): DateClassification {
    const verdict = resolveClosingWindow(rawCsvDate, this.closingDateRegistry)

    if (verdict.kind === 'closing') {
      const closingInfo = this.closingPeriodDetector.detect(rawCsvDate, {
        date: rawCsvDate,
        isClosingPeriod: true,
        dataMonth: verdict.dataMonth,
      })
      return {
        rawCsvDate,
        snapshotDate: closingInfo.snapshotDate,
        isClosingPeriod: true,
        isMonthEnd: isLastDayOfMonth(closingInfo.snapshotDate),
        keep: true,
        mappingProven: true,
        reason: `Protected: no metadata.json; registry closing window for ${verdict.dataMonth} maps to ${closingInfo.snapshotDate} (#1131)`,
      }
    }

    const detail =
      verdict.kind === 'unknown'
        ? `closing status undecidable (${verdict.reason})`
        : 'registry says non-closing, but the mapping is unproven without metadata'

    return {
      rawCsvDate,
      snapshotDate: rawCsvDate,
      isClosingPeriod: false,
      isMonthEnd: isLastDayOfMonth(rawCsvDate),
      keep: true,
      mappingProven: false,
      reason: `Protected: no metadata.json — ${detail}; refusing irreversible delete (#1131)`,
    }
  }

  /**
   * Classify all raw-csv dates for pruning.
   *
   * Applies the in-progress-month exemption (#1178) on top of the per-date
   * rules: anything after the most recent PROVEN completed month-end in the
   * set (or everything, when none exists) is always kept — otherwise a
   * prune run mid-month deletes the live latest snapshot and regresses
   * staging/prod to the previous month-end. Note the boundary is global,
   * not per-month: dates at or before it follow the per-date rules alone.
   */
  async classifyAll(): Promise<DateClassification[]> {
    const rawCsvDir = path.join(this.cacheDir, 'raw-csv')
    let dates: string[]

    try {
      const entries = await fs.readdir(rawCsvDir, { withFileTypes: true })
      dates = entries
        .filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
        .map(e => e.name)
        .sort()
    } catch (error) {
      const err = error as { code?: string }
      if (err.code === 'ENOENT') return []
      throw error
    }

    const classifications: DateClassification[] = []
    for (const date of dates) {
      classifications.push(await this.classifyDate(date))
    }

    // Order matters: in-progress exemption (#1178) first so a live-month
    // daily keeps its in-progress reason; then the first-of-month keep
    // (#1280) adds each completed month's earliest published snapshot as
    // the second anchor alongside its month-end (#3484); then a month whose
    // month-end is not published keeps its latest published date (#3486).
    // All passes are additive-keep only, and all read the same listing.
    const published = await this.listSnapshotDates()
    this.warnUnpublishedMonthEnds(classifications, published)
    return applyUnpublishedMonthEndKeep(
      applyFirstOfMonthKeep(
        applyInProgressMonthExemption(classifications, published),
        published
      ),
      published
    )
  }

  /**
   * One warning per proven month-end with no snapshots/ dir (#3486), so the
   * operator sees which month needs a rebuild. Silent without a listing.
   */
  private warnUnpublishedMonthEnds(
    classifications: DateClassification[],
    published: ReadonlySet<string>
  ): void {
    if (!hasPublishedListing(published)) return
    const missing = new Set(
      classifications
        .filter(
          c => c.isMonthEnd && c.mappingProven && !published.has(c.snapshotDate)
        )
        .map(c => c.snapshotDate)
    )
    for (const monthEnd of [...missing].sort()) {
      this.logger.warn(
        `Prune: month-end ${monthEnd} is not published; its month is kept whole until it is rebuilt (#3486)`
      )
    }
  }

  /**
   * The snapshot dates present in the cache (#3484). In the workflow the
   * skeleton sync materializes one dir per staging snapshots/ date (#1175),
   * so this is the staging published set. A missing snapshots/ dir yields
   * an empty set, which prune() refuses while raw dates exist.
   */
  private async listSnapshotDates(): Promise<Set<string>> {
    try {
      const entries = await fs.readdir(path.join(this.cacheDir, 'snapshots'), {
        withFileTypes: true,
      })
      return new Set(
        entries
          .filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
          .map(e => e.name)
      )
    } catch (error) {
      const err = error as { code?: string }
      if (err.code === 'ENOENT') return new Set()
      throw error
    }
  }

  /**
   * Prune non-month-end data from the local cache.
   *
   * @param dryRun - If true, only classify and report; don't actually delete.
   */
  async prune(dryRun = false): Promise<PruneResult> {
    const startTime = Date.now()

    // Closing-period guard (#1133/#1037): a destructive prune must never
    // run while TI is still reconciling the previous month. Fail closed —
    // 'closing' and 'unknown' both refuse. Dry-run is read-only, so it
    // proceeds, carrying the verdict for the operator.
    const closingGuard = evaluatePruneClosingGuard(
      this.today,
      this.closingDateRegistry
    )
    if (!closingGuard.allowed) {
      if (!dryRun) {
        this.logger.error(closingGuard.reason)
        return {
          success: false,
          closingGuard,
          blocked: true,
          layerScope: PRUNE_LAYER_SCOPE,
          totalDates: 0,
          keptDates: 0,
          prunedDates: 0,
          classifications: [],
          deletedRawCsv: [],
          deletedSnapshots: [],
          errors: [closingGuard.reason],
          duration_ms: Date.now() - startTime,
        }
      }
      this.logger.warn(
        `Dry-run proceeding, but a destructive prune would be refused: ${closingGuard.reason}`
      )
    }

    const classifications = await this.classifyAll()

    // Empty snapshot set guard (#3484): with raw dates but no snapshot dirs,
    // every date looks unpublished and a raw-only failed daily could be kept
    // in place of the published date after it. A failed or empty listing is
    // the likely cause, so refuse before any deletion, dry-run included.
    if (
      classifications.length > 0 &&
      (await this.listSnapshotDates()).size === 0
    ) {
      const reason =
        'Refusing to prune: raw-csv dates exist but the snapshots/ set is empty, so no date can be shown to be published (#3484). Check the snapshots/ listing.'
      this.logger.error(reason)
      return {
        success: false,
        closingGuard,
        blocked: true,
        layerScope: PRUNE_LAYER_SCOPE,
        totalDates: 0,
        keptDates: 0,
        prunedDates: 0,
        classifications: [],
        deletedRawCsv: [],
        deletedSnapshots: [],
        errors: [reason],
        duration_ms: Date.now() - startTime,
      }
    }

    const kept = classifications.filter(c => c.keep)
    const pruned = classifications.filter(c => !c.keep)

    const deletedRawCsv: string[] = []
    const deletedSnapshots: string[] = []
    const errors: string[] = []

    if (!dryRun) {
      for (const c of pruned) {
        // Delete raw-csv/{date}/
        const rawCsvPath = path.join(this.cacheDir, 'raw-csv', c.rawCsvDate)
        try {
          await fs.rm(rawCsvPath, { recursive: true, force: true })
          deletedRawCsv.push(c.rawCsvDate)
          this.logger.info(`Deleted raw-csv/${c.rawCsvDate}`)
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Unknown error'
          errors.push(`raw-csv/${c.rawCsvDate}: ${msg}`)
        }

        // Delete snapshots/{snapshotDate}/ (derived data)
        const snapshotPath = path.join(
          this.cacheDir,
          'snapshots',
          c.snapshotDate
        )
        try {
          await fs.rm(snapshotPath, { recursive: true, force: true })
          deletedSnapshots.push(c.snapshotDate)
          this.logger.info(`Deleted snapshots/${c.snapshotDate}`)
        } catch (e) {
          const msg = e instanceof Error ? e.message : 'Unknown error'
          errors.push(`snapshots/${c.snapshotDate}: ${msg}`)
        }
      }
    }

    return {
      success: errors.length === 0,
      closingGuard,
      blocked: false,
      layerScope: PRUNE_LAYER_SCOPE,
      totalDates: classifications.length,
      keptDates: kept.length,
      prunedDates: pruned.length,
      classifications,
      deletedRawCsv,
      deletedSnapshots,
      errors,
      duration_ms: Date.now() - startTime,
    }
  }
}
