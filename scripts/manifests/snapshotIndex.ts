/**
 * config/district-snapshot-index.json builders (#309, #1279, #1428; moved
 * out of inline `node -e` by #1743, plan P3-3).
 *
 * Two paths, as in the workflow's "Update district-snapshot-index" step:
 * - snapshotIndexFromListing: rebuild/prune/rescrape regenerate the index
 *   from a `gcloud storage ls snapshots/* /district_*.json` listing, so it
 *   lists only dates whose district files still exist;
 * - mergeSnapshotIndexAndRankings: daily adds today's snapshot date to the
 *   existing index for each scraped district (mergeSnapshotIndex), then drops
 *   dates a district is not ranked on (#3322).
 *
 * Ported verbatim; __tests__/goldenParity.test.ts pins the bytes against the
 * original inline code.
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalDistrictId } from '../../packages/analytics-core/src/rollup/globalRollup.js'

export interface BuiltIndex {
  json: string
  /** The summary line the inline script printed. */
  summary: string
}

type Districts = Record<string, string[]>

/**
 * `district_(\w+)` also matches an underscore, so without the
 * /^[A-Z0-9]+$/i guard the district_61_reports.json sidecar enters the index
 * as a phantom district "61_reports" (#1428). Same rule as
 * DISTRICT_SNAPSHOT_OBJECT_PATTERN in shared-contracts'
 * src/naming/snapshotFileNames.ts. Do not drop the guard.
 */
const DISTRICT_OBJECT = /snapshots\/(\d{4}-\d{2}-\d{2})\/district_(\w+)\.json$/
const DISTRICT_ID = /^[A-Z0-9]+$/i
const SNAPSHOT_DATE = /snapshots\/(\d{4}-\d{2}-\d{2})\//

/**
 * `rankedByDate` maps a date to the district ids its
 * all-districts-rankings.json names. A file for a district outside that set
 * (2026-06-30's district_201..231, #2439) is left out of the index, matched
 * on the canonical id so 2 never matches 20 or 201. A date with no entry,
 * or an empty one, keeps every file. Pinned by manifestEdges.test.ts (#3322).
 */
export function snapshotIndexFromListing(
  listingText: string,
  generatedAt: string,
  rankedByDate: Readonly<Record<string, readonly string[]>> = {}
): BuiltIndex {
  const lines = listingText.trim().split('\n').filter(Boolean)
  const index: Districts = {}
  const scopes = new Map(
    Object.entries(rankedByDate)
      .filter(([, ids]) => ids.length > 0)
      .map(([date, ids]) => [date, new Set(ids.map(canonicalDistrictId))])
  )
  for (const line of lines) {
    const match = line.match(DISTRICT_OBJECT)
    if (match && match[1] && match[2] && DISTRICT_ID.test(match[2])) {
      const [, date, id] = match
      const scope = scopes.get(date)
      if (scope && !scope.has(canonicalDistrictId(id))) continue
      if (!index[id]) index[id] = []
      if (!index[id].includes(date)) index[id].push(date)
    }
  }
  for (const id of Object.keys(index)) index[id].sort()
  const dates = [
    ...new Set(lines.map(l => l.match(SNAPSHOT_DATE)?.[1]).filter(Boolean)),
  ]
  const out = { generatedAt, districts: index }
  return {
    json: JSON.stringify(out, null, 2),
    summary:
      'Generated snapshot index: ' +
      Object.keys(index).length +
      ' districts, ' +
      dates.length +
      ' dates',
  }
}

/**
 * The --from-listing build. A missing or empty rankings dir, or a date with
 * no rankings file, is unscoped, byte-equal to a build without the dir, so a
 * missing pull never drops every district (rankedByDate.test.ts). `mode` is
 * what the run logs; the #2439 cleanup needs a run that says "scoped".
 */
export function snapshotIndexFromListingAndRankings(
  listingText: string,
  generatedAt: string,
  rankingsDir: string | undefined
): BuiltIndex & { mode: string } {
  const ranked =
    rankingsDir && existsSync(rankingsDir)
      ? rankedByDateFromDir(rankingsDir)
      : {}
  const scopedDates = Object.values(ranked).filter(ids => ids.length > 0)
  return {
    ...snapshotIndexFromListing(listingText, generatedAt, ranked),
    mode:
      scopedDates.length > 0
        ? `scoped (${scopedDates.length} dates with rankings)`
        : 'unscoped (no rankings)',
  }
}

