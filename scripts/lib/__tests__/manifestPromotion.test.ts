/**
 * Scoped promotion planner (#1763, ADR-015 P6, migration step 5).
 *
 * Promotion copies exactly the run manifest's objects under the promoted
 * prefixes, for the dates the completeness gate passed. These pin the
 * design decisions the plan encodes:
 *  - date-scoped (`snapshots/<date>/…`) vs global (`v1/`, `config/`,
 *    `time-series/`) objects;
 *  - a held date holds itself AND every global object, because the globals
 *    are aggregates over every staged date, the held one included;
 *  - globals also hold when staging's date index names a date prod lacks
 *    and this run does not promote (no dangling index entries in prod);
 *  - internal paths (stores, raw inputs, derived/) are never promoted;
 *  - copy order: dates, then globals, then the v1/ entry points last.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  ENTRY_POINT_PATHS,
  MAX_SOURCES_PER_COPY,
  classifyPromotionPath,
  formatPromotionPlan,
  parseIndexDates,
  parseSnapshotDateListing,
  planManifestPromotion,
  resolveHeldDates,
  revisionIndexObjects,
  type PromotionInputs,
} from '../manifestPromotion.js'
import { parseRunManifest, type RunManifestEntry } from '../runManifest.js'
import { PROMOTED_PREFIXES } from '../promotionContentGate.js'

const FIXTURE = path.resolve(
  process.cwd(),
  'scripts/lib/__tests__/fixtures/manifest-promotion/written-38264180225.jsonl'
)
const recorded = parseRunManifest(fs.readFileSync(FIXTURE, 'utf-8'))

const SHA = 'b'.repeat(64)
const entry = (p: string): RunManifestEntry => ({
  path: p,
  sha256: SHA,
  date: /^snapshots\/(\d{4}-\d{2}-\d{2})\//.exec(p)?.[1] ?? null,
  stage: 'test',
})

const pass = { promote: true } as const
const inputs = (over: Partial<PromotionInputs> = {}): PromotionInputs => ({
  entries: recorded,
  held: resolveHeldDates(pass),
  indexDates: ['2026-10-10', '2026-10-11'],
  prodDates: new Set(['2026-10-10', '2026-10-11']),
  ...over,
})
const copied = (plan: ReturnType<typeof planManifestPromotion>) =>
  plan.batches.flatMap(b => b.paths)

describe('classifyPromotionPath', () => {
  it('dates snapshots/<date>/ objects, including nested analytics', () => {
    expect(
      classifyPromotionPath('snapshots/2026-10-11/district_61.json')
    ).toEqual({ kind: 'date', date: '2026-10-11' })
    expect(
      classifyPromotionPath(
        'snapshots/2026-10-11/analytics/district_61_analytics.json'
      )
    ).toEqual({ kind: 'date', date: '2026-10-11' })
  })

  it('treats v1/, config/ and time-series/ as global', () => {
    for (const p of [
      'v1/latest.json',
      'v1/rank-history/61.json',
      'config/district-snapshot-index.json',
      'time-series/district_61/2026-2027.json',
    ]) {
      expect(classifyPromotionPath(p), p).toEqual({ kind: 'global' })
    }
  })

  it('never promotes internal paths: stores, raw inputs, derived/, runs/', () => {
    for (const p of [
      'club-trends/2026-2027/district_01.json',
      'club-race/2026-2027/first-reached.json',
      'district-awards-history.json',
      'raw-csv/2026-10-11/all-districts.csv',
      'raw-fac/2026-10-11/district_61.json',
      'derived/district-region-history.json',
      'derived/club-district-history/00.json',
      'runs/38264180225/written.jsonl',
    ]) {
      expect(classifyPromotionPath(p).kind, p).toBe('excluded')
    }
  })

  it('uses the content gate allow-list, so every promoted object was gate-read', () => {
    for (const prefix of PROMOTED_PREFIXES) {
      const p =
        prefix === 'snapshots/'
          ? `${prefix}2026-10-11/x.json`
          : `${prefix}x.json`
      expect(classifyPromotionPath(p).kind, p).not.toBe('excluded')
    }
  })

  it('becomes promotable the moment an identity artifact is written under config/', () => {
    // The follow-up to #1782/#1820 moves the writer, not the promoter:
    // staging path == prod path, no rename layer.
    expect(
      classifyPromotionPath('config/club-district-history/00.json')
    ).toEqual({ kind: 'global' })
  })

  it.each([
    ['an undated snapshots/ object', 'snapshots/stray.json'],
    ['a parent segment', 'v1/../club-trends/x.json'],
    ['a wildcard gcloud would expand', 'snapshots/2026-10-11/district_*.json'],
    ['a leading slash', '/v1/latest.json'],
    ['an empty segment', 'v1//latest.json'],
    ['whitespace', 'v1/latest .json'],
  ])('refuses %s (fail closed: the recording broke)', (_, p) => {
    expect(() => classifyPromotionPath(p)).toThrow()
  })
})

describe('resolveHeldDates (the completeness gate verdict)', () => {
  it('holds nothing on a pass, including an allow_value_changes override', () => {
    expect(resolveHeldDates({ promote: true })).toEqual({
      all: false,
      dates: [],
    })
    expect(
      resolveHeldDates({ promote: true, heldDates: ['2026-10-11'] })
    ).toEqual({ all: false, dates: [] })
  })

  it('holds the named dates on a per-date hold', () => {
    expect(
      resolveHeldDates({ promote: false, heldDates: ['2026-10-11'] })
    ).toEqual({ all: false, dates: ['2026-10-11'] })
  })

  it('holds everything when the gate failed without naming dates (it could not run)', () => {
    expect(resolveHeldDates({ promote: false }).all).toBe(true)
    expect(resolveHeldDates({ promote: false, heldDates: [] }).all).toBe(true)
    expect(resolveHeldDates(null).all).toBe(true)
  })
})

describe('reconciliation revisions promote with their month end (#2475)', () => {
  const REV = 'snapshots/2026-10-31/revisions'
  const month = (over: Partial<PromotionInputs> = {}) =>
    inputs({
      entries: [
        entry('snapshots/2026-10-31/district_61.json'),
        entry(`${REV}/2026-11-02/district_61.json`),
        entry(`${REV}/index.json`),
      ],
      indexDates: ['2026-10-31'],
      prodDates: new Set(['2026-10-31']),
      // Every file the index names is in prod or this run (#3495).
      revisionIndexChecks: new Map([
        [`${REV}/index.json`, { named: [], prodHas: new Set<string>() }],
      ]),
      ...over,
    })

  it('are dated by the month end, not the as-of date', () => {
    expect(classifyPromotionPath(`${REV}/2026-11-02/district_61.json`)).toEqual(
      { kind: 'date', date: '2026-10-31' }
    )
    expect(classifyPromotionPath(`${REV}/index.json`)).toEqual({
      kind: 'date',
      date: '2026-10-31',
    })
  })

  it('are copied to their own revisions/ directories with the month end', () => {
    const plan = planManifestPromotion(month())
    expect(plan.promotedDates).toEqual(['2026-10-31'])
    const dirs = plan.batches.map(b => b.dir)
    expect(dirs).toEqual(
      expect.arrayContaining([
        `${REV}/2026-11-02/`,
        `${REV}/`,
        'snapshots/2026-10-31/',
      ])
    )
    expect(copied(plan)).toEqual(
      expect.arrayContaining([
        `${REV}/2026-11-02/district_61.json`,
        `${REV}/index.json`,
      ])
    )
  })

  it('copy the index after every revision file: in the entry phase, before the v1/ entry points (R15, PR #2483 fix 5)', () => {
    const plan = planManifestPromotion(
      month({
        entries: [
          entry('snapshots/2026-10-31/district_61.json'),
          entry(`${REV}/2026-10-31/district_61.json`),
          entry(`${REV}/2026-11-02/district_61.json`),
          entry(`${REV}/index.json`),
          entry('v1/dates.json'),
          entry('v1/latest.json'),
        ],
      })
    )
    const phaseOf = (p: string) =>
      plan.batches.find(b => b.paths.includes(p))?.phase
    expect(phaseOf(`${REV}/2026-11-02/district_61.json`)).toBe('dates')
    expect(phaseOf(`${REV}/2026-10-31/district_61.json`)).toBe('dates')
    expect(phaseOf(`${REV}/index.json`)).toBe('entry')
    const entryOrder = plan.batches
      .filter(b => b.phase === 'entry')
      .flatMap(b => b.paths)
    expect(entryOrder.indexOf(`${REV}/index.json`)).toBeLessThan(
      entryOrder.indexOf('v1/dates.json')
    )
    // The index is its own one-object copy.
    expect(
      plan.batches.find(b => b.paths.includes(`${REV}/index.json`))!.paths
    ).toEqual([`${REV}/index.json`])
  })

  it('promote the index with its date even when the globals hold', () => {
    const plan = planManifestPromotion(
      month({
        entries: [
          entry('snapshots/2026-10-31/district_61.json'),
          entry(`${REV}/2026-11-02/district_61.json`),
          entry(`${REV}/index.json`),
          entry('v1/dates.json'),
        ],
        indexDates: null,
      })
    )
    expect(plan.globals.promote).toBe(false)
    expect(copied(plan)).toContain(`${REV}/index.json`)
  })

  // Phase 3 (review of PR #3070): the stamping daily writes only the month
  // end's index, and the gate never sees that month end (manifestSnapshot
  // Dates skips revisions/). Not held, so the index still promotes.
  it('promote a stamped index alone, though the gate never judged its month end', () => {
    const plan = planManifestPromotion(
      month({
        entries: [
          entry('snapshots/2026-11-05/district_61.json'),
          entry(`${REV}/index.json`),
        ],
        held: resolveHeldDates(pass),
        indexDates: ['2026-10-31', '2026-11-05'],
        prodDates: new Set(['2026-10-31']),
      })
    )
    expect(plan.promotedDates).toEqual(['2026-10-31', '2026-11-05'])
    expect(copied(plan)).toContain(`${REV}/index.json`)
  })

  it('hold with a held month end', () => {
    const plan = planManifestPromotion(
      month({
        held: resolveHeldDates({ promote: false, heldDates: ['2026-10-31'] }),
      })
    )
    expect(copied(plan)).toEqual([])
  })

  // #3495: a held daily left revision 2026-11-03 in staging's index.
  describe('hold the index when it names files prod lacks (#3495)', () => {
    const held3 = `${REV}/2026-11-03/district_61.json`
    const own = `${REV}/2026-11-02/district_61.json`
    const check = (
      c: { named?: string[] | null; prodHas?: Set<string> | null } = {}
    ) =>
      month({
        revisionIndexChecks: new Map([
          [
            `${REV}/index.json`,
            {
              named: c.named === undefined ? [own, held3] : c.named,
              prodHas: c.prodHas === undefined ? new Set<string>() : c.prodHas,
            },
          ],
        ]),
      })

    it('holds it, naming the missing file, while its own files still go', () => {
      const plan = planManifestPromotion(check())
      expect(copied(plan)).toContain(own)
      expect(copied(plan)).not.toContain(`${REV}/index.json`)
      const h = plan.held.find(x => x.path === `${REV}/index.json`)
      expect(h?.reason).toContain(held3)
      expect(h?.reason).not.toContain(own)
    })

    it('promotes it once prod holds the missing file', () => {
      const plan = planManifestPromotion(check({ prodHas: new Set([held3]) }))
      expect(copied(plan)).toContain(`${REV}/index.json`)
    })

    it.each([
      ['no check at all', month({ revisionIndexChecks: undefined })],
      ['staging index unreadable', check({ named: null })],
      ['prod listing unreadable', check({ named: [own], prodHas: null })],
    ])('fails closed with %s', (_, inp) => {
      const plan = planManifestPromotion(inp)
      expect(copied(plan)).not.toContain(`${REV}/index.json`)
      expect(plan.held.map(x => x.path)).toContain(`${REV}/index.json`)
    })
  })
})

describe('revisionIndexObjects (#3495)', () => {
  const IDX = 'snapshots/2026-11-30/revisions/index.json'
  const index = (monthEnd = '2026-11-30') =>
    JSON.stringify({
      schemaVersion: 1,
      monthEnd,
      dataMonth: monthEnd.slice(0, 7),
      revisions: [
        {
          asOf: monthEnd,
          collectedAt: '2026-11-30T10:00:00.000Z',
          closing: false,
          successfulDistricts: ['61'],
        },
        {
          asOf: '2026-12-05',
          collectedAt: '2026-12-05T10:00:00.000Z',
          closing: true,
          successfulDistricts: ['61', 'F'],
          rankings: true,
        },
      ],
      final: null,
    })

  it('names each district file and the flagged rankings copy', () => {
    expect(revisionIndexObjects(IDX, index())).toEqual([
      'snapshots/2026-11-30/revisions/2026-11-30/district_61.json',
      'snapshots/2026-11-30/revisions/2026-12-05/district_61.json',
      'snapshots/2026-11-30/revisions/2026-12-05/district_F.json',
      'snapshots/2026-11-30/revisions/2026-12-05/all-districts-rankings.json',
    ])
  })

  it('throws on an index that is not JSON or names another month end', () => {
    expect(() => revisionIndexObjects(IDX, '{')).toThrow()
    expect(() =>
      revisionIndexObjects('snapshots/2026-10-31/revisions/index.json', index())
    ).toThrow(/month end/)
  })
})

describe('planManifestPromotion', () => {
  it('promotes every gate-read object of a clean run and nothing internal', () => {
    const plan = planManifestPromotion(inputs())
    expect(plan.globals.promote).toBe(true)
    expect(plan.promotedDates).toEqual(['2026-10-11'])
    expect(copied(plan).sort()).toEqual(
      [
        'snapshots/2026-10-11/district_F.json',
        'snapshots/2026-10-11/manifest.json',
        'snapshots/2026-10-11/all-districts-rankings.json',
        'snapshots/2026-10-11/district_61.json',
        'snapshots/2026-10-11/analytics/district_61_analytics.json',
        'time-series/district_61/2026-2027.json',
        'v1/latest.json',
        'v1/dates.json',
        'v1/rankings.json',
        'v1/rank-history/61.json',
        'v1/global-history.json',
        'config/district-snapshot-index.json',
        'config/club-index.json',
        'config/divisions-areas-index.json',
      ].sort()
    )
    expect(plan.excluded.map(e => e.path)).toContain(
      'derived/district-region-history.json'
    )
    expect(plan.excluded.map(e => e.path)).toContain(
      'district-awards-history.json'
    )
    expect(plan.objectCount).toBe(14)
  })

  it('copies dates first, globals next, the v1/ entry points last', () => {
    const plan = planManifestPromotion(inputs())
    const phases = plan.batches.map(b => b.phase)
    expect(phases).toEqual([...phases].sort(phaseOrder))
    const last = plan.batches[plan.batches.length - 1]!
    expect(last.phase).toBe('entry')
    expect([...last.paths].sort()).toEqual([...ENTRY_POINT_PATHS].sort())
    expect(
      plan.batches.filter(b => b.phase !== 'entry').flatMap(b => b.paths)
    ).not.toContain('v1/latest.json')
  })

  it('copies the club-district history index after all 100 of its shards (#1782)', () => {
    const dir = 'config/club-district-history/'
    const shards = Array.from(
      { length: 100 },
      (_, i) => `${dir}${String(i).padStart(2, '0')}.json`
    )
    const plan = planManifestPromotion(
      inputs({
        entries: [...recorded, ...shards.map(entry), entry(`${dir}index.json`)],
      })
    )
    const at = (p: string) => plan.batches.findIndex(b => b.paths.includes(p))
    const indexBatch = plan.batches[at(`${dir}index.json`)]!
    expect(indexBatch.phase).toBe('entry')
    expect(indexBatch.paths).toEqual([`${dir}index.json`])
    for (const s of shards) {
      expect(plan.batches[at(s)]!.phase, s).toBe('globals')
      expect(at(s), s).toBeLessThan(at(`${dir}index.json`))
    }
    // The shards share one cp (100 sources, under the per-call cap); the
    // v1/ entry points still go last.
    expect(new Set(shards.map(at)).size).toBe(1)
    expect(plan.batches.at(-1)!.paths.sort()).toEqual(
      [...ENTRY_POINT_PATHS].sort()
    )
    expect(plan.objectCount).toBe(14 + 101)
  })

  it('holds the club-district history with the other globals when a date is held', () => {
    const dir = 'config/club-district-history/'
    const plan = planManifestPromotion(
      inputs({
        entries: [
          ...recorded,
          entry(`${dir}77.json`),
          entry(`${dir}index.json`),
        ],
        held: resolveHeldDates({ promote: false, heldDates: ['2026-10-11'] }),
      })
    )
    expect(copied(plan)).not.toContain(`${dir}77.json`)
    expect(copied(plan)).not.toContain(`${dir}index.json`)
    expect(plan.held.map(h => h.path)).toEqual(
      expect.arrayContaining([`${dir}77.json`, `${dir}index.json`])
    )
  })

  it('batches by destination directory so every object keeps its path', () => {
    const plan = planManifestPromotion(inputs())
    for (const b of plan.batches) {
      for (const p of b.paths) expect(path.posix.dirname(p) + '/').toBe(b.dir)
      expect(b.paths.length).toBeLessThanOrEqual(MAX_SOURCES_PER_COPY)
    }
    const many = Array.from({ length: MAX_SOURCES_PER_COPY + 3 }, (_, i) =>
      entry(`snapshots/2026-10-11/analytics/d_${i}.json`)
    )
    const big = planManifestPromotion(inputs({ entries: many }))
    expect(big.batches.map(b => b.paths.length)).toEqual([
      MAX_SOURCES_PER_COPY,
      3,
    ])
  })

  it('promotes only the passing date when the gate holds the other — and holds the globals', () => {
    const entries = [
      entry('snapshots/2026-10-10/district_61.json'),
      entry('snapshots/2026-10-11/district_61.json'),
      entry('time-series/district_61/2026-2027.json'),
      entry('v1/dates.json'),
      entry('config/district-snapshot-index.json'),
    ]
    const plan = planManifestPromotion(
      inputs({
        entries,
        held: resolveHeldDates({ promote: false, heldDates: ['2026-10-10'] }),
      })
    )
    expect(copied(plan)).toEqual(['snapshots/2026-10-11/district_61.json'])
    expect(plan.promotedDates).toEqual(['2026-10-11'])
    expect(plan.heldDates).toEqual(['2026-10-10'])
    expect(plan.globals.promote).toBe(false)
    expect(plan.globals.reason).toContain('2026-10-10')
    expect(plan.globals.paths).toEqual([
      'config/district-snapshot-index.json',
      'time-series/district_61/2026-2027.json',
      'v1/dates.json',
    ])
  })

  it('holds the globals when staging indexes a date prod lacks and this run does not promote', () => {
    const plan = planManifestPromotion(
      inputs({
        indexDates: ['2026-10-09', '2026-10-10', '2026-10-11'],
        prodDates: new Set(['2026-10-10']),
      })
    )
    // 2026-10-11 is promoted by this run; 2026-10-09 would dangle.
    expect(plan.globals.promote).toBe(false)
    expect(plan.globals.reason).toContain('2026-10-09')
    expect(plan.globals.reason).not.toContain('2026-10-11')
    expect(plan.promotedDates).toEqual(['2026-10-11'])
    expect(copied(plan).every(p => p.startsWith('snapshots/'))).toBe(true)
  })

  it('names the staging-side fix and the runbook when a restore left a date in staging only (#2540)', () => {
    // A restore removed 2026-10-09 from prod; staging's dates.json still names
    // it and nothing in this run promotes it. The gate must stay closed, and
    // say what to do, not just what is wrong.
    const plan = planManifestPromotion(
      inputs({
        indexDates: ['2026-10-09', '2026-10-10', '2026-10-11'],
        prodDates: new Set(['2026-10-10']),
      })
    )
    expect(plan.globals.promote).toBe(false)
    expect(plan.globals.reason).toContain(
      'date 2026-10-09 is in staging dates.json but not in prod'
    )
    expect(plan.globals.reason).toContain('docs/runbooks/data-restore.md')
    expect(plan.globals.reason).toMatch(/prune|re-derive/)
  })

  it('holds the globals when the index or prod listing could not be read', () => {
    expect(
      planManifestPromotion(inputs({ indexDates: null })).globals.promote
    ).toBe(false)
    expect(
      planManifestPromotion(inputs({ prodDates: null })).globals.promote
    ).toBe(false)
  })

  it('copies nothing when the completeness verdict is unavailable', () => {
    const plan = planManifestPromotion(inputs({ held: resolveHeldDates(null) }))
    expect(plan.batches).toEqual([])
    expect(plan.objectCount).toBe(0)
    expect(plan.heldAll).toBeTruthy()
  })

  it('takes the last write of a path once', () => {
    const plan = planManifestPromotion(
      inputs({
        entries: [entry('v1/latest.json'), entry('v1/latest.json')],
        indexDates: [],
      })
    )
    expect(copied(plan)).toEqual(['v1/latest.json'])
  })

  it('is deterministic, so a re-run plans the same copies', () => {
    const shuffled = [...recorded].reverse()
    expect(planManifestPromotion(inputs({ entries: shuffled }))).toEqual(
      planManifestPromotion(inputs())
    )
  })

  it('never plans a delete: objects absent from the manifest are not touched', () => {
    const plan = planManifestPromotion(inputs())
    expect(JSON.stringify(plan)).not.toMatch(/"(rm|delete)"/)
  })
})

describe('index and listing parsers', () => {
  it('reads v1/dates.json and v1/latest.json in their recorded shapes', () => {
    const dates = JSON.stringify({
      _format: { version: '1.0.0', type: 'dates-index' },
      dates: ['2017-01-31', '2026-10-11'],
    })
    const latest = JSON.stringify({
      _format: { version: '1.0.0', type: 'manifest' },
      latestSnapshotDate: '2026-10-12',
      generatedAt: '2026-10-12T09:06:52.939Z',
    })
    expect(parseIndexDates(dates, latest)).toEqual([
      '2017-01-31',
      '2026-10-11',
      '2026-10-12',
    ])
    expect(() => parseIndexDates('{"dates":"x"}', latest)).toThrow()
  })

  it('reads the date directories of a `gcloud storage ls gs://b/snapshots/` listing', () => {
    const ls = [
      'gs://toast-stats-data-ca/snapshots/2017-01-31/',
      'gs://toast-stats-data-ca/snapshots/2026-10-11/',
      '',
    ].join('\n')
    expect([...parseSnapshotDateListing(ls)]).toEqual([
      '2017-01-31',
      '2026-10-11',
    ])
  })
})

describe('formatPromotionPlan (the dry run)', () => {
  it('lists every copy as src → dst, and every exclusion with its reason', () => {
    const plan = planManifestPromotion(inputs())
    const text = formatPromotionPlan(plan, 'stg', 'prod')
    const copies = text.split('\n').filter(l => l.startsWith('copy\t'))
    expect(copies).toHaveLength(plan.objectCount)
    expect(copies).toContain(
      'copy\tdates\tgs://stg/snapshots/2026-10-11/district_61.json\tgs://prod/snapshots/2026-10-11/district_61.json'
    )
    expect(text).toMatch(/^skip\tderived\/district-region-history\.json\t/m)
  })
})

function phaseOrder(a: string, b: string): number {
  const order = ['dates', 'globals', 'entry']
  return order.indexOf(a) - order.indexOf(b)
}

/**
 * The prune reconcile's deletes (#1767, ADR-015 step 9): the delete plan
 * (scripts/prune-prod-reconcile.ts) goes through the same promoter, after
 * the regenerated indexes, so prod's index never names a deleted date.
 */
