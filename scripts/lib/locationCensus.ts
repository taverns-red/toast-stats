/**
 * #3460: read-only census of published club `location` text.
 *
 * Counts, per file family and per snapshot date, the objects and rows that
 * carry a `location` key (and how many are non-empty), and, as numbers only,
 * the `address.street` keys. The output is counts and object paths, never a
 * value: values are tested for emptiness and dropped. A failed object is
 * logged by path and error name only, because JSON.parse quotes the text it
 * rejects in its message.
 *
 * Families (scope `targeted`), under `snapshots/<date>/` and
 * `snapshots/<date>/revisions/<asOf>/`:
 *   district_<id>.json                       clubs[].location, address.street
 *   district_<id>_reports.json               sections.*.records[].location
 *   analytics/district_<id>_analytics.json   allClubs[].location, address.street
 *   analytics/district_<id>_clubhealth.json and _vulnerable-clubs.json (legacy,
 *   address.street only in samples)
 * Scope `all` also reads every other `.json` under `snapshots/`, to check
 * nothing else carries the keys. It names the retired analytics files and
 * clubs-by-region (#3593), so their street and coordinate counts do not
 * land in `other`.
 */

import { gunzipSync } from 'node:zlib'

export type Scope = 'targeted' | 'all'

export interface KeyCounts {
  location: number
  locationNonEmpty: number
  street: number
  streetNonEmpty: number
  /** Heuristic only: a non-empty street with no digit (no house number). */
  streetNoDigit: number
  /** Latitude and longitude pairs. */
  coordinates: number
  coordinatesOver3dp: number
  /** Street-like keys in a shape the street count does not read. */
  unrecognisedStreet: number
  /** Coordinate-like keys in a shape the coordinate count does not read. */
  unrecognisedCoordinate: number
}

export interface CensusObject {
  name: string
  size: number
  read: () => Promise<Buffer>
}

export interface FamilyTotals extends KeyCounts {
  objects: number
  bytes: number
  objectsWithLocation: number
  objectsWithLocationNonEmpty: number
  bytesWithLocationNonEmpty: number
  objectsWithStreet: number
  objectsWithCoordinatesOver3dp: number
  firstDateWithLocation: string | null
  lastDateWithLocation: string | null
  errors: number
}

export interface CensusSummary {
  bucket: string
  scope: Scope
  from: string | null
  to: string | null
  objectsInScope: number
  families: Record<string, FamilyTotals>
  /** Names under `snapshots/` that no family can take. */
  skipped: { notJson: number; undated: number }
  errors: number
}

export interface CensusOptions {
  bucket: string
  scope: Scope
  from: string | null
  to: string | null
  concurrency: number
  log: (line: string) => void
}

export interface CensusResult {
  summary: CensusSummary
  markdown: string
  perDateCsv: string
  objectsCsv: string
}

const OBJECT = /^snapshots\/(\d{4}-\d{2}-\d{2})\/(revisions\/[^/]+\/)?(.+)$/

const TARGETED: Array<[RegExp, string]> = [
  [/^district_[^/_]+\.json$/, 'district'],
  [/^district_[^/_]+_reports\.json$/, 'reports'],
  [/^analytics\/district_[^/_]+_analytics\.json$/, 'analytics'],
  [/^analytics\/district_[^/_]+_clubhealth\.json$/, 'clubhealth-legacy'],
  [
    /^analytics\/district_[^/_]+_vulnerable-clubs\.json$/,
    'vulnerable-clubs-legacy',
  ],
]

/** Named only in an `all` run: retired files and clubs-by-region (#3593). */
const ALL_SCOPE: Array<[RegExp, string]> = [
  ...[
    'club-trends-index',
    'membership',
    'membership-analytics',
    'leadership-insights',
    'distinguished-analytics',
    'year-over-year',
  ].map((type): [RegExp, string] => [
    new RegExp(`^analytics/district_[^/_]+_${type}\\.json$`),
    `${type}-legacy`,
  ]),
  [/^clubs-by-region\/[^/]+\.json$/, 'clubs-by-region'],
]

/** The family of an object name, or null when the scope leaves it out. */
export function familyOf(name: string, scope: Scope): string | null {
  const m = OBJECT.exec(name)
  if (!m) return null
  const prefix = m[2] ? 'revisions:' : 'snapshot:'
  const rest = m[3]!
  for (const [re, family] of TARGETED) {
    if (re.test(rest)) return prefix + family
  }
  if (scope !== 'all') return null
  for (const [re, family] of ALL_SCOPE) {
    if (re.test(rest)) return prefix + family
  }
  return rest.endsWith('.json') ? `${prefix}other` : null
}