/**
 * Merge `date` into the existing index for every id in the comma-separated
 * `districtList`. Accepts the legacy flat format (`{ "61": [...] }`) and
 * always writes the nested one. Uses the snapshot date after the
 * closing-period remap, not the raw scrape date (#309) — the caller passes it.
 */
export function mergeSnapshotIndex(
  existingText: string,
  date: string,
  districtList: string,
  generatedAt: string
): BuiltIndex {
  const raw = JSON.parse(existingText)
  // Normalize: old flat format → new nested format
  const districts: Districts =
    raw.districts &&
    typeof raw.districts === 'object' &&
    !Array.isArray(raw.districts)
      ? raw.districts
      : raw
  for (const id of districtList.split(',').map(d => d.trim())) {
    const dateSet = new Set(districts[id] || [])
    dateSet.add(date)
    districts[id] = [...dateSet].sort()
  }
  // Always write new nested format
  const out = { generatedAt, districts }
  return {
    json: JSON.stringify(out, null, 2),
    summary:
      'Updated index for ' +
      Object.keys(districts).length +
      ' districts with date ' +
      date,
  }
}

/**
 * The daily --merge build. The merge only ever adds, so the 2026-06-30
 * entries for districts 201-231 (#2439) outlive a cleanup. With a rankings
 * dir it also drops, from every district's dates, a date whose rankings do
 * not name that district, and a district left with no dates. A missing or
 * empty dir is the plain merge. Pinned by rankedByDate.test.ts.
 */
export function mergeSnapshotIndexAndRankings(
  existingText: string,
  date: string,
  districtList: string,
  generatedAt: string,
  rankingsDir: string | undefined
): BuiltIndex & { mode: string } {
  const merged = mergeSnapshotIndex(
    existingText,
    date,
    districtList,
    generatedAt
  )
  const ranked =
    rankingsDir && existsSync(rankingsDir)
      ? rankedByDateFromDir(rankingsDir)
      : {}
  const scopes = new Map(
    Object.entries(ranked)
      .filter(([, ids]) => ids.length > 0)
      .map(([d, ids]) => [d, new Set(ids.map(canonicalDistrictId))])
  )
  if (scopes.size === 0) return { ...merged, mode: 'unscoped (no rankings)' }

  const parsed = JSON.parse(merged.json) as {
    generatedAt: string
    districts: Districts
  }
  for (const [id, dates] of Object.entries(parsed.districts)) {
    const kept = dates.filter(
      d => scopes.get(d)?.has(canonicalDistrictId(id)) ?? true
    )
    if (kept.length === 0) delete parsed.districts[id]
    else parsed.districts[id] = kept
  }
  return {
    json: JSON.stringify(parsed, null, 2),
    summary:
      'Updated index for ' +
      Object.keys(parsed.districts).length +
      ' districts with date ' +
      date,
    mode: `scoped (${scopes.size} dates with rankings)`,
  }
}

/**
 * Read `<dir>/<YYYY-MM-DD>/all-districts-rankings.json`, or the flat
 * `<dir>/<YYYY-MM-DD>.json` that pull-rank-history.ts writes, into date →
 * ranked district ids, for snapshotIndexFromListing. A folder with no
 * rankings file is skipped, so its date keeps every file. A file that cannot
 * be parsed throws: an unreadable scope must not quietly re-admit unranked
 * districts (rankedByDate.test.ts).
 */
export function rankedByDateFromDir(
  dir: string
): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {}
  for (const entry of readdirSync(dir).sort()) {
    const dated = /^(\d{4}-\d{2}-\d{2})(\.json)?$/.exec(entry)
    if (!dated?.[1]) continue
    const date = dated[1]
    const file = dated[2]
      ? join(dir, entry)
      : join(dir, entry, 'all-districts-rankings.json')
    if (!existsSync(file)) continue
    const parsed = JSON.parse(readFileSync(file, 'utf-8')) as {
      rankings?: Array<{ districtId?: unknown } | null>
    }
    out[date] = (parsed.rankings ?? [])
      .map(r => r?.districtId)
      .filter((id): id is string => typeof id === 'string')
  }
  return out
}