describe('planManifestPromotion: prune reconcile deletes (#1767)', () => {
  // What a prune run writes: the regenerated indexes, and no dated object.
  const pruneEntries = [
    'v1/latest.json',
    'v1/dates.json',
    'v1/rankings.json',
    'config/district-snapshot-index.json',
    'config/club-index.json',
  ].map(entry)
  const DELETES = ['snapshots/2026-09-15', 'raw-csv/2026-09-15']
  const prune = (over: Partial<PromotionInputs> = {}): PromotionInputs => ({
    entries: pruneEntries,
    held: resolveHeldDates(pass),
    indexDates: ['2026-08-31', '2026-09-30'],
    prodDates: new Set(['2026-08-31', '2026-09-15', '2026-09-30']),
    deletes: DELETES,
    ...over,
  })

  it('plans the deletes, sorted, once the regenerated indexes promote', () => {
    const plan = planManifestPromotion(prune())
    expect(plan.globals.promote).toBe(true)
    expect(plan.deletes).toEqual({
      promote: true,
      reason: expect.any(String),
      paths: ['raw-csv/2026-09-15', 'snapshots/2026-09-15'],
    })
    // Deletes are not copies.
    expect(copied(plan)).not.toContain('snapshots/2026-09-15')
    expect(plan.objectCount).toBe(5)
  })

  it('plans no deletes when none are requested (every other mode)', () => {
    const plan = planManifestPromotion(inputs())
    expect(plan.deletes.paths).toEqual([])
    expect(plan.deletes.promote).toBe(false)
  })

  it('holds the deletes when the globals hold: the old index still names them', () => {
    const plan = planManifestPromotion(prune({ indexDates: null }))
    expect(plan.globals.promote).toBe(false)
    expect(plan.deletes.promote).toBe(false)
    expect(plan.deletes.reason).toMatch(/index/)
  })

  it('holds the deletes when the run did not write the v1/ entry points', () => {
    const plan = planManifestPromotion(
      prune({ entries: [entry('config/district-snapshot-index.json')] })
    )
    expect(plan.deletes.promote).toBe(false)
    expect(plan.deletes.reason).toContain('v1/dates.json')
  })

  it("holds the globals and the deletes when staging's index still names a deleted date", () => {
    const plan = planManifestPromotion(
      prune({ indexDates: ['2026-08-31', '2026-09-15', '2026-09-30'] })
    )
    expect(plan.globals.promote).toBe(false)
    expect(plan.globals.reason).toContain('2026-09-15')
    expect(plan.deletes.promote).toBe(false)
  })

  it.each([
    ['a derived layer', 'v1/rank-history'],
    ['an object, not a dated prefix', 'snapshots/2026-09-15/district_61.json'],
    ['a store', 'club-trends/2026-2027'],
    ['a wildcard', 'snapshots/2026-09-*'],
  ])('refuses %s', (_label, bad) => {
    expect(() => planManifestPromotion(prune({ deletes: [bad] }))).toThrow(
      /scope/
    )
  })

  it('refuses to delete a date the run also writes', () => {
    expect(() =>
      planManifestPromotion(
        prune({
          entries: [
            ...pruneEntries,
            entry('snapshots/2026-09-15/district_61.json'),
          ],
        })
      )
    ).toThrow(/2026-09-15/)
  })

  it('lists the deletes in the dry run, after every copy', () => {
    const text = formatPromotionPlan(
      planManifestPromotion(prune()),
      'stg',
      'prod'
    )
    const lines = text.split('\n').filter(Boolean)
    expect(lines.filter(l => l.startsWith('delete\t'))).toEqual([
      'delete\tgs://prod/raw-csv/2026-09-15/',
      'delete\tgs://prod/snapshots/2026-09-15/',
    ])
    const lastCopy = lines.map(l => l.startsWith('copy\t')).lastIndexOf(true)
    expect(lines.findIndex(l => l.startsWith('delete\t'))).toBeGreaterThan(
      lastCopy
    )
  })

  it('lists held deletes as holds, with the reason', () => {
    const text = formatPromotionPlan(
      planManifestPromotion(prune({ indexDates: null })),
      'stg',
      'prod'
    )
    expect(text).not.toMatch(/^delete\t/m)
    expect(text).toMatch(/^hold\tsnapshots\/2026-09-15\/\t/m)
  })
})