/** The snapshot date an object sits under (`snapshots/<date>/...`). */
export const snapshotDateOf = (name: string): string => OBJECT.exec(name)![1]!

const zero = (): KeyCounts => ({
  location: 0,
  locationNonEmpty: 0,
  street: 0,
  streetNonEmpty: 0,
  streetNoDigit: 0,
  coordinates: 0,
  coordinatesOver3dp: 0,
  unrecognisedStreet: 0,
  unrecognisedCoordinate: 0,
})

const nonEmpty = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== ''

const STREET_LIKE = /street|address.?line|^address$/i
const COORDINATE_KEY = /^(lat|lng|lon|long|latitude|longitude)$/i
const PAIR_KEY = /^(coordinates?|coords?|geocode|latlng|latlong)$/i

/** Holds something: not absent, blank or an empty list. */
const present = (v: unknown): boolean => {
  if (typeof v === 'string') return v.trim() !== ''
  if (Array.isArray(v)) return v.length > 0
  return v !== null && v !== undefined
}

const isPlainObject = (v: unknown): v is object =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const overThreeDecimals = (n: number): boolean =>
  Math.round(n * 1000) / 1000 !== n

/**
 * Count `location` keys at any depth, `street` keys inside an `address`, and
 * coordinate pairs: numeric `lat`/`lng` keys, or the `[id, lat, lng,
 * district, health]` tuples of world-points.json. Anything else that looks
 * like a street or a coordinate is counted as unrecognised, so a zero is not
 * a shape the walk missed.
 */
export function countKeys(value: unknown): KeyCounts {
  const acc = zero()
  const pair = (lat: unknown, lng: unknown): void => {
    if (typeof lat !== 'number' || typeof lng !== 'number') return
    acc.coordinates++
    if (overThreeDecimals(lat) || overThreeDecimals(lng)) {
      acc.coordinatesOver3dp++
    }
  }
  const walk = (v: unknown, parentKey: string | null): void => {
    if (Array.isArray(v)) {
      if (parentKey === 'points') {
        for (const x of v) {
          if (!Array.isArray(x)) continue
          if (typeof x[1] === 'number' && typeof x[2] === 'number') {
            pair(x[1], x[2])
          } else {
            acc.unrecognisedCoordinate++
          }
        }
      }
      for (const x of v) walk(x, parentKey)
      return
    }
    if (typeof v !== 'object' || v === null) return
    const { lat, lng } = v as { lat?: unknown; lng?: unknown }
    pair(lat, lng)
    const paired = typeof lat === 'number' && typeof lng === 'number'
    for (const [k, child] of Object.entries(v)) {
      const street = k === 'street' && parentKey === 'address'
      // An object under a street-like key is walked for its own keys.
      const value = present(child) && !isPlainObject(child)
      if (
        street
          ? typeof child !== 'string' && present(child)
          : STREET_LIKE.test(k) && value
      ) {
        acc.unrecognisedStreet++
      }
      if (COORDINATE_KEY.test(k)) {
        const read = paired && (k === 'lat' || k === 'lng')
        if (!read && present(child)) acc.unrecognisedCoordinate++
      } else if (PAIR_KEY.test(k) && present(child)) {
        const named =
          isPlainObject(child) &&
          Object.keys(child).some(n => COORDINATE_KEY.test(n))
        if (!named) acc.unrecognisedCoordinate++
      }
      if (k === 'location') {
        acc.location++
        if (nonEmpty(child)) acc.locationNonEmpty++
      } else if (street) {
        acc.street++
        if (nonEmpty(child)) {
          acc.streetNonEmpty++
          if (!/\d/.test(child)) acc.streetNoDigit++
        }
      }
      walk(child, k)
    }
  }
  walk(value, null)
  return acc
}

/** Parse an object's bytes, gunzipping when they are gzip. */
export function parseObject(bytes: Buffer): unknown {
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes
  return JSON.parse(raw.toString('utf8'))
}

const newTotals = (): FamilyTotals => ({
  ...zero(),
  objects: 0,
  bytes: 0,
  objectsWithLocation: 0,
  objectsWithLocationNonEmpty: 0,
  bytesWithLocationNonEmpty: 0,
  objectsWithStreet: 0,
  objectsWithCoordinatesOver3dp: 0,
  firstDateWithLocation: null,
  lastDateWithLocation: null,
  errors: 0,
})

