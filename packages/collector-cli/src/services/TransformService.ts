/**
 * TransformService - Transforms raw CSV files into snapshot format.
 *
 * This service reads raw CSV files from the cache directory and transforms
 * them into the snapshot format used by the backend for analytics computation.
 *
 * Requirements:
 * - 2.2: WHEN transforming raw CSVs, THE Collector_CLI SHALL use the same
 *        DataTransformationService logic as the Backend
 * - 2.3: THE Collector_CLI SHALL store snapshots in the same directory structure
 *        as the Backend expects: `CACHE_DIR/snapshots/{date}/`
 * - 2.4: WHEN a snapshot is created, THE Collector_CLI SHALL write district JSON
 *        files, metadata.json, manifest.json, and all-districts-rankings.json
 */

import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { parse } from 'csv-parse/sync'
import { parseClosingPeriodFromCsv } from '../utils/csvFooterParser.js'
import { validateDistrictId } from '../utils/validateDistrictId.js'
import { validateCsvBody } from '../utils/csvBodyGuard.js'
import type { ClosingDateEntry } from '../utils/ClosingDateRegistry.js'
import {
  resolveClosingWindow,
  ClosingPeriodUndecidedError,
} from '../utils/closingWindowResolver.js'
import {
  DataTransformer,
  ANALYTICS_SCHEMA_VERSION,
  countConfirmedDistinguishedClubs,
  CompetitiveAwardsCalculator,
  DistinguishedDistrictCalculator,
  ClubStrengthAwardCalculator,
  LeadershipExcellenceCalculator,
  OfficerAwardsCalculator,
  calculateDistinguishedPercent,
  calculateCategoryRanking,
  calculateAggregateRankings,
  getProgramYearStartDate,
  parseCharterDateFromStatusField,
  parseSuspendDateFromStatusField,
  type Logger,
  type RawCSVData,
} from '@taverns-red/analytics-core'
import {
  RANKING_VERSION,
  SCHEMA_VERSION,
  validatePerDistrictData,
  validateAllDistrictsRankings,
  validateSnapshotMetadata,
  validateSnapshotManifest,
  validateSnapshotPointer,
  normalizeClubId,
  SuspendedClubsSchema,
  SUSPENDED_CLUBS_FILE_NAME,
  SUSPENDED_CLUBS_FORMAT,
  type SuspendedClub,
  type SuspendedClubs,
  type PerDistrictData,
  type AllDistrictsRankingsData,
  type DistrictRanking,
  type SnapshotMetadataFile,
  type SnapshotManifest,
  type DistrictManifestEntry,
  type SnapshotPointer,
} from '@taverns-red/shared-contracts'
import type {
  AllDistrictsCSVRecord,
  CacheMetadata,
} from '../types/collector.js'
import {
  ClosingPeriodDetector,
  type ClosingPeriodInfo,
} from '../utils/ClosingPeriodDetector.js'
import {
  calculateProgramYear,
  getPriorProgramYear,
} from '../utils/CachePaths.js'
import { parseDistrictIdsFromSummaryCsv } from '../utils/programYearResolver.js'
import { canonicalDistrictKey } from '../utils/districtSetForDate.js'
import {
  DATE_LEVEL_ERROR_ID,
  dateLevelRefusal,
  missingDistricts,
} from '../utils/dateLevelCoverage.js'
import { DistrictAwardsHistoryStore } from './DistrictAwardsHistoryStore.js'

/**
 * Internal structure for ranking metrics extraction
 */
interface RankingMetrics {
  districtId: string
  districtName: string
  region: string
  clubGrowthPercent: number
  paymentGrowthPercent: number
  distinguishedPercent: number
  paidClubs: number
  paidClubBase: number
  totalPayments: number
  paymentBase: number
  distinguishedClubs: number
  activeClubs: number
  selectDistinguished: number
  presidentsDistinguished: number
  // Smedley Distinguished tier (#329)
  smedleyDistinguished: number
  // District Recognition Program prerequisites (#329). Tri-state since
  // #1116 item 5: undefined = column absent from that year's export
  // (pre-2025-26 carries only DSP + Training) — unknowable, not an N.
  dspSubmitted: boolean | undefined
  trainingMet: boolean | undefined
  marketAnalysisSubmitted: boolean | undefined
  communicationPlanSubmitted: boolean | undefined
  regionAdvisorVisitMet: boolean | undefined
  // Clubs with 20+ paid members for President's 20-Plus Award (#330).
  // undefined = unknown: no usable club-performance.csv (#1671, #2037).
  clubsWith20PlusMembers: number | undefined
  // Paid clubs chartered in the current program year (#336) — used to compute
  // the District Club Retention Award on base-club survival alone.
  // undefined = unknown: no usable district-performance.csv (#2037).
  newCharteredClubs: number | undefined
  // Clubs suspended in the current program year (#1497) — the Susp branch of
  // the same `Charter Date/Suspend Date` column, for the worldwide rollup.
  // undefined = unknown: no district-performance.csv for the district, or
  // no Susp value anywhere in the date's source (#1757). Never a 0.
  suspendedClubs: number | undefined
  // Payment breakdown (#327)
  newPayments: number
  aprilPayments: number
  octoberPayments: number
  latePayments: number
  charterPayments: number
}

/**
 * Configuration for TransformService
 */
export interface TransformServiceConfig {
  /** Base cache directory */
  cacheDir: string
  /** Optional logger for diagnostic output */
  logger?: Logger
  /**
   * Closing-date registry months (docs/month-end-closing-dates.json) used as
   * the third authority in the closing-period chain: metadata.json → CSV
   * "As of" footer → registry (#1129). When provided, a date none of the
   * three can decide FAILS CLOSED (ClosingPeriodUndecidedError) instead of
   * publishing under the raw date. Every production entry point (cli
   * transform, scrape --transform, RebuildService) MUST inject this;
   * omitting it preserves legacy fail-open behavior for test fixtures only.
   *
   * This "production sites MUST inject" rule is no longer comment-only: it is
   * structurally enforced by `transformServiceRegistryGuard` + its guard test
   * (#1160), which fails CI if any production `new TransformService(...)` site
   * omits `closingDateRegistry`.
   */
  closingDateRegistry?: ClosingDateEntry[]
}

/**
 * Options for transform operation
 */
export interface TransformOperationOptions {
  /** Target date in YYYY-MM-DD format */
  date: string
  /** Specific districts to transform (if not provided, transforms all available) */
  districts?: string[]
  /** Force re-transform even if snapshots exist */
  force?: boolean
  /** Enable verbose logging */
  verbose?: boolean
}

/**
 * Result of transforming a single district
 */
export interface DistrictTransformResult {
  districtId: string
  success: boolean
  snapshotPath?: string
  error?: string
  skipped?: boolean
  /**
   * The district's club report is a gap in the source (#1671): skipped, no
   * snapshot written, `error` names why. The date-level roster counts it as
   * a recorded failure (#2035).
   */
  gap?: boolean
}

/**
 * Result of the transform operation
 */
export interface TransformOperationResult {
  success: boolean
  date: string
  districtsProcessed: string[]
  districtsSucceeded: string[]
  districtsFailed: string[]
  districtsSkipped: string[]
  snapshotLocations: string[]
  errors: Array<{
    districtId: string
    error: string
    timestamp: string
  }>
  duration_ms: number
}

/**
 * Default no-op logger
 */
const noopLogger: Logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
}

/**
 * TransformService transforms raw CSV files into snapshot format.
 *
 * The service reads CSV files from the raw-csv cache directory structure:
 *   CACHE_DIR/raw-csv/{date}/district-{id}/club-performance.csv
 *   CACHE_DIR/raw-csv/{date}/district-{id}/division-performance.csv
 *   CACHE_DIR/raw-csv/{date}/district-{id}/district-performance.csv
 *
 * And writes snapshots to:
 *   CACHE_DIR/snapshots/{date}/district_{id}.json
 *   CACHE_DIR/snapshots/{date}/metadata.json
 *   CACHE_DIR/snapshots/{date}/manifest.json
 */
export class TransformService {
  private readonly cacheDir: string
  private readonly logger: Logger
  private readonly dataTransformer: DataTransformer
  private readonly closingDateRegistry: ClosingDateEntry[] | undefined

  constructor(config: TransformServiceConfig) {
    this.cacheDir = config.cacheDir
    this.logger = config.logger ?? noopLogger
    this.dataTransformer = new DataTransformer({ logger: this.logger })
    this.closingDateRegistry = config.closingDateRegistry
  }

  /**
   * Get the raw CSV directory path for a date
   */
  private getRawCsvDir(date: string): string {
    return path.join(this.cacheDir, 'raw-csv', date)
  }

  /**
   * Get the snapshot directory path for a date
   */
  private getSnapshotDir(date: string): string {
    return path.join(this.cacheDir, 'snapshots', date)
  }

  /**
   * Get the district snapshot file path
   */
  private getDistrictSnapshotPath(date: string, districtId: string): string {
    validateDistrictId(districtId)
    return path.join(this.getSnapshotDir(date), `district_${districtId}.json`)
  }

  /**
   * Read cache metadata for a given date.
   *
   * Reads from CACHE_DIR/raw-csv/{date}/metadata.json and extracts
   * isClosingPeriod and dataMonth fields.
   *
   * @param date - The date in YYYY-MM-DD format
   * @returns CacheMetadata if file exists and is valid, null otherwise
   *
   * Requirements: 1.1, 1.2, 1.3, 1.4
   */
  async readCacheMetadata(date: string): Promise<CacheMetadata | null> {
    const metadataPath = path.join(this.getRawCsvDir(date), 'metadata.json')

    let metadataFromFile: CacheMetadata | null = null

    try {
      const content = await fs.readFile(metadataPath, 'utf-8')
      const parsed: unknown = JSON.parse(content)

      // Validate the parsed object has the expected structure
      if (typeof parsed !== 'object' || parsed === null) {
        this.logger.warn('Cache metadata is not a valid object', {
          date,
          path: metadataPath,
        })
        // Fall through to CSV footer parsing
      } else {
        const metadata = parsed as Record<string, unknown>
        metadataFromFile = {
          date: typeof metadata['date'] === 'string' ? metadata['date'] : date,
          isClosingPeriod:
            typeof metadata['isClosingPeriod'] === 'boolean'
              ? metadata['isClosingPeriod']
              : undefined,
          dataMonth:
            typeof metadata['dataMonth'] === 'string'
              ? metadata['dataMonth']
              : undefined,
        }

        // If isClosingPeriod is true, trust it (confirmed closing period)
        // If false, always verify via CSV footer — the daily scrape may
        // have written false incorrectly (#309)
        if (metadataFromFile.isClosingPeriod === true) {
          return metadataFromFile
        }
      }
    } catch (error) {
      const err = error as { code?: string }

      if (err.code !== 'ENOENT') {
        this.logger.warn('Failed to read cache metadata', {
          date,
          path: metadataPath,
          error: error instanceof Error ? error.message : 'Unknown error',
        })
      }
      // Fall through to CSV footer parsing
    }

    // Fallback: parse closing period from all-districts.csv footer (#292)
    return this.deriveMetadataFromCsv(date, metadataFromFile)
  }

