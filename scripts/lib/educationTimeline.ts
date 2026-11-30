/**
 * Education timeline fold (#2591, epic #2590).
 *
 * Turns the education rollup's per-date folds into the cumulative series the
 * Education page chart steps through (`derived/education-timeline/<PY>.json`,
 * contract: shared-contracts education-timeline.schema). It does not count
 * awards itself: every point is read off a `rollUpEducationProgramYear`
 * result for that date (the same fold that feeds the KPI tiles), so the
 * chart's last point equals the tiles by construction, and a district that
 * the rollup calls not-available has no point (absent, never zero).
 *
 * Incremental: `upsertTimelineDate` adds or replaces ONE date in an existing
 * timeline. The daily run folds only the day it just rolled up; the backfill
 * folds a date at a time. Neither scans a program year's history.
 *
 * Lesson 153: counts only. Nothing here reads a club, member or name.
 */

import {
  EDUCATION_TIMELINE_VERSION,
  educationTimelineEntityFile,
  educationTimelinePrefix,
  ledgerRecordsThroughMonth,
  type DistrictRegionHistory,
  type DistrictReportsDataset,
  type EducationAwardsBlock,
  type EducationLedgerHistoryFile,
  type EducationRollupIndex,
  type EducationRollupProgramYear,
  type EducationTimelineAggregatePoint,
  type EducationTimelineEntity,
  type EducationTimelineGhostPoint,
  type EducationTimelinePoint,
} from '@taverns-red/shared-contracts'
import { isDeepStrictEqual } from 'node:util'
import { rollUpEducationProgramYear } from './educationRollup.js'
import { programYearForSnapshotDate } from './ceoReportSnapshotDates.js'

/**
 * The previous year's cumulative totals, per entity. Published split into
 * each entity's own file (`prior` of the entity file).
 */
export interface GhostSet {
  programYear: string
  source: 'timeline' | 'ledger-history'
  grain: 'day' | 'month'
  world: EducationTimelineGhostPoint[]
  /** `null`: the prior PY had no region membership. */
  regions: Record<string, EducationTimelineGhostPoint[]> | null
  districts: Record<string, EducationTimelineGhostPoint[]>
}

/**
 * A program year's whole timeline, in memory: the working shape the fold
 * upserts into. It is never published as one object; `splitTimeline` turns it
 * into one file per entity and `joinTimeline` reads those files back.
 */