async function pool<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let next = 0
  const workers = Array.from(
    { length: Math.max(1, Math.min(limit, items.length)) },
    async () => {
      while (next < items.length) {
        const i = next++
        await fn(items[i]!)
      }
    }
  )
  await Promise.all(workers)
}

/** A failure named by its error class only: messages can quote the input. */
const errorName = (err: unknown): string =>
  err instanceof Error ? err.name : typeof err

const newDateRow = () => ({
  objectsWithLocation: 0,
  locationRows: 0,
  objectsWithStreet: 0,
  streetRows: 0,
  objectsWithCoordinates: 0,
  coordinatePairs: 0,
  objectsWithCoordinatesOver3dp: 0,
  coordinatePairsOver3dp: 0,
  unrecognisedStreetKeys: 0,
  unrecognisedCoordinateKeys: 0,
})

/** Read every in-scope object once and count; outputs hold no value. */
export async function runCensus(
  objects: CensusObject[],
  opts: CensusOptions
): Promise<CensusResult> {
  const inScope = objects.filter(o => {
    if (familyOf(o.name, opts.scope) === null) return false
    const d = snapshotDateOf(o.name)
    return (!opts.from || d >= opts.from) && (!opts.to || d <= opts.to)
  })
  opts.log(`[location-census] ${inScope.length} objects in scope`)

  const skipped = { notJson: 0, undated: 0 }
  for (const { name } of objects) {
    if (!name.startsWith('snapshots/')) continue
    const date = OBJECT.exec(name)?.[1]
    if (date && opts.from && date < opts.from) continue
    if (date && opts.to && date > opts.to) continue
    if (!name.endsWith('.json')) skipped.notJson++
    else if (!date) skipped.undated++
  }

  const families = new Map<string, FamilyTotals>()
  const perDate = new Map<string, ReturnType<typeof newDateRow>>()
  const carriers: Array<[string, string, KeyCounts]> = []
  let done = 0

  await pool(inScope, opts.concurrency, async o => {
    const family = familyOf(o.name, opts.scope)!
    const date = snapshotDateOf(o.name)
    const t = families.get(family) ?? newTotals()
    families.set(family, t)
    t.objects++
    t.bytes += o.size
    let c: KeyCounts
    try {
      c = countKeys(parseObject(await o.read()))
    } catch (err) {
      t.errors++
      opts.log(`[location-census] read failed ${o.name}: ${errorName(err)}`)
      return
    }
    t.location += c.location
    t.locationNonEmpty += c.locationNonEmpty
    t.street += c.street
    t.streetNonEmpty += c.streetNonEmpty
    t.streetNoDigit += c.streetNoDigit
    t.coordinates += c.coordinates
    t.coordinatesOver3dp += c.coordinatesOver3dp
    t.unrecognisedStreet += c.unrecognisedStreet
    t.unrecognisedCoordinate += c.unrecognisedCoordinate
    if (c.coordinatesOver3dp > 0) t.objectsWithCoordinatesOver3dp++
    if (c.location > 0) t.objectsWithLocation++
    if (c.locationNonEmpty > 0) {
      t.objectsWithLocationNonEmpty++
      t.bytesWithLocationNonEmpty += o.size
      if (!t.firstDateWithLocation || date < t.firstDateWithLocation)
        t.firstDateWithLocation = date
      if (!t.lastDateWithLocation || date > t.lastDateWithLocation)
        t.lastDateWithLocation = date
    }
    if (c.streetNonEmpty > 0) t.objectsWithStreet++
    const found =
      c.locationNonEmpty +
      c.streetNonEmpty +
      c.coordinates +
      c.unrecognisedStreet +
      c.unrecognisedCoordinate
    if (found > 0) {
      carriers.push([o.name, family, c])
      const key = `${date},${family}`
      const row = perDate.get(key) ?? newDateRow()
      row.objectsWithLocation += c.locationNonEmpty > 0 ? 1 : 0
      row.locationRows += c.locationNonEmpty
      row.objectsWithStreet += c.streetNonEmpty > 0 ? 1 : 0
      row.streetRows += c.streetNonEmpty
      row.objectsWithCoordinates += c.coordinates > 0 ? 1 : 0
      row.coordinatePairs += c.coordinates
      row.objectsWithCoordinatesOver3dp += c.coordinatesOver3dp > 0 ? 1 : 0
      row.coordinatePairsOver3dp += c.coordinatesOver3dp
      row.unrecognisedStreetKeys += c.unrecognisedStreet
      row.unrecognisedCoordinateKeys += c.unrecognisedCoordinate
      perDate.set(key, row)
    }
    if (++done % 5000 === 0) {
      opts.log(`[location-census] ${done}/${inScope.length}`)
    }
  })

  const sortedFamilies = Object.fromEntries(
    [...families].sort(([a], [b]) => a.localeCompare(b))
  )
  const summary: CensusSummary = {
    bucket: opts.bucket,
    scope: opts.scope,
    from: opts.from,
    to: opts.to,
    objectsInScope: inScope.length,
    families: sortedFamilies,
    skipped,
    errors: [...families.values()].reduce((n, t) => n + t.errors, 0),
  }

  const perDateCsv =
    [
      ['date', 'family', ...Object.keys(newDateRow())].join(','),
      ...[...perDate.keys()]
        .sort()
        .map(k => [k, ...Object.values(perDate.get(k)!)].join(',')),
    ].join('\n') + '\n'

  const objectsCsv =
    [
      'path,family,locationRows,streetRows,coordinatePairs,coordinatePairsOver3dp,unrecognisedStreetKeys,unrecognisedCoordinateKeys',
      ...carriers
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([p, f, c]) =>
          [
            p,
            f,
            c.locationNonEmpty,
            c.streetNonEmpty,
            c.coordinates,
            c.coordinatesOver3dp,
            c.unrecognisedStreet,
            c.unrecognisedCoordinate,
          ].join(',')
        ),
    ].join('\n') + '\n'

  opts.log(
    `[location-census] done: ${carriers.filter(([, , c]) => c.locationNonEmpty > 0).length} objects carry location text, ${summary.errors} failed`
  )
  return { summary, markdown: renderMarkdown(summary), perDateCsv, objectsCsv }
}