  /**
   * Derive cache metadata by parsing the all-districts.csv footer.
   * Used when metadata.json is missing or has undefined isClosingPeriod.
   * Writes the derived metadata back to disk for future runs.
   *
   * When the footer cannot decide (no footer line, unreadable CSV), the
   * decision falls to the closing-date registry (#1129); see
   * resolveWithoutFooter for the fail-closed semantics.
   */
  private async deriveMetadataFromCsv(
    date: string,
    existing: CacheMetadata | null
  ): Promise<CacheMetadata | null> {
    const csvPath = path.join(this.getRawCsvDir(date), 'all-districts.csv')

    try {
      const csvContent = await fs.readFile(csvPath, 'utf-8')
      const parsed = parseClosingPeriodFromCsv(csvContent, date)

      if (parsed.footerFound) {
        return this.finalizeDerivedMetadata(date, existing, {
          isClosingPeriod: parsed.isClosingPeriod,
          dataMonth: parsed.dataMonth,
          source: 'csv-footer',
        })
      }
    } catch {
      // CSV unreadable — fall through to the registry
    }

    return this.resolveWithoutFooter(date, existing)
  }

  /**
   * Build the derived metadata, log the decision, and persist it back to
   * raw-csv/{date}/metadata.json with its provenance.
   */
  private async finalizeDerivedMetadata(
    date: string,
    existing: CacheMetadata | null,
    decision: {
      isClosingPeriod: boolean
      dataMonth: string | undefined
      source: 'csv-footer' | 'closing-date-registry'
    }
  ): Promise<CacheMetadata> {
    const metadata: CacheMetadata = {
      date: existing?.date ?? date,
      isClosingPeriod: decision.isClosingPeriod,
      dataMonth: decision.dataMonth,
    }

    this.logger.info(`Derived closing period from ${decision.source}`, {
      date,
      isClosingPeriod: decision.isClosingPeriod,
      dataMonth: decision.dataMonth,
    })

    await this.writeBackDerivedMetadata(date, metadata, decision.source)
    return metadata
  }

  /**
   * Decide closing-period status when neither metadata.json nor the CSV
   * footer could (#1129).
   *
   * - An explicit scraper-written isClosingPeriod:false is trusted (there is
   *   no footer to verify it against, per the #309 verification rule).
   * - With a registry configured, the date's closing-window membership
   *   decides; a date the registry cannot cover FAILS CLOSED
   *   (ClosingPeriodUndecidedError) — never published under its raw date.
   * - Without a registry (test fixtures only — production entry points must
   *   inject one), the pre-#1129 fail-open default is preserved.
   */
  private async resolveWithoutFooter(
    date: string,
    existing: CacheMetadata | null
  ): Promise<CacheMetadata | null> {
    const nonClosing: CacheMetadata = {
      date: existing?.date ?? date,
      isClosingPeriod: false,
      dataMonth: undefined,
    }

    // Explicit scraper-written false is trusted — but pre-#1129 scrapers
    // wrote a laundered false for footer-less days, so warn when the
    // registry says the date sits inside a closing window (operator should
    // verify that raw-csv dir; see #1129 review).
    if (existing?.isClosingPeriod === false) {
      if (this.closingDateRegistry !== undefined) {
        const check = resolveClosingWindow(date, this.closingDateRegistry)
        if (check.kind === 'closing') {
          this.logger.warn(
            'Explicit isClosingPeriod:false contradicts a registry closing ' +
              'window — trusting the metadata, but this may be a pre-#1129 ' +
              'laundered false; verify the raw-csv dir',
            { date, registryDataMonth: check.dataMonth }
          )
        }
      }
      return nonClosing
    }

    // No registry = legacy fail-open mode (test fixtures only).
    if (this.closingDateRegistry === undefined) {
      return nonClosing
    }

    const verdict = resolveClosingWindow(date, this.closingDateRegistry)

    if (verdict.kind === 'closing') {
      return this.finalizeDerivedMetadata(date, existing, {
        isClosingPeriod: true,
        dataMonth: verdict.dataMonth,
        source: 'closing-date-registry',
      })
    }

    if (verdict.kind === 'non-closing') {
      this.logger.info('Closing-date registry confirms non-closing date', {
        date,
      })
      return nonClosing
    }

    throw new ClosingPeriodUndecidedError(date, verdict.reason)
  }

  /**
   * Write derived metadata back to raw-csv/{date}/metadata.json for future
   * runs, recording which authority decided it.
   */
  private async writeBackDerivedMetadata(
    date: string,
    metadata: CacheMetadata,
    source: 'csv-footer' | 'closing-date-registry'
  ): Promise<void> {
    try {
      const metadataPath = path.join(this.getRawCsvDir(date), 'metadata.json')
      const existingContent = await fs
        .readFile(metadataPath, 'utf-8')
        .then(c => JSON.parse(c) as Record<string, unknown>)
        .catch(() => ({}))
      const updated = {
        ...existingContent,
        date: metadata.date,
        isClosingPeriod: metadata.isClosingPeriod,
        ...(metadata.dataMonth ? { dataMonth: metadata.dataMonth } : {}),
        closingPeriodSource: source,
      }
      await fs.writeFile(metadataPath, JSON.stringify(updated, null, 2))
    } catch {
      // Non-fatal: metadata write failure doesn't block transform
    }
  }

  /**
   * Determine the snapshot date based on closing period detection.
   *
   * Uses ClosingPeriodDetector to detect if the data represents a closing period
   * and returns the appropriate snapshot date (last day of data month for closing
   * periods, or the requested date for non-closing periods).
   *
   * @param requestedDate - The date that was requested for scraping (YYYY-MM-DD)
   * @param metadata - Cache metadata containing isClosingPeriod and dataMonth fields
   * @returns ClosingPeriodInfo with appropriate snapshot date
   *
   * Requirements:
   * - 2.1: WHEN `isClosingPeriod` is true THEN calculate the last day of the data month
   * - 2.2: WHEN `isClosingPeriod` is true THEN write snapshot to lastDayOfDataMonth
   * - 2.3: WHEN data month is December and collection date is January THEN snapshot dated December 31 of prior year
   * - 2.4: WHEN `isClosingPeriod` is false or undefined THEN use requested date as snapshot date
   */
  determineSnapshotDate(
    requestedDate: string,
    metadata: CacheMetadata | null
  ): ClosingPeriodInfo {
    const detector = new ClosingPeriodDetector()
    return detector.detect(requestedDate, metadata)
  }

  /**
   * Check if an existing snapshot should be updated with new data.
   *
   * Reads the existing snapshot metadata and compares collection dates
   * to determine if the new data should overwrite the existing snapshot.
   *
   * @param snapshotDate - The snapshot date (YYYY-MM-DD format)
   * @param newCollectionDate - The collection date of the new data (YYYY-MM-DD format)
   * @returns true if the snapshot should be updated, false otherwise
   *
   * Requirements:
   * - 4.1: WHEN a closing period snapshot already exists THEN read the existing snapshot's collection date
   * - 4.2: WHEN the new data has a strictly newer collection date THEN overwrite the existing snapshot
   * - 4.3: WHEN the new data has an equal or older collection date THEN skip the update and log a message
   * - 4.4: WHEN the existing snapshot has no collection date metadata THEN allow the update
   */
  async shouldUpdateSnapshot(
    snapshotDate: string,
    newCollectionDate: string
  ): Promise<boolean> {
    const metadataPath = path.join(
      this.getSnapshotDir(snapshotDate),
      'metadata.json'
    )

    try {
      const content = await fs.readFile(metadataPath, 'utf-8')
      const parsed: unknown = JSON.parse(content)

      // Validate the parsed object has the expected structure
      if (typeof parsed !== 'object' || parsed === null) {
        this.logger.warn(
          'Existing snapshot metadata is not a valid object, allowing update',
          {
            snapshotDate,
            path: metadataPath,
          }
        )
        return true
      }

      const metadata = parsed as Record<string, unknown>

      // Requirement 4.4: If existing snapshot has no collectionDate, allow update
      // Fall back to dataAsOfDate if collectionDate is not present
      const existingCollectionDate =
        typeof metadata['collectionDate'] === 'string'
          ? metadata['collectionDate']
          : typeof metadata['dataAsOfDate'] === 'string'
            ? metadata['dataAsOfDate']
            : null

      if (existingCollectionDate === null) {
        this.logger.info(
          'Existing snapshot has no collection date metadata, allowing update',
          {
            snapshotDate,
            newCollectionDate,
          }
        )
        return true
      }

      // Compare dates
      const existingDate = new Date(existingCollectionDate)
      const newDate = new Date(newCollectionDate)

      // Requirement 4.2: New data is strictly newer - allow update
      if (newDate > existingDate) {
        this.logger.info('New data is newer, allowing snapshot update', {
          snapshotDate,
          existingCollectionDate,
          newCollectionDate,
        })
        return true
      }

      // Requirement 4.3: New data is equal or older - skip update and log
      this.logger.info(
        'Skipping snapshot update: existing data is newer or equal',
        {
          snapshotDate,
          existingCollectionDate,
          newCollectionDate,
          reason:
            newDate.getTime() === existingDate.getTime()
              ? 'equal_dates'
              : 'existing_is_newer',
        }
      )
      return false
    } catch (error) {
      const err = error as { code?: string }

      // File not found means no existing snapshot - allow update
      if (err.code === 'ENOENT') {
        this.logger.debug('No existing snapshot found, allowing update', {
          snapshotDate,
          newCollectionDate,
        })
        return true
      }

      // For other errors (parse errors, etc.), log warning and allow update
      this.logger.warn(
        'Error reading existing snapshot metadata, allowing update',
        {
          snapshotDate,
          path: metadataPath,
          error: error instanceof Error ? error.message : 'Unknown error',
        }
      )
      return true
    }
  }

  /**
   * The collectionDate of an existing CLOSING snapshot at `snapshotDate`, or
   * null when there is no snapshot, it is not closing-period data, or its
   * metadata is unreadable (#1608).
   */
  private async readClosingCollectionDate(
    snapshotDate: string
  ): Promise<string | null> {
    const metadataPath = path.join(
      this.getSnapshotDir(snapshotDate),
      'metadata.json'
    )
    try {
      const parsed: unknown = JSON.parse(
        await fs.readFile(metadataPath, 'utf-8')
      )
      if (typeof parsed !== 'object' || parsed === null) return null
      const metadata = parsed as Record<string, unknown>
      if (metadata['isClosingPeriodData'] !== true) return null
      return typeof metadata['collectionDate'] === 'string'
        ? metadata['collectionDate']
        : snapshotDate
    } catch {
      return null
    }
  }

  /**
   * Parse CSV content into 2D array format expected by DataTransformer
   */
  private parseCSVToArray(csvContent: string): string[][] {
    try {
      const records = parse(csvContent, {
        skip_empty_lines: false,
        trim: true,
        relax_column_count: true,
        relax_quotes: true,
      }) as string[][]
      return records
    } catch (error) {
      this.logger.error('Failed to parse CSV content', error)
      throw new Error(
        `CSV parsing failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        { cause: error }
      )
    }
  }

  /**
   * Parse CSV content into records with headers
   */
  private parseCSVToRecords(csvContent: string): AllDistrictsCSVRecord[] {
    try {
      const records = parse(csvContent, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        relax_column_count: true,
        relax_quotes: true,
      }) as AllDistrictsCSVRecord[]

      // Filter out footer rows containing "Month of" (metadata lines from dashboard)
      const filteredRecords = records.filter(record => {
        const hasMonthOf = Object.values(record).some(
          value => typeof value === 'string' && value.includes('Month of')
        )
        return !hasMonthOf
      })

      return filteredRecords
    } catch (error) {
      this.logger.error('Failed to parse CSV to records', error)
      throw new Error(
        `CSV parsing failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
        { cause: error }
      )
    }
  }