export interface EducationTimeline {
  programYear: string
  /** The newest date with a point: the last of `dates`. */
  asOf: string
  /** Every date with a world point, ascending. */
  dates: string[]
  world: EducationTimelineAggregatePoint[]
  regions: Record<string, EducationTimelineAggregatePoint[]> | null
  districts: Record<string, EducationTimelinePoint[]>
  prior: GhostSet | null
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

function sortedRecord<T>(rec: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {}
  for (const k of Object.keys(rec).sort(byString)) out[k] = rec[k] as T
  return out
}

/** Fold one date's reports exactly as the rollup does (no district list). */
export function foldReportsDate(args: {
  programYear: string
  date: string
  reports: readonly DistrictReportsDataset[]
  regionHistory: DistrictRegionHistory | null
}): EducationRollupProgramYear {
  return rollUpEducationProgramYear({
    programYear: args.programYear,
    source: 'reports',
    sourceDate: args.date,
    ledgerFiles: [],
    reports: args.reports,
    districtIds: [],
    regionHistory: args.regionHistory,
  })
}

/** One rollup block, reduced to what the chart stacks. */
function pointOf(
  date: string,
  block: EducationAwardsBlock
): EducationTimelinePoint {
  const levels: [number, number, number, number, number] = [0, 0, 0, 0, 0]
  const byPath: Record<string, number> = {}
  for (const [path, cells] of Object.entries(block.pathwaysMatrix)) {
    let n = 0
    cells.forEach((c, i) => {
      levels[i] = (levels[i] as number) + c
      n += c
    })
    if (n > 0) byPath[path] = n
  }
  return {
    date,
    levels,
    dtm: block.totals.dtm,
    legacy: block.totals.legacy,
    other: block.totals.other,
    byPath: sortedRecord(byPath),
  }
}

/** An aggregate's point for `date`; null when no district is available. */
function aggregatePoint(
  date: string,
  a: EducationRollupProgramYear['world']
): EducationTimelineAggregatePoint | null {
  return a.districtsAvailable.length === 0
    ? null
    : { ...pointOf(date, a), districts: a.districtsAvailable.length }
}

const awardsOf = (p: EducationTimelinePoint): number =>
  p.levels.reduce((a, b) => a + b, 0) + p.dtm + p.legacy + p.other

type Series<P extends { date: string }> = Record<string, P[]>

/** `series` without `date`, then with `add` (kept ascending). */
function replaceDate<P extends { date: string }>(
  series: Series<P>,
  date: string,
  add: Record<string, P>
): Series<P> {
  const out: Series<P> = {}
  const keys = new Set([...Object.keys(series), ...Object.keys(add)])
  for (const k of keys) {
    const kept = (series[k] ?? []).filter(p => p.date !== date)
    const added = add[k]
    const next = added ? [...kept, added] : kept
    if (next.length > 0) out[k] = next.sort((a, b) => byString(a.date, b.date))
  }
  return sortedRecord(out)
}

/**
 * Add or replace `date` in `existing` from that date's rollup. Pure: the
 * series of every other date are untouched. A district (or region) absent
 * from the rollup that date has no point that date, even if an earlier fold
 * of the same date had one. Keeps the existing prior-year ghost.
 */
export function upsertTimelineDate(
  existing: EducationTimeline | null,
  programYear: string,
  date: string,
  rollup: EducationRollupProgramYear
): EducationTimeline {
  if (programYearForSnapshotDate(date) !== programYear) {
    throw new Error(
      `${date} is not in program year ${programYear}; a timeline holds one program year`
    )
  }
  if (existing && existing.programYear !== programYear) {
    throw new Error(
      `existing timeline is ${existing.programYear}, not ${programYear}`
    )
  }

  const districts: Record<string, EducationTimelinePoint> = {}
  for (const [id, d] of Object.entries(rollup.districts)) {
    if (d.status === 'available') districts[id] = pointOf(date, d.awards)
  }
  const regionAdd: Record<string, EducationTimelineAggregatePoint> = {}
  for (const [region, agg] of Object.entries(rollup.regions ?? {})) {
    const p = aggregatePoint(date, agg)
    if (p) regionAdd[region] = p
  }
  const worldPoint = aggregatePoint(date, rollup.world)

  const world = (existing?.world ?? []).filter(p => p.date !== date)
  if (worldPoint) world.push(worldPoint)
  world.sort((a, b) => byString(a.date, b.date))

  const regionsOut =
    rollup.regions === null && existing?.regions == null
      ? null
      : replaceDate(existing?.regions ?? {}, date, regionAdd)
  const districtsOut = replaceDate(existing?.districts ?? {}, date, districts)

  const dates = [...new Set(world.map(p => p.date))].sort(byString)
  if (dates.length === 0) {
    throw new Error(`no district has education awards on ${date}`)
  }
  return {
    programYear,
    asOf: dates[dates.length - 1] as string,
    dates,
    world,
    regions: regionsOut,
    districts: districtsOut,
    prior: existing?.prior ?? null,
  }
}

export function withPrior(
  t: EducationTimeline,
  prior: GhostSet | null
): EducationTimeline {
  return { ...t, prior }
}

type GhostSeries = Record<string, EducationTimelineGhostPoint[]>

function pushGhost(
  into: GhostSeries,
  key: string,
  at: string,
  total: number
): void {
  ;(into[key] ??= []).push({ at, total })
}

/** The previous year's ghost, read from that year's own timeline. */
export function ghostFromTimeline(prior: EducationTimeline): GhostSet {
  const world: EducationTimelineGhostPoint[] = prior.world.map(p => ({
    at: p.date,
    total: awardsOf(p),
  }))
  const regions: GhostSeries | null = prior.regions === null ? null : {}
  for (const [k, ps] of Object.entries(prior.regions ?? {})) {
    for (const p of ps)
      pushGhost(regions as GhostSeries, k, p.date, awardsOf(p))
  }
  const districts: GhostSeries = {}
  for (const [k, ps] of Object.entries(prior.districts)) {
    for (const p of ps) pushGhost(districts, k, p.date, awardsOf(p))
  }
  return {
    programYear: prior.programYear,
    source: 'timeline',
    grain: 'day',
    world,
    regions: regions && sortedRecord(regions),
    districts: sortedRecord(districts),
  }
}

/** Ledger ghost points from one fold per month, ascending by `at`. */
function ghostFromMonthFolds(
  programYear: string,
  folds: readonly { at: string; rollup: EducationRollupProgramYear }[]
): GhostSet | null {
  const world: EducationTimelineGhostPoint[] = []
  let regions: GhostSeries | null = null
  const districts: GhostSeries = {}
  for (const { at, rollup } of [...folds].sort((a, b) =>
    byString(a.at, b.at)
  )) {
    if (rollup.world.districtsAvailable.length > 0) {
      world.push({ at, total: rollup.world.totals.awards })
    }
    if (rollup.regions !== null) {
      regions ??= {}
      for (const [k, agg] of Object.entries(rollup.regions)) {
        if (agg.districtsAvailable.length > 0) {
          pushGhost(regions, k, at, agg.totals.awards)
        }
      }
    }
    for (const [id, d] of Object.entries(rollup.districts)) {
      if (d.status === 'available') {
        pushGhost(districts, id, at, d.awards.totals.awards)
      }
    }
  }
  if (world.length === 0) return null
  return {
    programYear,
    source: 'ledger-history',
    grain: 'month',
    world,
    regions: regions && sortedRecord(regions),
    districts: sortedRecord(districts),
  }
}

/** The program year's twelve months, July first, as YYYY-MM. */
function monthsOf(programYear: string): string[] {
  const y = Number(programYear.slice(0, 4))
  const m = (year: number, mo: number): string =>
    `${year}-${String(mo).padStart(2, '0')}`
  return [
    ...[7, 8, 9, 10, 11, 12].map(mo => m(y, mo)),
    ...[1, 2, 3, 4, 5, 6].map(mo => m(y + 1, mo)),
  ]
}

/**
 * The previous year's ghost from the education ledger history (staging
 * only): the month-end cumulative at each of the PY's twelve months. Month
 * grain, because the ledger's dates are month precision; the grain is
 * written into the data so the chart can say so.
 */
export function ghostFromLedger(
  programYear: string,
  files: readonly EducationLedgerHistoryFile[],
  regionHistory: DistrictRegionHistory | null
): GhostSet | null {
  const folds = monthsOf(programYear).map(month => ({
    at: month,
    rollup: rollUpEducationProgramYear({
      programYear,
      source: 'ledger-history',
      sourceDate: null,
      ledgerFiles: files.map(f => ({
        ...f,
        records: ledgerRecordsThroughMonth(f.records, month),
      })),
      reports: [],
      districtIds: [],
      regionHistory,
    }),
  }))
  return ghostFromMonthFolds(programYear, folds)
}

export function timelineIndexRow(
  t: EducationTimeline
): NonNullable<EducationRollupIndex['timelines']>[number] {
  return {
    programYear: t.programYear,
    prefix: educationTimelinePrefix(t.programYear),
    asOf: t.asOf,
    dates: t.dates.length,
    priorGrain: t.prior?.grain ?? null,
  }
}

/** A program year's published files, keyed by file name inside its prefix. */
export type TimelineFiles = ReadonlyMap<string, EducationTimelineEntity>

function entityFile(
  programYear: string,
  kind: 'world' | 'region' | 'district',
  id: string | null,
  points: EducationTimelineEntity['points'],
  ghost: GhostSet | null,
  ghostPoints: EducationTimelineGhostPoint[] | undefined
): EducationTimelineEntity {
  return {
    _format: {
      version: EDUCATION_TIMELINE_VERSION,
      type: 'education-timeline-entity',
    },
    programYear,
    entity: { kind, id },
    asOf: points[points.length - 1]?.date,
    points,
    prior:
      ghost && ghostPoints && ghostPoints.length > 0
        ? {
            programYear: ghost.programYear,
            source: ghost.source,
            grain: ghost.grain,
            points: ghostPoints,
          }
        : null,
  } as EducationTimelineEntity
}

/** One file per entity: the world, each region, each district. */
export function splitTimeline(
  t: EducationTimeline
): Map<string, EducationTimelineEntity> {
  const out = new Map<string, EducationTimelineEntity>()
  const add = (e: EducationTimelineEntity): void => {
    out.set(
      educationTimelineEntityFile(e.entity.kind, e.entity.id as string | null),
      e
    )
  }
  const g = t.prior
  add(entityFile(t.programYear, 'world', null, t.world, g, g?.world))
  for (const [id, pts] of Object.entries(t.regions ?? {})) {
    add(entityFile(t.programYear, 'region', id, pts, g, g?.regions?.[id]))
  }
  for (const [id, pts] of Object.entries(t.districts)) {
    add(entityFile(t.programYear, 'district', id, pts, g, g?.districts[id]))
  }
  return out
}

/** The inverse of `splitTimeline`; null when there is no world file. */
export function joinTimeline(files: TimelineFiles): EducationTimeline | null {
  const world = files.get('world.json')
  if (!world || world.entity.kind !== 'world') return null
  const regionEntries: [string, EducationTimelineAggregatePoint[]][] = []
  const districts: Record<string, EducationTimelinePoint[]> = {}
  let ghost: GhostSet | null = null
  const ghostSeries = (
    e: EducationTimelineEntity
  ): EducationTimelineGhostPoint[] | null => {
    if (!e.prior) return null
    ghost ??= {
      programYear: e.prior.programYear,
      source: e.prior.source,
      grain: e.prior.grain,
      world: [],
      regions: null,
      districts: {},
    }
    return e.prior.points
  }
  const worldGhost = ghostSeries(world)
  const regionGhosts: Record<string, EducationTimelineGhostPoint[]> = {}
  const districtGhosts: Record<string, EducationTimelineGhostPoint[]> = {}
  for (const name of [...files.keys()].sort(byString)) {
    const e = files.get(name) as EducationTimelineEntity
    if (e.entity.kind === 'region') {
      regionEntries.push([
        e.entity.id,
        e.points as EducationTimelineAggregatePoint[],
      ])
      const gp = ghostSeries(e)
      if (gp) regionGhosts[e.entity.id] = gp
    } else if (e.entity.kind === 'district') {
      districts[e.entity.id] = e.points as EducationTimelinePoint[]
      const gp = ghostSeries(e)
      if (gp) districtGhosts[e.entity.id] = gp
    }
  }
  const worldPoints = world.points as EducationTimelineAggregatePoint[]
  const prior = ghost as GhostSet | null
  if (prior) {
    prior.world = worldGhost ?? []
    prior.regions = regionEntries.length > 0 ? regionGhosts : null
    prior.districts = districtGhosts
  }
  return {
    programYear: world.programYear,
    asOf: world.asOf,
    dates: worldPoints.map(p => p.date),
    world: worldPoints,
    regions:
      regionEntries.length > 0 ? Object.fromEntries(regionEntries) : null,
    districts,
    prior,
  }
}

export interface TimelineUpdatePlan {
  /** Per program year, ONLY the entity files whose data changed. */
  written: {
    programYear: string
    files: Map<string, EducationTimelineEntity>
  }[]
  /** Every timeline named in the index (changed or not). */
  rows: NonNullable<EducationRollupIndex['timelines']>
  skipped: { programYear: string; reason: string }[]
  /**
   * Files of the current PY still without a ghost and with no prior-year file
   * of the same name among those read. The caller may fetch those names from
   * the prior year's prefix (if they exist there) and plan again.
   */
  needsPrior: string[]
  /**
   * Per program year, the stored entity files the fold left with no point
   * (#3320): the current year's, and an earlier year's refold (#3387). The
   * caller removes exactly these, or the next run reads the stale point
   * back. Enforced by educationTimeline.test.ts.
   */
  removed: { programYear: string; files: string[] }[]
  /**
   * Earlier program years whose rollup is newer than their stored timeline
   * (a late re-collection of a June 30 close, #3321), or at its asOf with
   * other world totals (#3367), but which were not read in full. The caller
   * reads each one's whole prefix and plans again. Enforced by the "#3321"
   * and "#3367" tests in educationTimeline.test.ts.
   */
  needsFull: string[]
  /**
   * Earlier program years read in full where some files could not be read
   * (#3399): those files are left as they are, and the reason says so. The
   * caller logs each one as an error.
   */
  blockedRefresh: { programYear: string; reason: string }[]
}

/** One entity's prior-year series, from that entity's own prior-year file. */
function ghostOfEntityFile(
  file: EducationTimelineEntity | undefined
): NonNullable<EducationTimelineEntity['prior']> | null {
  if (!file || file.points.length === 0) return null
  return {
    programYear: file.programYear,
    source: 'timeline',
    grain: 'day',
    points: (file.points as EducationTimelinePoint[]).map(p => ({
      at: p.date,
      total: awardsOf(p),
    })),
  }
}

type EntityPrior = NonNullable<EducationTimelineEntity['prior']>
type EntityFile = EducationTimelineEntity

/**
 * `file` with the ghost it copied from `from` copied again from `fromFiles`
 * (#3387). With no file of that name there, the entity has no point in
 * `from` any more, so its ghost goes; an unreadable one keeps its ghost.
 * A ledger ghost, or one from another year, stays as it is.
 */
function refreshGhost(
  file: EntityFile,
  from: string,
  fromFiles: TimelineFiles,
  unreadable: ReadonlySet<string>
): EntityFile {
  const name = educationTimelineEntityFile(
    file.entity.kind,
    file.entity.id as string | null
  )
  if (!timelineGhost(file, from) || unreadable.has(name)) return file
  return {
    ...file,
    prior: ghostOfEntityFile(fromFiles.get(name)),
  } as EntityFile
}

/** The ghost a file copied from `priorYear`'s own timeline, if it has one. */
function timelineGhost(
  file: EducationTimelineEntity,
  priorYear: string
): EntityPrior | null {
  return file.prior?.source === 'timeline' &&
    file.prior.programYear === priorYear
    ? file.prior
    : null
}

/**
 * Whether the rollup still names an entity, available or not: a district it
 * lists, a region one of those districts is in, the world.
 */
function rollupNames(
  r: EducationRollupProgramYear,
  entity: EducationTimelineEntity['entity']
): boolean {
  if (entity.kind === 'world') return true
  const ds = Object.entries(r.districts)
  return entity.kind === 'district'
    ? ds.some(([id]) => id === entity.id)
    : ds.some(([, d]) => d.region === entity.id)
}

/** An entity's total in the rollup's fold of `date`; null with no point. */
function rollupTotalOf(
  entity: EducationTimelineEntity['entity'],
  r: EducationRollupProgramYear,
  date: string
): number | null {
  if (entity.kind === 'district') {
    const d = r.districts[entity.id]
    return d?.status === 'available' ? awardsOf(pointOf(date, d.awards)) : null
  }
  const agg = entity.kind === 'world' ? r.world : r.regions?.[entity.id]
  const p = agg ? aggregatePoint(date, agg) : null
  return p ? awardsOf(p) : null
}

/**
 * The new-year files whose ghost disagrees with the prior year's rollup at
 * `date` (#3399). The new-year ghosts hold every entity's prior-year totals,
 * so this sees a district change the world total hides, and a file a partial
 * upload left behind, with no extra read. Only an entity the rollup has a
 * point for counts: a dropped one has nothing to compare, and its ghost goes
 * when the refold that dropped it runs (#3387).
 */
function ghostsBehind(
  files: TimelineFiles | undefined,
  r: EducationRollupProgramYear,
  date: string
): string[] {
  const out: string[] = []
  for (const [name, file] of files ?? []) {
    const ghost = timelineGhost(file, r.programYear)
    const want = ghost && rollupTotalOf(file.entity, r, date)
    if (want == null) continue
    if (ghost?.points.find(g => g.at === date)?.total !== want) out.push(name)
  }
  return out.sort(byString)
}

/**
 * The daily step (and the rollup rebuild): fold the CURRENT program year's
 * reports date into its per-entity files.
 *
 * - `existing`: the files the caller read, per program year. The current PY
 *   must be present (an empty map = its prefix was read and is empty, so seed
 *   it); a PY the caller did not consult is never seeded, because seeding
 *   over unread history would drop it. Other PYs may be present as a lone
 *   `world.json`, only to be named in the index.
 * - Only the current PY is written, and an earlier PY whose close was
 *   collected again (#3321, #3367); older ones come from the backfill.
 * - When the current PY's ghost no longer ends at the previous PY's last
 *   world point, its ghosts are copied again from the previous PY, read in
 *   full (#3367).
 * - Only files whose content changed are returned (the reporting districts,
 *   their regions, the world), so an unchanged entity is not rewritten.
 * - A new timeline takes its ghost from the previous year's files, if read.
 * - `blocked`: PYs whose stored files could not be read: left as they are.
 *   Their row in `previousRows` (the last published index) is carried
 *   forward; with none, they are not named.
 * - `unreadable`: the names of those files, per PY. An earlier PY read in
 *   full is folded over the files that could be read and never writes the
 *   others; a new-year ghost whose prior-year file is one of them takes the
 *   rollup's total for the refolded date (#3399).
 * - `held`: per PY, files whose removal the caller held back over the
 *   ceiling (#3433). Each is kept as it is stored, with its ghosts, and is
 *   never named in `removed`.
 */
export function planTimelineUpdates(
  rollups: readonly EducationRollupProgramYear[],
  existing: ReadonlyMap<string, TimelineFiles>,
  current: string,
  blocked: ReadonlySet<string> = new Set(),
  previousRows: NonNullable<EducationRollupIndex['timelines']> = [],
  full: ReadonlySet<string> = new Set(),
  unreadable: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  held: ReadonlyMap<string, ReadonlySet<string>> = new Map()
): TimelineUpdatePlan {
  // #3399: one bad file must not block a whole earlier PY read in full, or
  // the refresh never lands and the PY is read in full on every run. The
  // files named unreadable are never written. A blocked PY without names is
  // left alone, as before.
  const partial = (py: string): boolean => full.has(py) && unreadable.has(py)
  const usable = (py: string): boolean => !blocked.has(py) || partial(py)
  const unread = (py: string): ReadonlySet<string> =>
    unreadable.get(py) ?? new Set()
  // #3433: a stored file the fold no longer names stays when the rankings
  // still name its entity, or when its removal was held back over the
  // ceiling. Kept here, before any ghost or world decision, it is neither
  // removed nor read as gone.
  const kept = (
    py: string,
    r: EducationRollupProgramYear,
    name: string,
    file: EducationTimelineEntity
  ): boolean =>
    rollupNames(r, file.entity) || (held.get(py)?.has(name) ?? false)
  const priorYear = previousProgramYear(current)
  const bundles = new Map<string, EducationTimeline>()
  for (const [py, files] of existing) {
    if (!usable(py)) continue
    const b = joinTimeline(files)
    if (b) bundles.set(py, b)
  }
  const written: TimelineUpdatePlan['written'] = []
  const skipped: TimelineUpdatePlan['skipped'] = []
  const needsPrior: string[] = []
  const removed: TimelineUpdatePlan['removed'] = []

  // #3321: an earlier year's close collected after the new year began (a
  // June 30 close is collected in July) is folded into that year: a date
  // newer than its stored asOf, or the same date with other world totals
  // (#3367). Only over files read in full, since a partial read would
  // overwrite the unread entities' history. Enforced by the "#3321" and
  // "#3367" tests in educationTimeline.test.ts.
  const needsFull: string[] = []
  const refolded = new Map<string, Map<string, EducationTimelineEntity>>()
  // Earlier years whose rollup asks for a refold, read in full or not yet.
  const refolding = new Set<string>()
  // The new-year files whose ghost disagrees with the prior year's rollup,
  // and that rollup's date, once it is refolded (#3399).
  let behind: string[] = []
  let priorClose: { rollup: EducationRollupProgramYear; date: string } | null =
    null
  for (const r of rollups) {
    const py = r.programYear
    if (!(py < current) || r.source !== 'reports' || r.sourceDate === null) {
      continue
    }
    const stored = existing.get(py)
    const bundle = bundles.get(py)
    if (!usable(py) || !stored || !bundle) continue
    const point = aggregatePoint(r.sourceDate, r.world)
    const sameDate = r.sourceDate === bundle.asOf
    const recollected =
      sameDate &&
      point !== null &&
      !isDeepStrictEqual(point, bundle.world.at(-1))
    // #3399: the world point misses awards that move between districts, and
    // a new-year file a partial upload left with the old ghost. Enforced by
    // the "#3399" tests in educationTimeline.test.ts.
    // #3411: a blocked current year never runs the ghost refresh, so a
    // disagreeing ghost would ask for a full read on every run for nothing.
    const disagree =
      py === priorYear && sameDate && !blocked.has(current)
        ? ghostsBehind(existing.get(current), r, r.sourceDate)
        : []
    if (!(r.sourceDate > bundle.asOf) && !recollected && disagree.length === 0)
      continue
    // #3411: with no region rollups, the fold would drop every region's
    // point at this date. Refused before the full read, so a missing region
    // history doesn't read the year in full on every run either.
    if (r.regions === null) {
      skipped.push({
        programYear: py,
        reason: `its rollup has no region history for ${py}, so refolding ${r.sourceDate} would drop every region's point that date. Its files are kept as they are.`,
      })
      continue
    }
    if (py === priorYear) {
      behind = disagree
      priorClose = { rollup: r, date: r.sourceDate }
    }
    refolding.add(py)
    if (!full.has(py)) {
      needsFull.push(py)
      continue
    }
    try {
      const next = upsertTimelineDate(bundle, py, r.sourceDate, r)
      const files = splitTimeline(next)
      // Its history is not in `bundle`, so the fold's copy would drop it.
      for (const name of unread(py)) files.delete(name)
      // Review of #3427: an entity the rollup still names (a district the
      // rankings list, even with no reports file that date, or its region)
      // was not dropped, only missed by a partial re-collection. Its stored
      // file stays, so it is neither removed nor read as gone for a ghost.
      for (const [name, file] of stored) {
        if (!files.has(name) && kept(py, r, name, file)) files.set(name, file)
      }
      const changed = new Map<string, EducationTimelineEntity>()
      for (const [name, file] of files) {
        if (!isDeepStrictEqual(stored.get(name), file)) changed.set(name, file)
      }
      bundles.set(py, next)
      if (changed.size > 0) {
        written.push({ programYear: py, files: changed })
        refolded.set(py, files)
      }
      // #3387: a district the rankings no longer name, whose only point was
      // this date. Left in place, the next full read brings it back.
      const emptied = [...stored.keys()]
        .filter(name => !files.has(name) && !unread(py).has(name))
        .sort(byString)
      if (emptied.length > 0) removed.push({ programYear: py, files: emptied })
    } catch (err) {
      skipped.push({ programYear: py, reason: (err as Error).message })
    }
  }

  // #3387: the ghosts of the year after a refolded earlier year, whichever
  // year that is (the current year's are refreshed below). Also when that
  // year's world ghost no longer ends at the refolded year's last point,
  // so a run that stopped between the two uploads is caught next time.
  for (const py of [...bundles.keys()].sort(byString)) {
    const from = previousProgramYear(py)
    const bundle = bundles.get(py) as EducationTimeline
    const source = bundles.get(from)
    if (!(py < current) || !source) continue
    const ghostLast =
      bundle.prior?.source === 'timeline' && bundle.prior.programYear === from
        ? bundle.prior.world.at(-1)
        : undefined
    const sourceLast = source.world.at(-1)
    const behindWorld =
      ghostLast !== undefined &&
      sourceLast !== undefined &&
      (ghostLast.at !== sourceLast.date ||
        ghostLast.total !== awardsOf(sourceLast))
    if (!refolding.has(from) && !behindWorld) continue
    const fromFiles =
      refolded.get(from) ?? (full.has(from) ? existing.get(from) : undefined)
    const files =
      refolded.get(py) ?? (full.has(py) ? existing.get(py) : undefined)
    if (!fromFiles || !files) {
      if (!fromFiles) needsFull.push(from)
      if (!files) needsFull.push(py)
      continue
    }
    const stored = existing.get(py) ?? new Map()
    const next = new Map<string, EntityFile>()
    for (const [name, file] of files) {
      next.set(name, refreshGhost(file, from, fromFiles, unread(from)))
    }
    const changed = new Map<string, EntityFile>()
    for (const [name, file] of next) {
      if (!isDeepStrictEqual(stored.get(name), file)) changed.set(name, file)
    }
    const at = written.findIndex(w => w.programYear === py)
    if (at >= 0) written.splice(at, 1)
    if (changed.size > 0) written.push({ programYear: py, files: changed })
    bundles.set(py, joinTimeline(next) ?? bundle)
  }

  const rollup = rollups.find(
    r =>
      r.programYear === current &&
      r.source === 'reports' &&
      r.sourceDate !== null
  )
  if (rollup && !blocked.has(current)) {
    const stored = existing.get(current)
    if (!stored) {
      skipped.push({
        programYear: current,
        reason: `its stored files were not read, so it is not updated (seeding would drop history)`,
      })
    } else if (
      rollup.regions === null &&
      bundles.get(current)?.regions != null
    ) {
      // #3387: as for an earlier year (#3411), the fold would drop every
      // region's point at this date, leaving a gap no later run fills.
      skipped.push({
        programYear: current,
        reason: `its rollup has no region history for ${current}, so folding ${rollup.sourceDate} would drop every region's point that date. Its files are kept as they are.`,
      })
    } else {
      try {
        const next = upsertTimelineDate(
          bundles.get(current) ?? null,
          current,
          rollup.sourceDate as string,
          rollup
        )
        // State, not this run's events: a run that refolded the prior year
        // but skipped this fold, or stopped between the two uploads, leaves
        // a ghost that no later refold would fix (#3367). The ghost must end
        // where the prior year's world.json ends, and every file's ghost
        // must match the prior year's rollup (#3399); if not, copy them
        // again over a full read. Enforced by the "#3367" and "#3399" tests
        // in both test files.
        const ghostLast =
          next.prior?.source === 'timeline' &&
          next.prior.programYear === priorYear
            ? next.prior.world.at(-1)
            : undefined
        const priorLast = bundles.get(priorYear)?.world.at(-1)
        const stale =
          (ghostLast !== undefined &&
            priorLast !== undefined &&
            (ghostLast.at !== priorLast.date ||
              ghostLast.total !== awardsOf(priorLast))) ||
          behind.length > 0
        const refreshed = !stale
          ? undefined
          : (refolded.get(priorYear) ??
            (full.has(priorYear) ? existing.get(priorYear) : undefined))
        if (stale && !refreshed && !needsFull.includes(priorYear))
          needsFull.push(priorYear)
        const priorFiles =
          refreshed ??
          refolded.get(priorYear) ??
          (usable(priorYear) ? existing.get(priorYear) : undefined)
        const folded = splitTimeline(next)
        // #3431: as for an earlier year (#3387), an entity the rankings still
        // name was only missed by a partial collection, not dropped. Its
        // stored file stays, so it is not removed.
        for (const [name, file] of stored) {
          if (!folded.has(name) && kept(current, rollup, name, file))
            folded.set(name, file)
        }
        const changed = new Map<string, EducationTimelineEntity>()
        const finalFiles = new Map<string, EducationTimelineEntity>()
        for (const [name, file] of folded) {
          let out = file
          // A ledger ghost stays as it is.
          const old = refreshed ? timelineGhost(out, priorYear) : null
          if (old) {
            const ghost = ghostOfEntityFile(refreshed?.get(name))
            const total =
              !ghost && priorClose && unread(priorYear).has(name)
                ? rollupTotalOf(out.entity, priorClose.rollup, priorClose.date)
                : null
            if (ghost) out = { ...out, prior: ghost } as EducationTimelineEntity
            // #3387: the refold dropped it from the prior year, so its
            // ghost goes too.
            else if (!unread(priorYear).has(name))
              out = { ...out, prior: null } as EducationTimelineEntity
            // #3399: its prior-year file could not be read, so only the
            // refolded date is known: take it from the rollup, or the next
            // run finds the ghost behind again and reads in full.
            else if (total !== null && priorClose) {
              const date = priorClose.date
              const points = [
                ...old.points.filter(g => g.at !== date),
                { at: date, total },
              ].sort((a, b) => byString(a.at, b.at))
              out = {
                ...out,
                prior: { ...old, points },
              } as EducationTimelineEntity
            }
          }
          // An entity with no ghost (it first reported after the year was
          // seeded, or the prior year's file appeared later) takes the one
          // prior-year file of the same name, if it was read.
          if (out.prior === null) {
            const ghost = ghostOfEntityFile(priorFiles?.get(name))
            if (ghost) out = { ...out, prior: ghost } as EducationTimelineEntity
            else needsPrior.push(name)
          }
          finalFiles.set(name, out)
          if (!isDeepStrictEqual(stored.get(name), out)) {
            changed.set(name, out)
          }
        }
        bundles.set(current, joinTimeline(finalFiles) ?? next)
        if (changed.size > 0)
          written.push({ programYear: current, files: changed })
        const emptied = [...stored.keys()]
          .filter(name => !finalFiles.has(name))
          .sort(byString)
        if (emptied.length > 0)
          removed.push({ programYear: current, files: emptied })
      } catch (err) {
        skipped.push({ programYear: current, reason: (err as Error).message })
      }
    }
  }

  // A PY whose files could not be read keeps the row the last index gave it,
  // so one bad file does not drop its timeline from the index.
  const carried = previousRows.filter(
    r => blocked.has(r.programYear) && !bundles.has(r.programYear)
  )
  return {
    written,
    rows: [...[...bundles.values()].map(timelineIndexRow), ...carried].sort(
      (a, b) => byString(a.programYear, b.programYear)
    ),
    skipped,
    needsPrior: needsPrior.sort(byString),
    removed,
    needsFull: [...new Set(needsFull)].sort(byString),
    blockedRefresh: [...unreadable]
      .filter(([py, names]) => partial(py) && names.size > 0)
      .sort(([a], [b]) => byString(a, b))
      .map(([py, names]) => ({
        programYear: py,
        reason: `could not read ${[...names].sort(byString).join(', ')}, so the refresh is blocked for them. They stay as they are; the rest of ${py} is folded and refreshed without them.`,
      })),
  }
}

/** '2026-2027' → '2025-2026'. */
export function previousProgramYear(programYear: string): string {
  const y = Number(programYear.slice(0, 4))
  return `${y - 1}-${y}`
}
