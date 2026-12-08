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
 * nothing else carries the keys.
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

/** The family of an object name, or null when the scope leaves it out. */
export function familyOf(name: string, scope: Scope): string | null {
  const m = OBJECT.exec(name)
  if (!m) return null
  const prefix = m[2] ? 'revisions:' : 'snapshot:'
  const rest = m[3]!
  for (const [re, family] of TARGETED) {
    if (re.test(rest)) return prefix + family
  }
  if (scope === 'all' && rest.endsWith('.json')) return `${prefix}other`
  return null
}

/** The snapshot date an object sits under (`snapshots/<date>/...`). */
export const snapshotDateOf = (name: string): string => OBJECT.exec(name)![1]!

const zero = (): KeyCounts => ({
  location: 0,
  locationNonEmpty: 0,
  street: 0,
  streetNonEmpty: 0,
  streetNoDigit: 0,
})

const nonEmpty = (v: unknown): v is string =>
  typeof v === 'string' && v.trim() !== ''

/** Count `location` keys at any depth and `street` keys inside an `address`. */
export function countKeys(value: unknown): KeyCounts {
  const acc = zero()
  const walk = (v: unknown, parentKey: string | null): void => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x, parentKey)
      return
    }
    if (typeof v !== 'object' || v === null) return
    for (const [k, child] of Object.entries(v)) {
      if (k === 'location') {
        acc.location++
        if (nonEmpty(child)) acc.locationNonEmpty++
      } else if (k === 'street' && parentKey === 'address') {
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

interface DateRow {
  objectsWithLocation: number
  locationRows: number
  objectsWithStreet: number
  streetRows: number
}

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

  const families = new Map<string, FamilyTotals>()
  const perDate = new Map<string, DateRow>()
  const carriers: Array<[string, string, number]> = []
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
    if (c.location > 0) t.objectsWithLocation++
    if (c.locationNonEmpty > 0) {
      t.objectsWithLocationNonEmpty++
      t.bytesWithLocationNonEmpty += o.size
      if (!t.firstDateWithLocation || date < t.firstDateWithLocation)
        t.firstDateWithLocation = date
      if (!t.lastDateWithLocation || date > t.lastDateWithLocation)
        t.lastDateWithLocation = date
      carriers.push([o.name, family, c.locationNonEmpty])
    }
    if (c.streetNonEmpty > 0) t.objectsWithStreet++
    if (c.locationNonEmpty > 0 || c.streetNonEmpty > 0) {
      const key = `${date},${family}`
      const row = perDate.get(key) ?? {
        objectsWithLocation: 0,
        locationRows: 0,
        objectsWithStreet: 0,
        streetRows: 0,
      }
      row.objectsWithLocation += c.locationNonEmpty > 0 ? 1 : 0
      row.locationRows += c.locationNonEmpty
      row.objectsWithStreet += c.streetNonEmpty > 0 ? 1 : 0
      row.streetRows += c.streetNonEmpty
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
    errors: [...families.values()].reduce((n, t) => n + t.errors, 0),
  }

  const perDateCsv =
    [
      'date,family,objectsWithLocation,locationRows,objectsWithStreet,streetRows',
      ...[...perDate.keys()].sort().map(k => {
        const r = perDate.get(k)!
        return `${k},${r.objectsWithLocation},${r.locationRows},${r.objectsWithStreet},${r.streetRows}`
      }),
    ].join('\n') + '\n'

  const objectsCsv =
    [
      'path,family,locationRows',
      ...carriers
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([p, f, n]) => `${p},${f},${n}`),
    ].join('\n') + '\n'

  opts.log(
    `[location-census] done: ${carriers.length} objects carry location text, ${summary.errors} failed`
  )
  return { summary, markdown: renderMarkdown(summary), perDateCsv, objectsCsv }
}

/** The step summary: one row of counts per family. */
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
  lines.push(
    '',
    'The object list (`location-census-objects.csv`) and the per-date counts (`location-census-dates.csv`) are in the run artifact.'
  )
  return lines.join('\n') + '\n'
}