  /**
   * Read all-districts CSV file for a date
   */
  private async readAllDistrictsCSV(
    date: string
  ): Promise<AllDistrictsCSVRecord[] | null> {
    const csvPath = path.join(this.getRawCsvDir(date), 'all-districts.csv')

    const content = await this.readCSVFile(csvPath)
    if (!content) {
      this.logger.debug('All-districts CSV not found', { date, csvPath })
      return null
    }

    return this.parseCSVToRecords(content)
  }

  /**
   * Extract ranking metrics from all-districts CSV records
   *
   * Filters out invalid district IDs (empty, date patterns, invalid characters)
   * before extracting metrics. This matches the backend's DistrictIdValidator behavior.
   */
  private extractRankingMetrics(
    records: AllDistrictsCSVRecord[]
  ): RankingMetrics[] {
    const metrics: RankingMetrics[] = []
    const rejected: Array<{ districtId: string; reason: string }> = []

    for (const record of records) {
      try {
        const districtId = record.DISTRICT

        // Validate district ID using same rules as backend
        if (!this.isValidDistrictId(districtId)) {
          const reason = this.getDistrictIdRejectionReason(districtId)
          rejected.push({ districtId: districtId || '(empty)', reason })
          this.logger.debug('Rejected invalid district ID', {
            districtId: districtId || '(empty)',
            reason,
          })
          continue
        }

        const metric: RankingMetrics = {
          districtId,
          districtName: record.DISTRICT,
          region: record.REGION || 'Unknown',
          clubGrowthPercent: this.parsePercentage(record['% Club Growth']),
          paymentGrowthPercent: this.parsePercentage(
            record['% Payment Growth']
          ),
          distinguishedPercent: calculateDistinguishedPercent(
            this.parseNumber(record['Total Distinguished Clubs']),
            this.parseNumber(record['Paid Club Base'])
          ),
          paidClubs: this.parseNumber(record['Paid Clubs']),
          paidClubBase: this.parseNumber(record['Paid Club Base']),
          totalPayments: this.parseNumber(record['Total YTD Payments']),
          paymentBase: this.parseNumber(record['Payment Base']),
          distinguishedClubs: this.parseNumber(
            record['Total Distinguished Clubs']
          ),
          activeClubs: this.parseNumber(record['Active Clubs']),
          selectDistinguished: this.parseNumber(
            record['Select Distinguished Clubs']
          ),
          presidentsDistinguished: this.parseNumber(
            record['Presidents Distinguished Clubs']
          ),
          // Smedley Distinguished tier (#329)
          smedleyDistinguished: this.parseNumber(
            record['Smedley Distinguished Clubs']
          ),
          // District Recognition Program prerequisites (#329)
          dspSubmitted: this.parseYesNo(record['DSP']),
          trainingMet: this.parseYesNo(record['Training']),
          marketAnalysisSubmitted: this.parseYesNo(record['Market Analysis']),
          communicationPlanSubmitted: this.parseYesNo(
            record['Communication Plan']
          ),
          regionAdvisorVisitMet: this.parseYesNo(
            record['Region Advisor Visit']
          ),
          // Unknown until measured from a usable per-district
          // club-performance.csv (#330); a #1671 gap leaves it unknown, never
          // 0 (#2037)
          clubsWith20PlusMembers: undefined,
          // Unknown until measured from a usable per-district
          // district-performance.csv (#336, #2037)
          newCharteredClubs: undefined,
          // Unknown until measured from per-district district-performance.csv
          // (#1497); stays unknown without one (#1757)
          suspendedClubs: undefined,
          // Payment breakdown (#327)
          newPayments: this.parseNumber(record['New Payments']),
          aprilPayments: this.parseNumber(record['April Payments']),
          octoberPayments: this.parseNumber(record['October Payments']),
          latePayments: this.parseNumber(record['Late Payments']),
          charterPayments: this.parseNumber(record['Charter Payments']),
        }

        metrics.push(metric)
      } catch (error) {
        this.logger.warn('Failed to extract metrics for record', {
          district: record.DISTRICT,
          error: error instanceof Error ? error.message : 'Unknown error',
        })
      }
    }

    // Log summary if any records were rejected
    if (rejected.length > 0) {
      // Summarize rejection reasons
      const reasonCounts: Record<string, number> = {}
      for (const r of rejected) {
        reasonCounts[r.reason] = (reasonCounts[r.reason] || 0) + 1
      }

      this.logger.info('District ID validation summary', {
        totalRecords: records.length,
        validRecords: metrics.length,
        rejectedRecords: rejected.length,
        rejectionReasons: reasonCounts,
      })
    }

    return metrics
  }

  /**
   * Validate district ID format
   *
   * Validation Rules (ported from backend DistrictIdValidator):
   * 1. Not empty, null, or whitespace-only
   * 2. Does not match date pattern (e.g., "As of MM/DD/YYYY")
   * 3. Contains only alphanumeric characters
   */
  private isValidDistrictId(districtId: string | undefined): boolean {
    // Rule 1: Check for empty or null
    if (!districtId || districtId.trim() === '') {
      return false
    }

    // Rule 2: Check for date pattern (from CSV footers)
    // Pattern matches "As of MM/DD/YYYY" or "As of M/D/YYYY" (case-insensitive)
    const datePattern = /^As of \d{1,2}\/\d{1,2}\/\d{4}$/i
    if (datePattern.test(districtId)) {
      return false
    }

    // Rule 3: Check for valid characters - alphanumeric only
    const validPattern = /^[A-Za-z0-9]+$/
    if (!validPattern.test(districtId)) {
      return false
    }

    return true
  }

  /**
   * Get rejection reason for invalid district ID (for logging)
   */
  private getDistrictIdRejectionReason(districtId: string | undefined): string {
    if (!districtId || districtId.trim() === '') {
      return 'District ID is empty or whitespace-only'
    }

    const datePattern = /^As of \d{1,2}\/\d{1,2}\/\d{4}$/i
    if (datePattern.test(districtId)) {
      return 'District ID matches date pattern (e.g., "As of MM/DD/YYYY")'
    }

    const validPattern = /^[A-Za-z0-9]+$/
    if (!validPattern.test(districtId)) {
      return 'District ID contains invalid characters (only alphanumeric allowed)'
    }

    return 'Unknown validation error'
  }

  /**
   * Parse percentage string to number
   */
  private parsePercentage(value: string | undefined): number {
    if (!value) return 0

    // Remove % sign and parse as float
    const cleaned = value.replace('%', '').trim()
    const parsed = parseFloat(cleaned)
    return isNaN(parsed) ? 0 : parsed
  }

  /**
   * Parse number from string (handles commas)
   */
  private parseNumber(value: string | undefined): number {
    if (!value) return 0

    // Remove commas and parse as integer
    const cleaned = value.replace(/,/g, '').trim()
    const parsed = parseInt(cleaned, 10)
    return isNaN(parsed) ? 0 : parsed
  }

  /**
   * Parse Y/N string into boolean (#329)
   *
   * Used for District Recognition Program prerequisite columns:
   * DSP, Training, Market Analysis, Communication Plan, Region Advisor Visit.
   *
   * Defaults to false when the column is missing (legacy CSVs) or contains
   * any value other than "Y" (case-insensitive).
   */
  private parseYesNo(value: string | undefined): boolean | undefined {
    // Absent column → undefined (unknowable; pre-2025-26 exports lack the
    // Market Analysis / Communication Plan / Region Advisor columns —
    // #1116 item 5). Present-but-empty → false (an explicit non-Y).
    if (value === undefined) return undefined
    if (!value) return false
    return value.trim().toUpperCase() === 'Y'
  }