/** The step summary: one row of counts per family. */
export type StreetCounts = Pick<
  FamilyTotals,
  | 'objectsWithStreet'
  | 'streetNonEmpty'
  | 'objectsWithCoordinatesOver3dp'
  | 'coordinates'
  | 'coordinatesOver3dp'
  | 'unrecognisedStreet'
  | 'unrecognisedCoordinate'
>

/** Shared with the street rewrite's summary, so the two compare row by row. */
export function streetTable(families: Record<string, StreetCounts>): string[] {
  return [
    '### Street and coordinates (#3593)',
    '',
    '| Family | Objects with street | Street rows | Objects with coordinates over 3 decimals | Coordinate pairs | Pairs over 3 decimals | Unrecognised street-like keys | Unrecognised coordinate-like keys |',
    '|---|---|---|---|---|---|---|---|',
    ...Object.entries(families).map(
      ([family, t]) =>
        `| ${family} | ${t.objectsWithStreet} | ${t.streetNonEmpty} | ${t.objectsWithCoordinatesOver3dp} | ${t.coordinates} | ${t.coordinatesOver3dp} | ${t.unrecognisedStreet} | ${t.unrecognisedCoordinate} |`
    ),
  ]
}

export function renderMarkdown(s: CensusSummary): string {
  const lines = [
    '## Location census (#3460)',
    '',
    `Bucket \`${s.bucket}\`, scope ${s.scope}, dates ${s.from ?? 'all'} to ${s.to ?? 'all'}. ${s.objectsInScope} objects read, ${s.errors} failed. Counts only; no value is shown.`,
    '',
    '| Family | Objects | Bytes | With location key | With text in location | Location rows with text | Dates with text | Bytes with text | With street text | Street rows with text | Street, no digit | Failed |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const [family, t] of Object.entries(s.families)) {
    const dates = t.firstDateWithLocation
      ? `${t.firstDateWithLocation} to ${t.lastDateWithLocation}`
      : 'none'
    lines.push(
      `| ${family} | ${t.objects} | ${t.bytes} | ${t.objectsWithLocation} | ${t.objectsWithLocationNonEmpty} | ${t.locationNonEmpty} | ${dates} | ${t.bytesWithLocationNonEmpty} | ${t.objectsWithStreet} | ${t.streetNonEmpty} | ${t.streetNoDigit} | ${t.errors} |`
    )
  }
  lines.push('', ...streetTable(s.families))
  lines.push(
    '',
    `Skipped under snapshots/: ${s.skipped.notJson} not .json, ${s.skipped.undated} without a date.`,
    '',
    'The object list (`location-census-objects.csv`) and the per-date counts (`location-census-dates.csv`) are in the run artifact.'
  )
  return lines.join('\n') + '\n'
}