describe('v1/latest.json moves after the report sidecars (#3183)', () => {
  const run = (over: Partial<PromotionInputs> = {}) =>
    planManifestPromotion(
      inputs({
        entries: [
          entry('snapshots/2026-10-11/district_61.json'),
          entry('v1/dates.json'),
          entry('v1/latest.json'),
        ],
        ...over,
      })
    )

  it('withholds latest.json from a promotion that promotes a date, and says so', () => {
    const plan = run({ deferLatest: true })
    expect(copied(plan)).toContain('v1/dates.json')
    expect(copied(plan)).not.toContain('v1/latest.json')
    expect(plan.deferred.map(d => d.path)).toEqual(['v1/latest.json'])
  })

  it('still moves latest.json when the run promotes no date', () => {
    const plan = run({
      entries: [entry('v1/dates.json'), entry('v1/latest.json')],
      deferLatest: true,
    })
    expect(copied(plan)).toContain('v1/latest.json')
  })

  it('without the option, latest.json is copied as before', () => {
    expect(copied(run())).toContain('v1/latest.json')
  })

  const POINTER = { date: '2026-10-11', promotedDates: ['2026-10-11'] }

  it('latest-pointer mode copies only latest.json', () => {
    const plan = run({ latestPointer: POINTER })
    expect(copied(plan)).toEqual(['v1/latest.json'])
    expect(plan.heldAll).toBeNull()
  })

  it.each([
    [
      'its date is held',
      resolveHeldDates({ promote: false, heldDates: ['2026-10-11'] }),
      POINTER,
    ],
    ['there is no verdict', resolveHeldDates(null), POINTER],
    [
      'its date is not one this run promoted',
      resolveHeldDates(pass),
      { ...POINTER, promotedDates: ['2026-10-09'] },
    ],
  ])('latest-pointer mode holds latest.json when %s', (_n, held, pointer) => {
    const plan = run({ held, latestPointer: pointer })
    expect(copied(plan)).toEqual([])
    expect(plan.heldAll).not.toBeNull()
  })

  it('latest-pointer mode throws when staging latest.json is unreadable', () => {
    expect(() =>
      run({ latestPointer: { date: null, promotedDates: ['2026-10-11'] } })
    ).toThrow(/latest\.json/)
  })

  it('latest-pointer mode ignores a held date it does not point at', () => {
    const plan = run({
      held: resolveHeldDates({ promote: false, heldDates: ['2026-10-09'] }),
      latestPointer: POINTER,
    })
    expect(copied(plan)).toEqual(['v1/latest.json'])
  })
})