  /**
   * Calculate all-districts rankings using Borda count algorithm
   *
   * Requirements:
   * - 2.4: Write all-districts-rankings.json to snapshot directory
   *
   * @param date - The raw-csv (collection) date to read CSVs from
   * @param logicalDate - The snapshot date the data describes; scopes the
   *   program-year window for charter/suspension counts (#1622)
   */
  private async calculateAllDistrictsRankings(
    date: string,
    logicalDate: string = date
  ): Promise<{
    rankings: AllDistrictsRankingsData
    // The per-club rows behind each `suspendedClubs` (#1953); null = unknown.
    suspendedClubs: SuspendedClubs | null
  } | null> {
    this.logger.info('Calculating all-districts rankings', { date })

    // Read all-districts CSV
    const records = await this.readAllDistrictsCSV(date)
    if (!records || records.length === 0) {
      this.logger.warn('No all-districts CSV data found', { date })
      return null
    }

    // Extract ranking metrics
    const metrics = this.extractRankingMetrics(records)
    if (metrics.length === 0) {
      this.logger.warn('No valid district metrics extracted', { date })
      return null
    }

    // Aggregate per-district club data from per-district CSVs:
    // - clubsWith20PlusMembers (#330) — from club-performance.csv
    // - newCharteredClubs (#336) — from district-performance.csv (status column)
    // - suspendedClubs (#1497) — the Susp branch of that same status column
    // - confirmed Distinguished count (#304) — only when all districts report 0
    const allZeroDistinguished = metrics.every(m => m.distinguishedClubs === 0)
    // PY window from the snapshot's LOGICAL date, not the raw collection
    // date: a June close collected 07-25 is written to {year}-06-30 and
    // belongs to the closing PY (#1622).
    const programYearStart = getProgramYearStartDate(logicalDate)
    // ...and it ENDS June 30 of that PY (inclusive). A June close is
    // collected in July, so its raw already carries next-PY rows
    // (`Charter 07/01/19`, `Susp 07/01/26`) that must not count here (#1675).
    // PY end rather than the logical date: newCharteredClubs is subtracted
    // from paidClubs read from the same raw, so an in-PY charter dated after
    // a mid-year month-end must still be counted; mid-PY values are unchanged.
    const programYearEnd = programYearStart
      ? new Date(Date.UTC(programYearStart.getUTCFullYear() + 1, 5, 30))
      : null
    const inProgramYear = (d: Date | null): boolean =>
      !!d &&
      !!programYearStart &&
      !!programYearEnd &&
      d >= programYearStart &&
      d <= programYearEnd
    // Clubs, across every district of the date, whose status column carries
    // a parseable Susp date at all (#1757, the #1514 presence rule).
    let clubsWithSuspensionDate = 0
    // The clubs behind each district's suspendedClubs (#1953): same rows,
    // same window, so a district's list length IS its count.
    const suspendedByDistrict: Record<string, SuspendedClub[]> = {}
    for (const metric of metrics) {
      try {
        const districtDir = path.join(
          this.cacheDir,
          'raw-csv',
          date,
          `district-${metric.districtId}`
        )
        const csvPath = path.join(districtDir, 'club-performance.csv')
        const content = await fs.readFile(csvPath, 'utf-8').catch(() => null)
        if (!content) continue
        // A 200 is not proof of a CSV (#1671): when the club report is TI's
        // HTML error page (or a header-only file), no club-derived count is
        // read from it. clubsWith20PlusMembers stays absent — the contract's
        // UNKNOWN, never zero — and the district stays ranked on its
        // all-districts row, which is a real CSV (#2037).
        const clubReportUsable =
          validateCsvBody(content, 'clubperformance').ok &&
          this.validateCSVContent(content, csvPath).valid
        if (!clubReportUsable) {
          this.logger.warn(
            'club-performance.csv is not a usable CSV — no 20-plus count for district',
            { date, districtId: metric.districtId, path: csvPath }
          )
        }
        const clubs = clubReportUsable ? this.parseCSVToRecords(content) : null

        // Always count clubs with 20+ paid members for President's 20-Plus Award (#330).
        // Item 1490 scopes it to ACTIVE clubs (the denominator is Active
        // Clubs), so suspended and ineligible rows are excluded (#1611). A
        // legacy export without the Club Status column counts every row.
        if (clubs) {
          let twentyPlus = 0
          for (const club of clubs) {
            const status = club['Club Status']?.trim().toLowerCase()
            if (status === 'suspended' || status === 'ineligible') continue
            const members = this.parseNumber(
              club['Active Members'] ??
                club['Membership'] ??
                club['Paid Members']
            )
            if (members >= 20) twentyPlus++
          }
          metric.clubsWith20PlusMembers = twentyPlus
        }

        // Count newly chartered and newly suspended clubs from
        // district-performance.csv (#336, #1497). The
        // 'Charter Date/Suspend Date' column carries one value per club row:
        // 'Charter 04/15/26' (new charter) or ' Susp 03/31/26' (suspension —
        // live values carry a leading space). Both branches are counted, each
        // scoped to dates falling in the current PY.
        const districtPerfPath = path.join(
          districtDir,
          'district-performance.csv'
        )
        const districtContent = await fs
          .readFile(districtPerfPath, 'utf-8')
          .catch(() => null)
        // Same #1671 guard for the district report: an HTML body yields
        // no charter, suspension or April-renewal count, not zero (#2037).
        const districtRows =
          districtContent &&
          validateCsvBody(districtContent, 'districtperformance').ok
            ? this.parseCSVToRecords(districtContent)
            : null
        if (programYearStart) {
          if (districtRows) {
            const rows = districtRows
            let newCharters = 0
            const suspendedRows: SuspendedClub[] = []
            for (const row of rows) {
              const status = row['Charter Date/Suspend Date']
              const chartered = parseCharterDateFromStatusField(status)
              if (inProgramYear(chartered)) newCharters++
              const suspendedOn = parseSuspendDateFromStatusField(status)
              // Any parseable Susp date, in the window or not, proves the
              // branch was collected for this date (#1514, #1757).
              if (suspendedOn) clubsWithSuspensionDate++
              if (suspendedOn && inProgramYear(suspendedOn)) {
                suspendedRows.push({
                  clubNumber: normalizeClubId(row['Club']),
                  clubName: (row['Club Name'] ?? '').trim(),
                  division: (row['Division'] ?? '').trim(),
                  area: (row['Area'] ?? '').trim(),
                  suspendDate: suspendedOn.toISOString().slice(0, 10),
                })
              }
            }
            metric.newCharteredClubs = newCharters
            metric.suspendedClubs = suspendedRows.length
            suspendedByDistrict[metric.districtId] = suspendedRows
          }
        }

        // Compute confirmed Distinguished only when all districts report 0
        // (#304): clubs whose April renewals alone meet a Distinguished rung
        // (#296). The renewal COUNT is district-performance "Apr. Ren.";
        // club-performance "Mem. dues on time Apr" is a 0/1 flag (#2221).
        // Without a usable district report the renewals are unknown and no
        // club is confirmed. The ladder is the LOGICAL date's PY: a June
        // close collected in July belongs to the closing PY (#2324, #1622).
        if (clubs && districtRows && allZeroDistinguished) {
          const confirmed = countConfirmedDistinguishedClubs(
            clubs,
            districtRows,
            calculateProgramYear(logicalDate)
          )
          if (confirmed > 0) {
            metric.distinguishedClubs = confirmed
            // Same divisor as TI's own figure: Paid Club Base (DDP Item
            // 1490; #537, #2224), never current Active Clubs.
            metric.distinguishedPercent = calculateDistinguishedPercent(
              confirmed,
              metric.paidClubBase
            )
          }
        }
      } catch {
        // Skip districts with missing club data
      }
    }
    // Absence is never zero (#1757, #1514): when not one club of the date
    // carries a Susp date (TM's 2023-24 exports have none), the per-district
    // count is unknown and is left absent, as the contract's optional field
    // allows. A populated branch that sums to zero in the PY keeps its 0.
    if (clubsWithSuspensionDate === 0) {
      for (const metric of metrics) metric.suspendedClubs = undefined
    }

    this.logger.debug('Extracted ranking metrics', {
      date,
      metricsCount: metrics.length,
    })

    // Calculate category rankings
    const clubRankings = calculateCategoryRanking(
      metrics,
      'clubGrowthPercent',
      'clubs',
      this.logger
    )
    const paymentRankings = calculateCategoryRanking(
      metrics,
      'paymentGrowthPercent',
      'payments',
      this.logger
    )
    const distinguishedRankings = calculateCategoryRanking(
      metrics,
      'distinguishedPercent',
      'distinguished',
      this.logger
    )

    // Calculate aggregate rankings
    const aggregateRankings = calculateAggregateRankings(
      clubRankings,
      paymentRankings,
      distinguishedRankings
    )

    // Build rankings data structure
    const metricsMap = new Map(metrics.map(m => [m.districtId, m]))
    const rankingsMap = new Map(aggregateRankings.map(r => [r.districtId, r]))

    const rankings: DistrictRanking[] = []
    for (const [districtId, aggregate] of rankingsMap) {
      const metric = metricsMap.get(districtId)
      if (!metric) continue

      rankings.push({
        districtId,
        districtName: metric.districtName,
        region: metric.region,
        paidClubs: metric.paidClubs,
        paidClubBase: metric.paidClubBase,
        clubGrowthPercent: metric.clubGrowthPercent,
        totalPayments: metric.totalPayments,
        paymentBase: metric.paymentBase,
        paymentGrowthPercent: metric.paymentGrowthPercent,
        activeClubs: metric.activeClubs,
        distinguishedClubs: metric.distinguishedClubs,
        selectDistinguished: metric.selectDistinguished,
        presidentsDistinguished: metric.presidentsDistinguished,
        distinguishedPercent: metric.distinguishedPercent,
        clubsRank: aggregate.clubsRank,
        paymentsRank: aggregate.paymentsRank,
        distinguishedRank: aggregate.distinguishedRank,
        aggregateScore: aggregate.aggregateScore,
        overallRank: 0, // Will be set after sorting
        // Smedley Distinguished tier (#329)
        smedleyDistinguished: metric.smedleyDistinguished,
        // District Recognition Program prerequisites (#329)
        dspSubmitted: metric.dspSubmitted,
        trainingMet: metric.trainingMet,
        marketAnalysisSubmitted: metric.marketAnalysisSubmitted,
        communicationPlanSubmitted: metric.communicationPlanSubmitted,
        regionAdvisorVisitMet: metric.regionAdvisorVisitMet,
        // Clubs with 20+ paid members for President's 20-Plus Award (#330)
        clubsWith20PlusMembers: metric.clubsWith20PlusMembers,
        // Paid clubs chartered this program year for District Club Retention Award (#336)
        newCharteredClubs: metric.newCharteredClubs,
        // Clubs suspended this program year, for the worldwide rollup (#1497)
        suspendedClubs: metric.suspendedClubs,
        // Payment breakdown (#327)
        newPayments: metric.newPayments,
        aprilPayments: metric.aprilPayments,
        octoberPayments: metric.octoberPayments,
        latePayments: metric.latePayments,
        charterPayments: metric.charterPayments,
      })
    }

    // Sort by aggregate score (highest first) and assign overall ranks
    rankings.sort((a, b) => b.aggregateScore - a.aggregateScore)

    // Assign overall ranks with standard competition ranking (#303)
    rankings.forEach((ranking, index) => {
      if (
        index > 0 &&
        ranking.aggregateScore === rankings[index - 1]!.aggregateScore
      ) {
        ranking.overallRank = rankings[index - 1]!.overallRank
      } else {
        ranking.overallRank = index + 1
      }
    })

    await this.joinMarchCloseBaseline(rankings, logicalDate)

    const calculatedAt = new Date().toISOString()

    // Same presence rule as the counts above (#1757): no Susp value anywhere
    // in the date's source means the list is unknown, so no file — never a
    // file of empty lists. A district whose source was not read has no key.
    const suspendedClubs: SuspendedClubs | null =
      clubsWithSuspensionDate > 0 && programYearStart && programYearEnd
        ? {
            _format: SUSPENDED_CLUBS_FORMAT,
            snapshotDate: logicalDate,
            programYear: {
              start: programYearStart.toISOString().slice(0, 10),
              end: programYearEnd.toISOString().slice(0, 10),
            },
            districts: suspendedByDistrict,
          }
        : null

    const allDistrictsRankings: AllDistrictsRankingsData = {
      metadata: {
        snapshotId: date,
        calculatedAt,
        schemaVersion: ANALYTICS_SCHEMA_VERSION,
        calculationVersion: ANALYTICS_SCHEMA_VERSION,
        rankingVersion: RANKING_VERSION,
        sourceCsvDate: date,
        csvFetchedAt: calculatedAt,
        totalDistricts: rankings.length,
        fromCache: false,
        // The date-level decision made above (`allZeroDistinguished`), kept
        // so district analytics counts on the same basis (#2560).
        distinguishedBasis: allZeroDistinguished
          ? 'april-renewals'
          : 'ti-recognised',
      },
      rankings,
    }
    return { rankings: allDistrictsRankings, suspendedClubs }
  }

  /**
   * Read raw CSV file and return content
   */
  private async readCSVFile(filePath: string): Promise<string | null> {
    try {
      const content = await fs.readFile(filePath, 'utf-8')
      return content
    } catch (error) {
      const err = error as { code?: string }
      if (err.code === 'ENOENT') {
        return null
      }
      throw error
    }
  }

  /**
   * Load raw CSV data for a district.
   *
   * @returns the parsed data; `null` when the district has no raw directory
   *          (a failure); or `{ gap }` when the directory exists but its
   *          club-performance report is unusable. A gap is reported as a
   *          skipped district through the single results[] path, never as a
   *          district with zero or garbage clubs (#199, #1671).
   */
  private async loadRawCSVData(
    date: string,
    districtId: string
  ): Promise<RawCSVData | null | { gap: string }> {
    const districtDir = path.join(
      this.getRawCsvDir(date),
      `district-${districtId}`
    )

    // Check if district directory exists
    try {
      await fs.access(districtDir)
    } catch {
      this.logger.debug('District directory not found', {
        date,
        districtId,
        districtDir,
      })
      return null
    }

    // Read CSV files
    const clubPerformancePath = path.join(districtDir, 'club-performance.csv')
    const divisionPerformancePath = path.join(
      districtDir,
      'division-performance.csv'
    )
    const districtPerformancePath = path.join(
      districtDir,
      'district-performance.csv'
    )

    const clubContent = await this.readCSVFile(clubPerformancePath)
    const divisionContent = await this.readCSVFile(divisionPerformancePath)
    const districtContent = await this.readCSVFile(districtPerformancePath)

    // At minimum, we need club performance data. With nothing at all in the
    // directory the district was never fetched: a failure, as before. When its
    // other reports are present, the club report alone is missing, which is a
    // gap in the source (e.g. the downloader refused TI's HTML error page,
    // #1671), not a district with zero clubs.
    if (!clubContent && !divisionContent && !districtContent) {
      this.logger.warn('No raw CSVs for district', {
        date,
        districtId,
        path: districtDir,
      })
      return null
    }
    if (!clubContent) {
      this.logger.warn('Club performance CSV not found — skipping district', {
        date,
        districtId,
        path: clubPerformancePath,
      })
      return {
        gap: `Skipped: no club-performance.csv for district ${districtId} on ${date} — a gap in the source, not zero clubs (#1671)`,
      }
    }

    // A 200 is not proof of a CSV (#1671): TI's HTML error page was stored as
    // raw-csv before the downloader checked bodies.
    const body = validateCsvBody(clubContent, 'clubperformance')
    if (!body.ok) {
      this.logger.warn(
        'club-performance.csv is not a CSV — skipping district',
        {
          date,
          districtId,
          path: clubPerformancePath,
          reason: body.reason,
          fileSize: clubContent.length,
        }
      )
      return {
        gap: `Skipped: club-performance.csv for district ${districtId} on ${date} is not a CSV (${body.reason}) — a gap, not zero clubs (#1671)`,
      }
    }

    // Validate CSV content (#199): detect corrupt files with 0 data rows
    const validation = this.validateCSVContent(clubContent, clubPerformancePath)
    if (!validation.valid) {
      this.logger.warn('Corrupt CSV detected — skipping district', {
        date,
        districtId,
        path: clubPerformancePath,
        reason: validation.reason,
        fileSize: clubContent.length,
      })
      return {
        gap: `Skipped: corrupt club-performance.csv for district ${districtId} on ${date}`,
      }
    }

    const rawData: RawCSVData = {
      clubPerformance: this.parseCSVToArray(clubContent),
    }

    if (divisionContent) {
      rawData.divisionPerformance = this.parseCSVToArray(divisionContent)
    }

    if (districtContent) {
      rawData.districtPerformance = this.parseCSVToArray(districtContent)
    }

    return rawData
  }

  /**
   * Validate CSV content to detect corrupt files (#199).
   *
   * A corrupt CSV has zero data rows after parsing — only header + footer lines.
   * Example: a 478-byte file with just column headers and a "Month of" footer.
   *
   * @returns { valid: true } or { valid: false, reason: string }
   */
  private validateCSVContent(
    content: string,
    filePath: string
  ): { valid: true } | { valid: false; reason: string } {
    try {
      const records = this.parseCSVToRecords(content)
      if (records.length === 0) {
        return {
          valid: false,
          reason: `No data rows after parsing (${content.length} bytes, headers/footer only)`,
        }
      }
    } catch {
      // If parsing fails entirely, let the downstream transform handle it
      this.logger.debug('CSV parsing check failed, deferring to transform', {
        path: filePath,
      })
    }

    return { valid: true }
  }

  /**
   * Discover available districts from raw CSV cache
   */
  async discoverAvailableDistricts(date: string): Promise<string[]> {
    const rawCsvDir = this.getRawCsvDir(date)
    const districts: string[] = []

    try {
      const entries = await fs.readdir(rawCsvDir, { withFileTypes: true })

      for (const entry of entries) {
        if (entry.isDirectory() && entry.name.startsWith('district-')) {
          const districtId = entry.name.replace('district-', '')
          // Validate district ID — legacy GCS data may contain stray directories
          // like "district-As of 03" from before the scraper parsing fix (#145)
          if (this.isValidDistrictId(districtId)) {
            districts.push(districtId)
          } else {
            this.logger.debug('Skipping invalid district directory', {
              name: entry.name,
              reason: this.getDistrictIdRejectionReason(districtId),
            })
          }
        }
      }

      districts.sort((a, b) => {
        const numA = parseInt(a, 10)
        const numB = parseInt(b, 10)
        if (!isNaN(numA) && !isNaN(numB)) {
          return numA - numB
        }
        return a.localeCompare(b)
      })

      return districts
    } catch (error) {
      const err = error as { code?: string }
      if (err.code === 'ENOENT') {
        this.logger.warn('Raw CSV directory not found', { date, rawCsvDir })
        return []
      }
      throw error
    }
  }

  /**
   * The districts a transform with no explicit list covers for `date`
   * (#1766, ADR-015 P3): the raw directories on disk that the date's own
   * all-districts CSV names. Raw-csv uploads never delete, so a directory
   * for a district that did not exist on the date can survive in staging and
   * would otherwise be transformed into it again (D-25). A date with no
   * readable CSV is undecided, not emptied: every raw directory is taken, as
   * before.
   */
  private async discoverDistrictsForDate(date: string): Promise<string[]> {
    const onDisk = await this.discoverAvailableDistricts(date)
    const csv = await this.readCSVFile(
      path.join(this.getRawCsvDir(date), 'all-districts.csv')
    )
    const listed = parseDistrictIdsFromSummaryCsv(csv)
    if (listed.length === 0) return onDisk
    const listedKeys = new Set(listed.map(canonicalDistrictKey))
    const ignored = onDisk.filter(
      id => !listedKeys.has(canonicalDistrictKey(id))
    )
    if (ignored.length > 0) {
      this.logger.warn(
        'Ignoring raw district directories the date’s all-districts CSV does not name (#1766)',
        { date, ignored }
      )
    }
    return onDisk.filter(id => listedKeys.has(canonicalDistrictKey(id)))
  }

  /**
   * The date's district set: the DISTRICT column of its own all-districts
   * CSV (#1756). A date with no readable CSV falls back to the raw
   * directories present — the date's data, still never the requested list.
   */
  private async dateLevelDistrictSet(date: string): Promise<string[]> {
    const csv = await this.readCSVFile(
      path.join(this.getRawCsvDir(date), 'all-districts.csv')
    )
    const fromCsv = parseDistrictIdsFromSummaryCsv(csv)
    if (fromCsv.length > 0) return fromCsv
    this.logger.warn(
      'No readable all-districts CSV — date-level district set taken from the raw directories',
      { date }
    )
    return this.discoverAvailableDistricts(date)
  }

  /**
   * The districts of the date's set each kind of date-level artifact lacks.
   *
   * - `roster` (metadata.json, manifest.json): a district with neither a
   *   snapshot file on disk (written now or hydrated) nor a failure recorded
   *   by this run. A recorded failure — including a #1671 source gap
   *   (#2035) — is reported as such, not as absent.
   * - `rankings` (all-districts-rankings.json, competitive-awards.json): a
   *   district with no raw `club-performance.csv`. Its 20-plus, charter and
   *   suspension counts would otherwise publish as a measured 0.
   */
  private async dateLevelShortfall(
    sourceDate: string,
    snapshotDate: string,
    dateSet: readonly string[],
    failedDistrictIds: readonly string[]
  ): Promise<{ roster: string[]; rankings: string[] }> {
    const withSnapshot: string[] = []
    const withRaw: string[] = []
    for (const districtId of dateSet) {
      const raw = path.join(
        this.getRawCsvDir(sourceDate),
        `district-${districtId}`,
        'club-performance.csv'
      )
      if (
        await fs.access(raw).then(
          () => true,
          () => false
        )
      ) {
        withRaw.push(districtId)
      }
      if (
        failedDistrictIds.includes(districtId) ||
        (await this.getDistrictManifestEntry(snapshotDate, districtId)) !== null
      ) {
        withSnapshot.push(districtId)
      }
    }
    return {
      roster: missingDistricts(dateSet, withSnapshot),
      rankings: missingDistricts(dateSet, withRaw),
    }
  }

  /**
   * Check if snapshot already exists for a district
   */
  async snapshotExists(date: string, districtId: string): Promise<boolean> {
    const snapshotPath = this.getDistrictSnapshotPath(date, districtId)
    try {
      await fs.access(snapshotPath)
      return true
    } catch {
      return false
    }
  }

  /**
   * Transform a single district's raw CSV data into snapshot format
   */
  async transformDistrict(
    date: string,
    districtId: string,
    options?: { force?: boolean }
  ): Promise<DistrictTransformResult> {
    const force = options?.force ?? false

    this.logger.info('Transforming district', { date, districtId, force })

    // Check if snapshot already exists (unless force is true)
    if (!force) {
      const exists = await this.snapshotExists(date, districtId)
      if (exists) {
        this.logger.info('Snapshot already exists, skipping', {
          date,
          districtId,
        })
        return {
          districtId,
          success: true,
          skipped: true,
        }
      }
    }

    // Load raw CSV data
    const rawData = await this.loadRawCSVData(date, districtId)
    if (rawData && 'gap' in rawData) {
      return {
        districtId,
        success: true,
        skipped: true,
        gap: true,
        error: rawData.gap,
      }
    }
    if (!rawData) {
      return {
        districtId,
        success: false,
        error: `Raw CSV data not found for district ${districtId} on ${date}`,
      }
    }

    try {
      // Transform using shared DataTransformer
      const districtStats = await this.dataTransformer.transformRawCSV(
        date,
        districtId,
        rawData
      )

      // Write district snapshot file
      const snapshotPath = this.getDistrictSnapshotPath(date, districtId)
      const snapshotDir = path.dirname(snapshotPath)

      await fs.mkdir(snapshotDir, { recursive: true })

      // Wrap district data in PerDistrictData format expected by backend
      const perDistrictData: PerDistrictData = {
        districtId,
        districtName: `District ${districtId}`,
        collectedAt: new Date().toISOString(),
        status: 'success',
        data: districtStats,
      }

      // Validate data before writing (Requirement 7.4, 7.5)
      const validationResult = validatePerDistrictData(perDistrictData)
      if (!validationResult.success) {
        this.logger.error(`Validation failed for district ${districtId}`, {
          error: validationResult.error,
        })
        throw new Error(
          `Validation failed for district ${districtId}: ${validationResult.error}`
        )
      }

      const snapshotContent = JSON.stringify(validationResult.data, null, 2)
      const tempPath = `${snapshotPath}.tmp.${Date.now()}`
      await fs.writeFile(tempPath, snapshotContent, 'utf-8')
      await fs.rename(tempPath, snapshotPath)

      this.logger.info('District snapshot written', {
        date,
        districtId,
        path: snapshotPath,
        clubCount: districtStats.clubs.length,
      })

      return {
        districtId,
        success: true,
        snapshotPath,
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error'
      this.logger.error('Failed to transform district', {
        date,
        districtId,
        error: errorMessage,
      })
      return {
        districtId,
        success: false,
        error: errorMessage,
      }
    }
  }

  /**
   * Write snapshot metadata file
   *
   * Requirements:
   * - 3.1: WHEN creating a closing period snapshot THEN the metadata SHALL include `isClosingPeriodData: true`
   * - 3.2: WHEN creating a closing period snapshot THEN the metadata SHALL include `collectionDate`
   * - 3.3: WHEN creating a closing period snapshot THEN the metadata SHALL include `logicalDate`
   * - 3.4: WHEN creating a non-closing-period snapshot THEN the metadata SHALL NOT include closing period fields
   */
  private async writeMetadata(
    date: string,
    successfulDistricts: string[],
    failedDistricts: string[],
    errors: string[],
    processingDuration: number,
    closingPeriodInfo?: ClosingPeriodInfo
  ): Promise<void> {
    const snapshotDir = this.getSnapshotDir(date)
    const metadataPath = path.join(snapshotDir, 'metadata.json')

    // Determine status based on results
    let status: 'success' | 'partial' | 'failed'
    if (failedDistricts.length === 0) {
      status = 'success'
    } else if (successfulDistricts.length > 0) {
      status = 'partial'
    } else {
      status = 'failed'
    }

    const allDistricts = [...successfulDistricts, ...failedDistricts]

    const metadata: SnapshotMetadataFile = {
      snapshotId: date,
      createdAt: new Date().toISOString(),
      schemaVersion: ANALYTICS_SCHEMA_VERSION,
      calculationVersion: ANALYTICS_SCHEMA_VERSION,
      status,
      configuredDistricts: allDistricts,
      successfulDistricts,
      failedDistricts,
      errors,
      processingDuration,
      source: 'collector-cli',
      dataAsOfDate: date,
    }

    // Add closing period fields if this is a closing period snapshot (Requirements 3.1, 3.2, 3.3)
    // For non-closing period snapshots, omit these fields (Requirement 3.4)
    if (closingPeriodInfo?.isClosingPeriod) {
      metadata.isClosingPeriodData = true
      metadata.collectionDate = closingPeriodInfo.collectionDate
      metadata.logicalDate = closingPeriodInfo.logicalDate
    }

    // Validate data before writing (Requirement 7.4, 7.5)
    const validationResult = validateSnapshotMetadata(metadata)
    if (!validationResult.success) {
      this.logger.error('Validation failed for snapshot metadata', {
        error: validationResult.error,
      })
      throw new Error(
        `Validation failed for snapshot metadata: ${validationResult.error}`
      )
    }

    const content = JSON.stringify(validationResult.data, null, 2)
    const tempPath = `${metadataPath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, content, 'utf-8')
    await fs.rename(tempPath, metadataPath)

    this.logger.info('Metadata file written', { date, path: metadataPath })
  }

  /**
   * Write snapshot manifest file
   */
  private async writeManifest(
    date: string,
    districtEntries: DistrictManifestEntry[],
    failedDistrictIds: string[]
  ): Promise<void> {
    const snapshotDir = this.getSnapshotDir(date)
    const manifestPath = path.join(snapshotDir, 'manifest.json')

    const manifest: SnapshotManifest = {
      snapshotId: date,
      createdAt: new Date().toISOString(),
      districts: districtEntries,
      totalDistricts: districtEntries.length + failedDistrictIds.length,
      successfulDistricts: districtEntries.length,
      failedDistricts: failedDistrictIds.length,
      writeComplete: true,
    }

    // Validate data before writing (Requirement 7.4, 7.5)
    const validationResult = validateSnapshotManifest(manifest)
    if (!validationResult.success) {
      this.logger.error('Validation failed for snapshot manifest', {
        error: validationResult.error,
      })
      throw new Error(
        `Validation failed for snapshot manifest: ${validationResult.error}`
      )
    }

    const content = JSON.stringify(validationResult.data, null, 2)
    const tempPath = `${manifestPath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, content, 'utf-8')
    await fs.rename(tempPath, manifestPath)

    this.logger.info('Manifest file written', {
      date,
      path: manifestPath,
      totalDistricts: manifest.totalDistricts,
      successfulDistricts: manifest.successfulDistricts,
    })
  }

  /**
   * Write the snapshot pointer file (`latest-successful.json`) to the snapshots directory.
   *
   * The pointer file enables the backend to resolve the latest successful snapshot
   * in O(1) instead of scanning all snapshot directories.
   *
   * Concurrency guard: reads the existing pointer and only overwrites if the new
   * snapshot date is chronologically >= the existing pointer's snapshot date.
   * This prevents a slower-running older transform from overwriting a newer pointer.
   *
   * The write is atomic: data is written to a temp file first, then renamed.
   *
   * Requirements: 1.1, 1.3, 1.4, 1.5
   */
  private async writeSnapshotPointer(snapshotDate: string): Promise<void> {
    const pointerPath = path.join(
      this.cacheDir,
      'snapshots',
      'latest-successful.json'
    )

    // Read existing pointer to check if we should update (Requirement 1.5)
    try {
      const existing = JSON.parse(
        await fs.readFile(pointerPath, 'utf-8')
      ) as unknown
      const validation = validateSnapshotPointer(existing)
      if (
        validation.success &&
        validation.data &&
        validation.data.snapshotId > snapshotDate
      ) {
        // Existing pointer is newer, don't overwrite
        this.logger.info(
          'Existing snapshot pointer is newer, skipping update',
          {
            existing: validation.data.snapshotId,
            incoming: snapshotDate,
          }
        )
        return
      }
    } catch {
      // No existing pointer or invalid - proceed with write
    }

    // Build the pointer object (Requirement 1.4)
    const pointer: SnapshotPointer = {
      snapshotId: snapshotDate,
      updatedAt: new Date().toISOString(),
      schemaVersion: SCHEMA_VERSION,
    }

    // Validate before writing (Requirement 4.4)
    const validated = validateSnapshotPointer(pointer)
    if (!validated.success) {
      throw new Error(`Invalid snapshot pointer: ${validated.error}`)
    }

    // Atomic write via temp file + rename (Requirement 1.3)
    const tempPath = `${pointerPath}.tmp.${Date.now()}`
    await fs.writeFile(
      tempPath,
      JSON.stringify(validated.data, null, 2),
      'utf-8'
    )
    await fs.rename(tempPath, pointerPath)

    this.logger.info('Snapshot pointer written', {
      snapshotDate,
      path: pointerPath,
    })
  }

  /**
   * Get manifest entry for a district snapshot file
   */
  private async getDistrictManifestEntry(
    date: string,
    districtId: string
  ): Promise<DistrictManifestEntry | null> {
    const snapshotPath = this.getDistrictSnapshotPath(date, districtId)

    try {
      const stat = await fs.stat(snapshotPath)

      return {
        districtId,
        fileName: `district_${districtId}.json`,
        status: 'success',
        lastModified: stat.mtime.toISOString(),
      }
    } catch {
      return null
    }
  }

  /**
   * Transform a single district's raw CSV data into snapshot format,
   * writing to a specific snapshot date directory.
   *
   * This method allows reading raw CSV from one date (sourceDate) and
   * writing the snapshot to a different date directory (snapshotDate).
   * This is needed for closing period handling where raw CSV is stored
   * by collection date but snapshots are stored by logical date.
   *
   * @param sourceDate - The date where raw CSV files are stored (YYYY-MM-DD)
   * @param snapshotDate - The date to use for the snapshot directory (YYYY-MM-DD)
   * @param districtId - The district ID to transform
   * @param options - Transform options (force flag)
   * @returns Transform result for the district
   */
  private async transformDistrictToDate(
    sourceDate: string,
    snapshotDate: string,
    districtId: string,
    options?: { force?: boolean }
  ): Promise<DistrictTransformResult> {
    const force = options?.force ?? false

    this.logger.info('Transforming district', {
      sourceDate,
      snapshotDate,
      districtId,
      force,
    })

    // Check if snapshot already exists at the target date (unless force is true)
    if (!force) {
      const exists = await this.snapshotExists(snapshotDate, districtId)
      if (exists) {
        this.logger.info('Snapshot already exists, skipping', {
          snapshotDate,
          districtId,
        })
        return {
          districtId,
          success: true,
          skipped: true,
        }
      }
    }

    // Load raw CSV data from source date
    const rawData = await this.loadRawCSVData(sourceDate, districtId)
    if (rawData && 'gap' in rawData) {
      return {
        districtId,
        success: true,
        skipped: true,
        gap: true,
        error: rawData.gap,
      }
    }
    if (!rawData) {
      return {
        districtId,
        success: false,
        error: `Raw CSV data not found for district ${districtId} on ${sourceDate}`,
      }
    }

    try {
      // Transform using shared DataTransformer - use snapshotDate for the data
      const districtStats = await this.dataTransformer.transformRawCSV(
        snapshotDate,
        districtId,
        rawData
      )

      // Write district snapshot file to snapshot date directory
      const snapshotPath = this.getDistrictSnapshotPath(
        snapshotDate,
        districtId
      )
      const snapshotDir = path.dirname(snapshotPath)

      await fs.mkdir(snapshotDir, { recursive: true })

      // Wrap district data in PerDistrictData format expected by backend
      const perDistrictData: PerDistrictData = {
        districtId,
        districtName: `District ${districtId}`,
        collectedAt: new Date().toISOString(),
        status: 'success',
        data: districtStats,
      }

      // Validate data before writing (Requirement 7.4, 7.5)
      const validationResult = validatePerDistrictData(perDistrictData)
      if (!validationResult.success) {
        this.logger.error(`Validation failed for district ${districtId}`, {
          error: validationResult.error,
        })
        throw new Error(
          `Validation failed for district ${districtId}: ${validationResult.error}`
        )
      }

      const snapshotContent = JSON.stringify(validationResult.data, null, 2)
      const tempPath = `${snapshotPath}.tmp.${Date.now()}`
      await fs.writeFile(tempPath, snapshotContent, 'utf-8')
      await fs.rename(tempPath, snapshotPath)

      this.logger.info('District snapshot written', {
        snapshotDate,
        districtId,
        path: snapshotPath,
        clubCount: districtStats.clubs.length,
      })

      return {
        districtId,
        success: true,
        snapshotPath,
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : 'Unknown error'
      this.logger.error('Failed to transform district', {
        sourceDate,
        snapshotDate,
        districtId,
        error: errorMessage,
      })
      return {
        districtId,
        success: false,
        error: errorMessage,
      }
    }
  }

  /**
   * Join the program year's March 31 close onto the rankings rows (#1614):
   * `marchCloseNewPayments` and `marchCloseCharterPayments`, used by the
   * President's Membership Retention estimate from April 1 to June 30.
   *
   * The year comes from the snapshot's LOGICAL date: a June close collected
   * in July still reads that June's March close. The file is trusted by its
   * path, not its metadata: a March close is collected in April, so its
   * snapshotId and sourceCsvDate carry the April collection date.
   *
   * Best effort. A missing or unreadable baseline leaves the fields absent
   * (the award reads baseline-missing, never zero) and is only logged.
   */
  private async joinMarchCloseBaseline(
    rankings: DistrictRanking[],
    logicalDate: string
  ): Promise<void> {
    const match = /^(\d{4})-(0[4-6])-\d{2}$/.exec(logicalDate)
    if (!match) return
    const baselineDate = `${match[1]}-03-31`
    const baselinePath = path.join(
      this.cacheDir,
      'baselines',
      'march-close',
      `${baselineDate}.json`
    )

    let baseline: AllDistrictsRankingsData
    try {
      let bytes = await fs.readFile(baselinePath)
      // A copy that kept its gzip Content-Encoding (#1614).
      if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzipSync(bytes)
      const validation = validateAllDistrictsRankings(
        JSON.parse(bytes.toString('utf-8'))
      )
      if (!validation.success || !validation.data) {
        this.logger.warn('March-close baseline failed schema validation', {
          logicalDate,
          baselinePath,
          error: validation.error,
        })
        return
      }
      baseline = validation.data
    } catch (error) {
      this.logger.warn('March-close baseline unavailable', {
        logicalDate,
        baselinePath,
        error: error instanceof Error ? error.message : String(error),
      })
      return
    }

    const byDistrict = new Map(baseline.rankings.map(r => [r.districtId, r]))
    let joined = 0
    const skipped: string[] = []
    for (const ranking of rankings) {
      const march = byDistrict.get(ranking.districtId)
      if (
        typeof march?.newPayments !== 'number' ||
        typeof march.charterPayments !== 'number'
      ) {
        skipped.push(ranking.districtId)
        continue
      }
      ranking.marchCloseNewPayments = march.newPayments
      ranking.marchCloseCharterPayments = march.charterPayments
      joined++
    }
    if (skipped.length > 0) {
      this.logger.warn('March-close baseline skipped districts', {
        logicalDate,
        baselineDate,
        skipped,
      })
    }
    this.logger.info('March-close baseline joined', {
      logicalDate,
      baselineDate,
      joined,
      districts: rankings.length,
    })
  }

  /**
   * Write all-districts rankings to a specific snapshot date directory
   *
   * @param snapshotDate - The date to use for the snapshot directory
   * @param rankings - The rankings data to write
   * @returns Path to the written rankings file
   */
  private async writeAllDistrictsRankingsToDate(
    snapshotDate: string,
    rankings: AllDistrictsRankingsData
  ): Promise<string> {
    const snapshotDir = this.getSnapshotDir(snapshotDate)
    const rankingsPath = path.join(snapshotDir, 'all-districts-rankings.json')

    await fs.mkdir(snapshotDir, { recursive: true })

    // Validate data before writing (Requirement 7.4, 7.5)
    const validationResult = validateAllDistrictsRankings(rankings)
    if (!validationResult.success) {
      this.logger.error('Validation failed for all-districts rankings', {
        error: validationResult.error,
      })
      throw new Error(
        `Validation failed for all-districts rankings: ${validationResult.error}`
      )
    }

    const content = JSON.stringify(validationResult.data, null, 2)
    const tempPath = `${rankingsPath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, content, 'utf-8')
    await fs.rename(tempPath, rankingsPath)

    this.logger.info('All-districts rankings written', {
      snapshotDate,
      path: rankingsPath,
      totalDistricts: rankings.rankings.length,
    })

    return rankingsPath
  }

  /**
   * Write snapshots/{date}/suspended-clubs.json (#1953), validated against
   * its contract before the atomic rename.
   */
  private async writeSuspendedClubsToDate(
    snapshotDate: string,
    data: SuspendedClubs
  ): Promise<string> {
    const snapshotDir = this.getSnapshotDir(snapshotDate)
    const filePath = path.join(snapshotDir, SUSPENDED_CLUBS_FILE_NAME)
    await fs.mkdir(snapshotDir, { recursive: true })

    const validated = SuspendedClubsSchema.parse(data)
    const tempPath = `${filePath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, JSON.stringify(validated, null, 2), 'utf-8')
    await fs.rename(tempPath, filePath)

    this.logger.info('Suspended clubs written', {
      snapshotDate,
      path: filePath,
      districts: Object.keys(validated.districts).length,
    })
    return filePath
  }

  /**
   * Write competitive awards + Distinguished District standings file (#330, #332)
   *
   * Computes:
   * - Three competitive district awards (Extension, 20-Plus, Retention) from
   *   the all-districts rankings
   * - Per-district Distinguished District tier status (Distinguished, Select,
   *   Presidents, Smedley) with prerequisite gating and gap analysis
   *
   * Writes everything to snapshots/{date}/competitive-awards.json so the
   * frontend fetches a single file for all award data.
   *
   * @param snapshotDate - The date to write the snapshot under
   * @param rankings - The rankings data already computed for this date
   * @param isYearEndClose - True when this is the program year's June close;
   *   only then does the award year count toward Leadership Excellence (#1609)
   * @returns Path to the written competitive awards file
   */
  private async writeCompetitiveAwardsToDate(
    snapshotDate: string,
    rankings: AllDistrictsRankingsData,
    isYearEndClose = false
  ): Promise<string> {
    // ── Competitive awards (Extension, 20-Plus, Retention) ──
    const competitiveCalculator = new CompetitiveAwardsCalculator()
    // snapshotDate is the logical date; it scopes the #1614 retention window.
    const standings = competitiveCalculator.calculate(
      rankings.rankings,
      snapshotDate
    )

    // ── Distinguished District tier status (#332) ──
    // Per-program-year rules (#1116 item 5): historical years gate on the
    // prerequisites that existed that year and exclude Smedley pre-2025-26.
    const distinguishedCalculator = new DistinguishedDistrictCalculator()
    const distinguishedDistrict = distinguishedCalculator.calculateAll(
      rankings.rankings,
      calculateProgramYear(snapshotDate)
    )

    // ── Load/create awards history store (#333) ──
    let historyStore = await DistrictAwardsHistoryStore.load(this.cacheDir)
    if (!historyStore) {
      historyStore = DistrictAwardsHistoryStore.create()
    }

    const programYear = calculateProgramYear(snapshotDate)
    const priorProgramYear = getPriorProgramYear(programYear)
    const snapshotDir = this.getSnapshotDir(snapshotDate)

    // ── Read totalMembership + compute avgClubSize per district (#333) ──
    const districtAvgClubSizes = new Map<string, number>()
    const keptNewerSummary: string[] = []

    for (const ranking of rankings.rankings) {
      try {
        const snapshotPath = path.join(
          snapshotDir,
          `district_${ranking.districtId}.json`
        )
        const content = await fs
          .readFile(snapshotPath, 'utf-8')
          .catch(() => null)
        if (!content) continue
        const perDistrictData = JSON.parse(content) as PerDistrictData
        const totalMembership =
          perDistrictData.data?.totals?.totalMembership ?? 0
        const avgClubSize =
          ranking.activeClubs > 0 ? totalMembership / ranking.activeClubs : 0
        districtAvgClubSizes.set(ranking.districtId, avgClubSize)

        // Upsert into history store. A summary older than the stored one
        // for this PY is dropped (ADR-015 P4, #1764).
        const accepted = historyStore.upsertYearSummary(ranking.districtId, {
          programYear,
          distinguishedTier:
            distinguishedDistrict[ranking.districtId]?.currentTier ??
            'NotDistinguished',
          avgClubSize,
          totalMembership,
          activeClubs: ranking.activeClubs,
          snapshotDate,
        })
        if (!accepted) keptNewerSummary.push(ranking.districtId)
      } catch {
        // Skip districts with unreadable snapshots
      }
    }
    if (keptNewerSummary.length > 0) {
      this.logger.warn(
        'Awards history kept a newer summary; this date did not overwrite it',
        { snapshotDate, programYear, districts: keptNewerSummary.length }
      )
    }

    // ── Save history store (#333) ──
    await historyStore.save(this.cacheDir)

    // ── Club Strength Award (#333) ──
    const clubStrengthCalculator = new ClubStrengthAwardCalculator()
    const clubStrengthInputs = rankings.rankings.map(r => ({
      districtId: r.districtId,
      districtName: r.districtName,
      region: r.region,
      currentAvgClubSize: districtAvgClubSizes.get(r.districtId) ?? 0,
      priorYearAvgClubSize:
        historyStore.getYearSummary(r.districtId, priorProgramYear)
          ?.avgClubSize ?? null,
    }))
    const clubStrengthAward =
      clubStrengthCalculator.calculate(clubStrengthInputs)

    // ── Leadership Excellence Award (#333) ──
    const leadershipCalculator = new LeadershipExcellenceCalculator()
    const leadershipInputs = rankings.rankings.map(r => ({
      districtId: r.districtId,
      districtName: r.districtName,
      region: r.region,
      yearEndTiers: historyStore
        .getCompletedYearTiers(r.districtId, programYear)
        .map(t => ({
          programYear: t.programYear,
          tier: t.tier as
            | 'NotDistinguished'
            | 'Distinguished'
            | 'Select'
            | 'Presidents'
            | 'Smedley',
        })),
      // The award year counts toward its own streak once its close is in;
      // before that the calculator reports on track (#1609).
      currentYear: {
        programYear,
        tier:
          distinguishedDistrict[r.districtId]?.currentTier ??
          'NotDistinguished',
        final: isYearEndClose,
      },
    }))
    const leadershipExcellenceAward =
      leadershipCalculator.calculate(leadershipInputs)

    // ── Officer Awards (#333) ──
    const officerCalculator = new OfficerAwardsCalculator()
    const officerAwards = officerCalculator.calculate(
      rankings.rankings,
      programYear
    )

    // ── Write payload ─��
    const awardsPath = path.join(snapshotDir, 'competitive-awards.json')
    await fs.mkdir(snapshotDir, { recursive: true })

    // Payment breakdown per district (#327)
    const paymentBreakdown: Record<
      string,
      {
        newPayments: number
        aprilPayments: number
        octoberPayments: number
        latePayments: number
        charterPayments: number
        totalPayments: number
      }
    > = {}
    for (const r of rankings.rankings) {
      paymentBreakdown[r.districtId] = {
        newPayments: r.newPayments ?? 0,
        aprilPayments: r.aprilPayments ?? 0,
        octoberPayments: r.octoberPayments ?? 0,
        latePayments: r.latePayments ?? 0,
        charterPayments: r.charterPayments ?? 0,
        totalPayments: r.totalPayments,
      }
    }

    const payload = {
      metadata: {
        snapshotId: snapshotDate,
        calculatedAt: new Date().toISOString(),
        totalDistricts: rankings.rankings.length,
      },
      ...standings,
      distinguishedDistrict,
      clubStrengthAward,
      leadershipExcellenceAward,
      officerAwards,
      paymentBreakdown,
    }

    const content = JSON.stringify(payload, null, 2)
    const tempPath = `${awardsPath}.tmp.${Date.now()}`
    await fs.writeFile(tempPath, content, 'utf-8')
    await fs.rename(tempPath, awardsPath)

    this.logger.info('All district awards written', {
      snapshotDate,
      path: awardsPath,
      totalDistricts: rankings.rankings.length,
      clubStrengthQualifying: clubStrengthAward.qualifyingDistricts.length,
      leadershipExcellenceQualifying:
        leadershipExcellenceAward.qualifyingDistricts.length,
    })

    return awardsPath
  }

  /**
   * Transform all available districts for a date
   *
   * Requirements:
   * - 2.2: Use the same DataTransformationService logic as the Backend
   * - 2.3: Store snapshots in CACHE_DIR/snapshots/{date}/
   * - 2.4: Write district JSON files, metadata.json, and manifest.json
   * - 2.2 (closing period): WHEN `isClosingPeriod` is true THEN write snapshot to lastDayOfDataMonth
   * - 4.2: WHEN the new data has a strictly newer collection date THEN overwrite the existing snapshot
   * - 4.3: WHEN the new data has an equal or older collection date THEN skip the update
   * - 5.1: WHEN a closing period is detected THEN do NOT create a snapshot dated in the new month
   * - 5.2: WHEN transforming closing period data THEN only create a snapshot for the last day of the data month
   */
  async transform(
    options: TransformOperationOptions
  ): Promise<TransformOperationResult> {
    const startTime = Date.now()
    const { date, districts: requestedDistricts, force, verbose } = options

    if (verbose) {
      this.logger.info('Starting transform operation', {
        date,
        requestedDistricts,
        force,
      })
    }

    // Step 1: Read cache metadata to detect closing periods (Requirement 1.1)
    // Fails CLOSED (#1129): a date whose closing-period status no authority
    // (metadata.json, CSV footer, registry) can decide is refused, never
    // published under its raw date.
    let cacheMetadata: CacheMetadata | null
    try {
      cacheMetadata = await this.readCacheMetadata(date)
    } catch (error) {
      if (error instanceof ClosingPeriodUndecidedError) {
        this.logger.error(
          'Refusing to publish: closing-period status undecided',
          { date, error: error.message }
        )
        return {
          success: false,
          date,
          districtsProcessed: [],
          districtsSucceeded: [],
          districtsFailed: [],
          districtsSkipped: [],
          snapshotLocations: [],
          errors: [
            {
              districtId: 'all-districts',
              error: error.message,
              timestamp: new Date().toISOString(),
            },
          ],
          duration_ms: Date.now() - startTime,
        }
      }
      throw error
    }

    // Step 2: Determine the correct snapshot date based on closing period detection
    // (Requirements 2.1, 2.2, 2.3, 2.4, 5.1, 5.2)
    const closingPeriodInfo = this.determineSnapshotDate(date, cacheMetadata)
    const snapshotDate = closingPeriodInfo.snapshotDate

    if (closingPeriodInfo.isClosingPeriod) {
      this.logger.info('Closing period detected', {
        requestedDate: date,
        dataMonth: closingPeriodInfo.dataMonth,
        snapshotDate: closingPeriodInfo.snapshotDate,
        collectionDate: closingPeriodInfo.collectionDate,
      })
    }

    // Step 3: For closing periods, check if we should update the existing snapshot
    // (Requirements 4.1, 4.2, 4.3, 4.4)
    if (closingPeriodInfo.isClosingPeriod && !force) {
      const shouldUpdate = await this.shouldUpdateSnapshot(
        snapshotDate,
        closingPeriodInfo.collectionDate
      )

      if (!shouldUpdate) {
        this.logger.info(
          'Skipping transform: existing snapshot is newer or equal',
          {
            snapshotDate,
            collectionDate: closingPeriodInfo.collectionDate,
          }
        )

        return {
          success: true,
          date: snapshotDate,
          districtsProcessed: [],
          districtsSucceeded: [],
          districtsFailed: [],
          districtsSkipped: [],
          snapshotLocations: [],
          errors: [],
          duration_ms: Date.now() - startTime,
        }
      }
    }

    // Step 3b (#1608): pre-close data never replaces a closing snapshot —
    // not even under --force. The 2026-09-10 rebuild of 2026-06-30 from its
    // in-month raw overwrote the June close this way; the close is strictly
    // more authoritative for a month-end than any in-month view of it.
    if (!closingPeriodInfo.isClosingPeriod) {
      const closingCollectionDate =
        await this.readClosingCollectionDate(snapshotDate)
      if (closingCollectionDate !== null) {
        this.logger.warn(
          'Skipping transform: snapshot holds closing-period data and the input is pre-close',
          { snapshotDate, sourceDate: date, closingCollectionDate, force }
        )
        return {
          success: true,
          date: snapshotDate,
          districtsProcessed: [],
          districtsSucceeded: [],
          districtsFailed: [],
          districtsSkipped: [],
          snapshotLocations: [],
          errors: [],
          duration_ms: Date.now() - startTime,
        }
      }
    }

    // Discover the date's districts if not specified (#1766): its own
    // all-districts CSV names them, so a stale raw directory is ignored.
    let districtsToTransform: string[]
    if (requestedDistricts && requestedDistricts.length > 0) {
      districtsToTransform = requestedDistricts
    } else {
      districtsToTransform = await this.discoverDistrictsForDate(date)
    }

    if (districtsToTransform.length === 0) {
      this.logger.warn('No districts found to transform', { date })
      return {
        success: false,
        date: snapshotDate,
        districtsProcessed: [],
        districtsSucceeded: [],
        districtsFailed: [],
        districtsSkipped: [],
        snapshotLocations: [],
        errors: [
          {
            districtId: 'N/A',
            error: `No raw CSV data found for date ${date}`,
            timestamp: new Date().toISOString(),
          },
        ],
        duration_ms: Date.now() - startTime,
      }
    }

    // Transform each district - read from source date, write to snapshot date
    const results: DistrictTransformResult[] = []
    const errors: Array<{
      districtId: string
      error: string
      timestamp: string
    }> = []
    const snapshotLocations: string[] = []
    const successfulDistricts: string[] = []

    for (const districtId of districtsToTransform) {
      // Transform district: read from 'date', write to 'snapshotDate'
      const result = await this.transformDistrictToDate(
        date,
        snapshotDate,
        districtId,
        { force }
      )
      results.push(result)

      if (result.success) {
        if (!result.skipped) {
          successfulDistricts.push(districtId)
          if (result.snapshotPath) {
            snapshotLocations.push(result.snapshotPath)
          }
        }
      } else if (result.error) {
        errors.push({
          districtId,
          error: result.error,
          timestamp: new Date().toISOString(),
        })
      }
    }

    // Date-level artifacts (metadata, manifest, rankings, awards) describe the
    // date's whole district set, not this run's districts (#1756, ADR-015
    // P3). A subset run writes them only when the other districts' inputs
    // were hydrated onto disk; otherwise they are refused, never defaulted.
    // A source gap this run recorded (#1671) counts as a failure here: the
    // district is accounted for, reported in metadata/manifest as failed with
    // its reason, and never as a 0-club success (#2035). A district with no
    // input and nothing recorded is still a shortfall.
    const gapResults = results.filter(r => r.success && r.gap)
    const gapDistrictIds = gapResults.map(r => r.districtId)
    const failedDistrictIds = [
      ...results.filter(r => !r.success).map(r => r.districtId),
      ...gapDistrictIds,
    ]
    const dateSet = await this.dateLevelDistrictSet(date)
    const shortfall = await this.dateLevelShortfall(
      date,
      snapshotDate,
      dateSet,
      failedDistrictIds
    )
    // Rankings and awards are written only after metadata and manifest, so a
    // short roster refuses all four.
    const refused = [
      ...(shortfall.roster.length > 0
        ? ['metadata.json', 'manifest.json']
        : []),
      ...(shortfall.roster.length > 0 || shortfall.rankings.length > 0
        ? ['all-districts-rankings.json', 'competitive-awards.json']
        : []),
    ]
    if (refused.length > 0) {
      const missing = [...new Set([...shortfall.roster, ...shortfall.rankings])]
      const message = dateLevelRefusal(
        refused.join(', '),
        snapshotDate,
        dateSet.length,
        missing
      )
      this.logger.error(message, { date, snapshotDate, ...shortfall })
      errors.push({
        districtId: DATE_LEVEL_ERROR_ID,
        error: message,
        timestamp: new Date().toISOString(),
      })
    }

    // Collect manifest entries for all district files (including previously
    // existing ones, e.g. hydrated from staging) across the date's set.
    const districtEntries: DistrictManifestEntry[] = []
    const allSuccessfulDistricts: string[] = []

    for (const districtId of [
      ...new Set([...dateSet, ...districtsToTransform]),
    ]) {
      if (gapDistrictIds.includes(districtId)) continue
      const entry = await this.getDistrictManifestEntry(
        snapshotDate,
        districtId
      )
      if (entry) {
        districtEntries.push(entry)
        allSuccessfulDistricts.push(districtId)
      }
    }

    // Write metadata and manifest if we have any successful districts
    if (shortfall.roster.length === 0 && allSuccessfulDistricts.length > 0) {
      try {
        // Collect error messages for metadata
        const errorMessages = [
          ...errors.map(e => `${e.districtId}: ${e.error}`),
          ...gapResults.map(r => `${r.districtId}: ${r.error}`),
        ]
        const processingDuration = Date.now() - startTime

        // Pass closing period info to writeMetadata for Task 7.2
        await this.writeMetadata(
          snapshotDate,
          allSuccessfulDistricts,
          failedDistrictIds,
          errorMessages,
          processingDuration,
          closingPeriodInfo
        )
        await this.writeManifest(
          snapshotDate,
          districtEntries,
          failedDistrictIds
        )

        // Add metadata and manifest to snapshot locations
        const snapshotDir = this.getSnapshotDir(snapshotDate)
        snapshotLocations.push(path.join(snapshotDir, 'metadata.json'))
        snapshotLocations.push(path.join(snapshotDir, 'manifest.json'))

        // Calculate and write all-districts rankings (Requirement 2.4)
        // Read rankings from source date, write to snapshot date
        // Refused above when a district's raw is missing (#1756).
        try {
          const calculated =
            shortfall.rankings.length === 0
              ? await this.calculateAllDistrictsRankings(date, snapshotDate)
              : null
          const rankings = calculated?.rankings ?? null
          if (calculated && rankings) {
            const rankingsPath = await this.writeAllDistrictsRankingsToDate(
              snapshotDate,
              rankings
            )
            snapshotLocations.push(rankingsPath)

            // The clubs behind each suspendedClubs count (#1953). A date-level
            // artifact, so it is written (or refused) with the rankings.
            if (calculated.suspendedClubs) {
              snapshotLocations.push(
                await this.writeSuspendedClubsToDate(
                  snapshotDate,
                  calculated.suspendedClubs
                )
              )
            }

            // Calculate and write competitive awards standings (#330)
            try {
              // The June close (collected in July) is the year-end (#1609).
              const isYearEndClose =
                closingPeriodInfo.isClosingPeriod &&
                closingPeriodInfo.dataMonth.endsWith('-06')
              const competitiveAwardsPath =
                await this.writeCompetitiveAwardsToDate(
                  snapshotDate,
                  rankings,
                  isYearEndClose
                )
              snapshotLocations.push(competitiveAwardsPath)
            } catch (awardsError) {
              const msg =
                awardsError instanceof Error ? awardsError.message : 'Unknown'
              this.logger.error(
                'Failed to calculate/write competitive awards',
                { date, error: msg }
              )
            }
          } else if (shortfall.rankings.length === 0) {
            this.logger.warn(
              'Could not calculate all-districts rankings (no CSV data)',
              { date }
            )
          }
        } catch (rankingsError) {
          const rankingsErrorMessage =
            rankingsError instanceof Error
              ? rankingsError.message
              : 'Unknown error'
          this.logger.error(
            'Failed to calculate/write all-districts rankings',
            {
              date,
              error: rankingsErrorMessage,
            }
          )
          // Don't fail the entire transform for rankings failure
          errors.push({
            districtId: 'all-districts-rankings',
            error: `Failed to calculate rankings: ${rankingsErrorMessage}`,
            timestamp: new Date().toISOString(),
          })
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown error'
        this.logger.error('Failed to write metadata/manifest', {
          date,
          error: errorMessage,
        })
        errors.push({
          districtId: 'N/A',
          error: `Failed to write metadata/manifest: ${errorMessage}`,
          timestamp: new Date().toISOString(),
        })
      }
    }

    // Calculate result statistics
    const districtsProcessed = districtsToTransform
    const districtsSucceeded = results
      .filter(r => r.success && !r.skipped)
      .map(r => r.districtId)
    const districtsFailed = results
      .filter(r => !r.success)
      .map(r => r.districtId)
    const districtsSkipped = results
      .filter(r => r.success && r.skipped)
      .map(r => r.districtId)

    const success = districtsFailed.length === 0 && errors.length === 0

    // Write snapshot pointer only for fully successful transforms (Requirements 1.1, 1.2)
    if (success) {
      try {
        await this.writeSnapshotPointer(snapshotDate)
      } catch (pointerError: unknown) {
        // Pointer is an optimization, not critical — log and continue
        this.logger.error('Failed to write snapshot pointer', {
          snapshotDate,
          error:
            pointerError instanceof Error
              ? pointerError.message
              : 'Unknown error',
        })
      }
    }

    if (verbose) {
      this.logger.info('Transform operation completed', {
        date,
        snapshotDate,
        success,
        processed: districtsProcessed.length,
        succeeded: districtsSucceeded.length,
        failed: districtsFailed.length,
        skipped: districtsSkipped.length,
        isClosingPeriod: closingPeriodInfo.isClosingPeriod,
      })
    }

    return {
      success,
      date: snapshotDate,
      districtsProcessed,
      districtsSucceeded,
      districtsFailed,
      districtsSkipped,
      snapshotLocations,
      errors,
      duration_ms: Date.now() - startTime,
    }
  }
}
