/**
 * Education timeline fold (#2591, epic #2590) — pure logic.
 *
 * Fixtures: the D49 daily dataset recorded from staging on 2026-10-13
 * (fixtures/education-rollup/), sliced into cumulative states and cloned to
 * D61 / D85 so three snapshot dates, three regions (01, 05, 14) and a
 * district missing on one date are covered. The expected numbers are summed
 * straight from the fixture's records, independently of the fold.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  DistrictRegionHistorySchema,
  DistrictReportsDatasetSchema,
  EducationLedgerHistoryFileSchema,
  EducationTimelineEntitySchema,
  type DistrictReportsDataset,
  type EducationLedgerHistoryFile,
  type EducationTimelineEntity,
} from '@taverns-red/shared-contracts'
import { rollUpEducationProgramYear } from '../educationRollup.js'
import {
  foldReportsDate,
  ghostFromLedger,
  ghostFromTimeline,
  joinTimeline,
  planTimelineUpdates,
  splitTimeline,
  timelineIndexRow,
  upsertTimelineDate,
  withPrior,
  type EducationTimeline,
  type TimelineFiles,
} from '../educationTimeline.js'

const FIX = path.join(
  process.cwd(),
  'scripts/lib/__tests__/fixtures/education-rollup'
)
const json = (rel: string): unknown =>
  JSON.parse(fs.readFileSync(path.join(FIX, rel), 'utf-8'))
const regionHistory = DistrictRegionHistorySchema.parse(
  json('config/district-region-history.json')
)
const d49 = DistrictReportsDatasetSchema.parse(
  json('snapshots/2026-10-12/district_49_reports.json')
)

/** Every published file of a timeline satisfies the entity contract. */
const valid = (t: EducationTimeline): boolean =>
  [...splitTimeline(t).values()].every(
    f => EducationTimelineEntitySchema.safeParse(f).success
  )

const PY = '2026-2027'
const D1 = '2026-10-10'
const D2 = '2026-10-11'
const D3 = '2026-10-12'

/** The fixture's records, first `n`, as a dataset for district `id`. */
function dataset(id: string, n: number): DistrictReportsDataset {
  const ach = d49.sections.educationAchievements
  if (!ach) throw new Error('fixture has education achievements')
  return {
    ...d49,
    districtId: id,
    sections: {
      ...d49.sections,
      educationAchievements: { ...ach, records: ach.records.slice(0, n) },
    },
  }
}
const recordsOf = (n: number) =>
  (d49.sections.educationAchievements?.records ?? []).slice(0, n)
const rawTotal = (n: number): number =>
  recordsOf(n).reduce((s, r) => s + r.achievementCount, 0)

/** Cumulative states: D85 has no reports on D2. */
const STATES: Record<string, DistrictReportsDataset[]> = {
  [D1]: [dataset('49', 20), dataset('61', 10), dataset('85', 5)],
  [D2]: [dataset('49', 50), dataset('61', 30)],
  [D3]: [dataset('49', 81), dataset('61', 40), dataset('85', 15)],
}
const counts: Record<string, Record<string, number>> = {
  [D1]: { '49': 20, '61': 10, '85': 5 },
  [D2]: { '49': 50, '61': 30 },
  [D3]: { '49': 81, '61': 40, '85': 15 },
}

const build = (dates: string[]): EducationTimeline | null => {
  let t: EducationTimeline | null = null
  for (const date of dates) {
    const rollup = foldReportsDate({
      programYear: PY,
      date,
      reports: STATES[date] ?? [],
      regionHistory,
    })
    t = upsertTimelineDate(t, PY, date, rollup)
  }
  return t
}

const awardsAt = (p: {
  levels: number[]
  dtm: number
  legacy: number
  other: number
}): number => p.levels.reduce((a, b) => a + b, 0) + p.dtm + p.legacy + p.other

describe('consistency with the education rollup across 3 dates', () => {
  const t = build([D1, D2, D3])
  it('validates against the contract', () => {
    expect(t && valid(t)).toBe(true)
    expect(t?.dates).toEqual([D1, D2, D3])
    expect(t?.asOf).toBe(D3)
  })

  for (const date of [D1, D2, D3]) {
    it(`${date}: the world point equals the rollup and the raw records`, () => {
      const rollup = rollUpEducationProgramYear({
        programYear: PY,
        source: 'reports',
        sourceDate: date,
        ledgerFiles: [],
        reports: STATES[date] ?? [],
        districtIds: [],
        regionHistory,
      })
      const p = t?.world.find(x => x.date === date)
      expect(p).toBeDefined()
      if (!p) return
      const w = rollup.world.totals
      expect(awardsAt(p)).toBe(w.awards)
      expect(p.dtm).toBe(w.dtm)
      expect(p.legacy).toBe(w.legacy)
      expect(p.other).toBe(w.other)
      expect(p.levels.reduce((a, b) => a + b, 0)).toBe(w.pathways)
      // Independent of the fold: summed straight from the fixture records.
      const raw = Object.values(counts[date] ?? {}).reduce(
        (s, n) => s + rawTotal(n),
        0
      )
      expect(awardsAt(p)).toBe(raw)
      expect(p.districts).toBe(Object.keys(counts[date] ?? {}).length)
      // Level cells match the rollup's pathways matrix.
      const cells = [0, 0, 0, 0, 0]
      for (const m of Object.values(rollup.world.pathwaysMatrix)) {
        m.forEach((n, i) => (cells[i] = (cells[i] as number) + n))
      }
      expect(p.levels).toEqual(cells)
    })
  }

  it('a district matches the rollup district block on each date', () => {
    for (const date of [D1, D2, D3]) {
      const n = counts[date]?.['49'] ?? 0
      const p = t?.districts['49']?.find(x => x.date === date)
      expect(p && awardsAt(p)).toBe(rawTotal(n))
    }
  })
})

describe('absent, never zero', () => {
  const t = build([D1, D2, D3])
  it('a district with no reports on a date has no point that date', () => {
    expect(t?.districts['85']?.map(p => p.date)).toEqual([D1, D3])
  })
  it('its region has no point that date, and the world counts only the present', () => {
    expect(t?.regions?.['14']?.map(p => p.date)).toEqual([D1, D3])
    expect(t?.world.find(p => p.date === D2)?.districts).toBe(2)
  })
  it('the coverage count is on each aggregate point', () => {
    expect(t?.world.map(p => p.districts)).toEqual([3, 2, 3])
  })
})

describe('upsertTimelineDate', () => {
  it('replaces a date in place and touches no other date', () => {
    const before = build([D1, D2, D3]) as EducationTimeline
    const replaced = upsertTimelineDate(
      before,
      PY,
      D2,
      foldReportsDate({
        programYear: PY,
        date: D2,
        reports: [dataset('49', 60)],
        regionHistory,
      })
    )
    expect(replaced.dates).toEqual([D1, D2, D3])
    expect(replaced.world[0]).toEqual(before.world[0])
    expect(replaced.world[2]).toEqual(before.world[2])
    const p = replaced.world[1]
    expect(p && awardsAt(p)).toBe(rawTotal(60))
    // D61 vanished on the replaced date: absent, not stale.
    expect(replaced.districts['61']?.map(x => x.date)).toEqual([D1, D3])
    expect(valid(replaced)).toBe(true)
  })

  it('is idempotent for the same date', () => {
    const once = build([D1, D2, D3]) as EducationTimeline
    const rollup = foldReportsDate({
      programYear: PY,
      date: D3,
      reports: STATES[D3] ?? [],
      regionHistory,
    })
    expect(upsertTimelineDate(once, PY, D3, rollup)).toEqual(once)
  })

  it('inserts an earlier date in order', () => {
    const t = build([D3, D1, D2])
    expect(t?.dates).toEqual([D1, D2, D3])
    expect(t).toEqual(build([D1, D2, D3]))
  })

  it('keeps the prior year across an update', () => {
    const base = build([D1]) as EducationTimeline
    const withGhost = withPrior(base, ghostFromTimeline(base))
    const next = upsertTimelineDate(
      withGhost,
      PY,
      D2,
      foldReportsDate({
        programYear: PY,
        date: D2,
        reports: STATES[D2] ?? [],
        regionHistory,
      })
    )
    expect(next.prior).toEqual(withGhost.prior)
  })

  it('refuses a date outside the program year', () => {
    expect(() =>
      upsertTimelineDate(
        null,
        PY,
        '2026-06-30',
        foldReportsDate({
          programYear: PY,
          date: D1,
          reports: STATES[D1] ?? [],
          regionHistory,
        })
      )
    ).toThrow(/program year/)
  })

  it('region history null: no region series', () => {
    const rollup = foldReportsDate({
      programYear: PY,
      date: D1,
      reports: STATES[D1] ?? [],
      regionHistory: null,
    })
    const t = upsertTimelineDate(null, PY, D1, rollup)
    expect(t.regions).toBeNull()
  })

  it('a date where no district has an education section adds no date', () => {
    const t = build([D1]) as EducationTimeline
    const empty = foldReportsDate({
      programYear: PY,
      date: D2,
      reports: [],
      regionHistory,
    })
    const same = upsertTimelineDate(t, PY, D2, empty)
    expect(same.dates).toEqual([D1])
  })
})

describe('prior-year ghost', () => {
  it('from the prior year own timeline: day grain, totals per entity', () => {
    const t = build([D1, D2, D3]) as EducationTimeline
    const g = ghostFromTimeline(t)
    expect(g.programYear).toBe(PY)
    expect(g.source).toBe('timeline')
    expect(g.grain).toBe('day')
    expect(g.world.map(x => x.at)).toEqual([D1, D2, D3])
    expect(g.world.map(x => x.total)).toEqual([
      rawTotal(20) + rawTotal(10) + rawTotal(5),
      rawTotal(50) + rawTotal(30),
      rawTotal(81) + rawTotal(40) + rawTotal(15),
    ])
    expect(g.districts['85']?.map(x => x.at)).toEqual([D1, D3])
  })

  describe('from the ledger history: month grain', () => {
    const ledger = EducationLedgerHistoryFileSchema.parse(
      json('raw-education-ledger/2018-2019/district_111.json')
    ) as EducationLedgerHistoryFile
    const g = ghostFromLedger('2018-2019', [ledger], regionHistory)

    it('labels the grain and the source', () => {
      expect(g?.grain).toBe('month')
      expect(g?.source).toBe('ledger-history')
      expect(g?.programYear).toBe('2018-2019')
    })

    it('is a month-end cumulative: non-decreasing, ending at the ledger total', () => {
      const w = g?.world ?? []
      expect(w[0]?.at).toBe('2018-07')
      expect(w.at(-1)?.at).toBe('2019-06')
      expect(w.length).toBe(12)
      w.forEach((p, i) => {
        if (i > 0) expect(p.total).toBeGreaterThanOrEqual(w[i - 1]?.total ?? 0)
      })
      const rollup = rollUpEducationProgramYear({
        programYear: '2018-2019',
        source: 'ledger-history',
        sourceDate: null,
        ledgerFiles: [ledger],
        reports: [],
        districtIds: [],
        regionHistory,
      })
      expect(w.at(-1)?.total).toBe(rollup.world.totals.awards)
      expect(w.at(-1)?.total).toBe(
        ledger.records.reduce((s, r) => s + r.achievementCount, 0)
      )
    })

    it('a no-data ledger is null', () => {
      const nodata = EducationLedgerHistoryFileSchema.parse(
        json('raw-education-ledger/2003-2004/district_17.json')
      )
      expect(ghostFromLedger('2003-2004', [nodata], regionHistory)).toBeNull()
    })
  })

  it('a timeline carrying a ghost still validates', () => {
    const base = build([D1, D2, D3]) as EducationTimeline
    const prior = ghostFromTimeline(base)
    const next = {
      ...base,
      programYear: '2027-2028',
      asOf: '2027-10-01',
      dates: ['2027-10-01'],
      world: [{ ...base.world[0]!, date: '2027-10-01' }],
      regions: null,
      districts: {},
      prior,
    }
    expect(valid(next)).toBe(true)
  })
})

describe('timelineIndexRow', () => {
  it('names the PY prefix, asOf, date count and the ghost grain', () => {
    const t = build([D1, D3]) as EducationTimeline
    expect(timelineIndexRow(t)).toEqual({
      programYear: PY,
      prefix: 'derived/education-timeline/2026-2027',
      asOf: D3,
      dates: 2,
      priorGrain: null,
    })
    const g = withPrior(t, ghostFromTimeline(t))
    expect(timelineIndexRow(g).priorGrain).toBe('day')
  })
})

describe('one object per entity (split and join)', () => {
  const t = build([D1, D2, D3]) as EducationTimeline
  it('splits into the world, each region and each district', () => {
    const files = splitTimeline(t)
    expect([...files.keys()].sort()).toEqual([
      'district-49.json',
      'district-61.json',
      'district-85.json',
      'region-01.json',
      'region-05.json',
      'region-14.json',
      'world.json',
    ])
    for (const f of files.values()) {
      expect(EducationTimelineEntitySchema.safeParse(f).success).toBe(true)
    }
  })

  it('a file holds only its own entity: absent dates stay absent', () => {
    const files = splitTimeline(t)
    expect(files.get('district-85.json')?.points.map(p => p.date)).toEqual([
      D1,
      D3,
    ])
    expect(files.get('district-85.json')?.asOf).toBe(D3)
    expect(files.get('world.json')?.points.map(p => p.date)).toEqual([
      D1,
      D2,
      D3,
    ])
    expect(files.get('region-01.json')?.entity).toEqual({
      kind: 'region',
      id: '01',
    })
  })

  it('join(split(t)) is t, with and without a prior year', () => {
    expect(joinTimeline(splitTimeline(t))).toEqual(t)
    const g = withPrior(t, ghostFromTimeline(t))
    expect(joinTimeline(splitTimeline(g))).toEqual(g)
  })

  it('each file carries its own ghost series; an entity the prior lacked has none', () => {
    const prior = ghostFromTimeline(build([D1]) as EducationTimeline)
    const files = splitTimeline(withPrior(t, prior))
    expect(files.get('district-49.json')?.prior).toMatchObject({
      programYear: PY,
      source: 'timeline',
      grain: 'day',
      points: [{ at: D1 }],
    })
    expect(files.get('world.json')?.prior?.points).toHaveLength(1)
    // D61 and D85 reported on D1 too; make a prior without D85.
    const noD85 = ghostFromTimeline(build([D2]) as EducationTimeline)
    expect(
      splitTimeline(withPrior(t, noD85)).get('district-85.json')?.prior
    ).toBeNull()
  })

  it('a world-only set (an index-row stub) joins to a bundle', () => {
    const world = splitTimeline(t).get('world.json')
    if (!world) throw new Error('world file')
    const j = joinTimeline(new Map([['world.json', world]]))
    expect(j?.dates).toEqual([D1, D2, D3])
    expect(j?.districts).toEqual({})
  })

  it('an empty set joins to null', () => {
    expect(joinTimeline(new Map())).toBeNull()
  })
})

describe('planTimelineUpdates (the daily, incremental step)', () => {
  const rollupAt = (programYear: string, date: string, n = 20) =>
    foldReportsDate({
      programYear,
      date,
      reports: [{ ...dataset('49', n), programYear }],
      regionHistory,
    })
  const ledgerRollup = rollUpEducationProgramYear({
    programYear: '2018-2019',
    source: 'ledger-history',
    sourceDate: null,
    ledgerFiles: [],
    reports: [],
    districtIds: ['111'],
    regionHistory,
  })
  const filesOf = (dates: string[]): TimelineFiles =>
    splitTimeline(build(dates) as EducationTimeline)

  it('seeds the current PY (its prefix was consulted, empty), never a ledger PY', () => {
    const r = planTimelineUpdates(
      [ledgerRollup, rollupAt(PY, D3)],
      new Map([[PY, new Map()]]),
      PY
    )
    expect(r.written.map(w => w.programYear)).toEqual([PY])
    expect([...(r.written[0]?.files.keys() ?? [])].sort()).toEqual([
      'district-49.json',
      'region-01.json',
      'world.json',
    ])
    expect(r.rows.map(x => x.programYear)).toEqual([PY])
  })

  it('does nothing for a PY whose prefix was never consulted (no seeding over history)', () => {
    const r = planTimelineUpdates([rollupAt(PY, D3)], new Map(), PY)
    expect(r.written).toEqual([])
    expect(r.skipped).toEqual([{ programYear: PY, reason: expect.any(String) }])
  })

  it('appends today and writes only the files whose data changed', () => {
    const existing = filesOf([D1, D2])
    // Only D49 reports on D3: D61, D85 and their regions are untouched.
    const r = planTimelineUpdates(
      [rollupAt(PY, D3, 81)],
      new Map([[PY, existing]]),
      PY
    )
    const w = r.written[0]
    expect([...(w?.files.keys() ?? [])].sort()).toEqual([
      'district-49.json',
      'region-01.json',
      'world.json',
    ])
    expect(w?.files.get('district-49.json')?.points.map(p => p.date)).toEqual([
      D1,
      D2,
      D3,
    ])
    expect(w?.files.get('district-49.json')?.points.slice(0, 2)).toEqual(
      existing.get('district-49.json')?.points
    )
  })

  it('re-running the same day writes nothing', () => {
    const existing = filesOf([D1, D2, D3])
    const r = planTimelineUpdates(
      [
        foldReportsDate({
          programYear: PY,
          date: D3,
          reports: STATES[D3] ?? [],
          regionHistory,
        }),
      ],
      new Map([[PY, existing]]),
      PY
    )
    expect(r.written).toEqual([])
  })

  describe('a re-fold that empties an entity file (#3320)', () => {
    // Every district reported on D3 in the first fold; the re-fold of D3
    // has only D49, so D61, D85 and their regions have no point left.
    const existing = () => filesOf([D3])
    const refold = () =>
      planTimelineUpdates(
        [rollupAt(PY, D3, 81)],
        new Map([[PY, existing()]]),
        PY
      )

    it('names the emptied files for removal, and only those', () => {
      const r = refold()
      expect(r.removed).toEqual([
        {
          programYear: PY,
          files: [
            'district-61.json',
            'district-85.json',
            'region-05.json',
            'region-14.json',
          ],
        },
      ])
      const written = [...(r.written[0]?.files.keys() ?? [])]
      for (const name of r.removed[0]?.files ?? []) {
        expect(written).not.toContain(name)
      }
    })

    it('a second fold over the result does not bring the stale point back', () => {
      const first = refold()
      const gone = new Set(first.removed.flatMap(x => x.files))
      const stored: TimelineFiles = new Map(
        [...existing(), ...(first.written[0]?.files ?? [])].filter(
          ([name]) => !gone.has(name)
        )
      )
      const second = planTimelineUpdates(
        [rollupAt(PY, D3, 81)],
        new Map([[PY, stored]]),
        PY
      )
      expect(second.written).toEqual([])
      expect(second.removed).toEqual([])
      expect([...stored.keys()].sort()).toEqual([
        'district-49.json',
        'region-01.json',
        'world.json',
      ])
    })

    // #3431: a partial collection. The rankings still name D61, but its
    // reports file is missing on D3. That is not a dropped district, so its
    // file and ghost stay. D85, which the rankings no longer name, goes.
    it('keeps the file and ghost of a district the rankings still name but whose file is missing (#3431)', () => {
      const PRIOR = '2025-2026'
      const prior = splitTimeline(
        upsertTimelineDate(
          null,
          PRIOR,
          '2025-10-12',
          foldReportsDate({
            programYear: PRIOR,
            date: '2025-10-12',
            reports: [
              { ...dataset('49', 10), programYear: PRIOR },
              { ...dataset('61', 10), programYear: PRIOR },
              { ...dataset('85', 10), programYear: PRIOR },
            ],
            regionHistory,
          })
        )
      )
      const stored = splitTimeline(
        withPrior(
          build([D3]) as EducationTimeline,
          ghostFromTimeline(joinTimeline(prior) as EducationTimeline)
        )
      )
      const partial = rollUpEducationProgramYear({
        programYear: PY,
        source: 'reports',
        sourceDate: D3,
        ledgerFiles: [],
        reports: [{ ...dataset('49', 81), programYear: PY }],
        districtIds: ['49', '61'],
        regionHistory,
      })
      expect(partial.districts['61']).toMatchObject({
        status: 'not-available',
        reason: 'no-file',
      })
      const r = planTimelineUpdates([partial], new Map([[PY, stored]]), PY)
      expect(r.removed).toEqual([
        { programYear: PY, files: ['district-85.json', 'region-14.json'] },
      ])
      const d61 =
        r.written
          .find(x => x.programYear === PY)
          ?.files.get('district-61.json') ?? stored.get('district-61.json')
      expect(d61?.points).toEqual(stored.get('district-61.json')?.points)
      expect(d61?.prior).not.toBeNull()
      expect(d61?.prior).toEqual(stored.get('district-61.json')?.prior)
    })

    it('never names a file of a PY it does not write, nor of a blocked PY', () => {
      const other = '2025-2026'
      // The prior year has a district (61) that nobody reports this year.
      const prior = splitTimeline(
        upsertTimelineDate(
          null,
          other,
          '2025-10-12',
          foldReportsDate({
            programYear: other,
            date: '2025-10-12',
            reports: [{ ...dataset('61', 10), programYear: other }],
            regionHistory,
          })
        )
      )
      const r = planTimelineUpdates(
        [rollupAt(PY, D3, 81)],
        new Map<string, TimelineFiles>([
          [PY, existing()],
          [other, prior],
        ]),
        PY
      )
      expect(r.removed.map(x => x.programYear)).toEqual([PY])
      const blocked = planTimelineUpdates(
        [rollupAt(PY, D3, 81)],
        new Map([[PY, existing()]]),
        PY,
        new Set([PY])
      )
      expect(blocked.removed).toEqual([])
    })
  })

  it('touches only the current PY, even if an older reports PY rolled up', () => {
    const old = rollupAt('2025-2026', '2026-06-30')
    const r = planTimelineUpdates(
      [old, rollupAt(PY, D3)],
      new Map([[PY, new Map()]]),
      PY
    )
    expect(r.written.map(w => w.programYear)).toEqual([PY])
  })

  it('a seeded year takes its ghost from the prior year files', () => {
    const prior = splitTimeline(
      upsertTimelineDate(
        null,
        '2025-2026',
        '2025-10-12',
        rollupAt('2025-2026', '2025-10-12')
      )
    )
    const r = planTimelineUpdates(
      [rollupAt(PY, D3)],
      new Map([
        [PY, new Map()],
        ['2025-2026', prior],
      ]),
      PY
    )
    expect(r.written[0]?.files.get('world.json')?.prior).toMatchObject({
      programYear: '2025-2026',
      grain: 'day',
    })
    expect(r.rows.map(x => x.programYear)).toEqual(['2025-2026', PY])
    expect(r.rows[1]?.priorGrain).toBe('day')
  })

  it('names a PY known only by its world file in the index rows', () => {
    const world = splitTimeline(build([D1]) as EducationTimeline).get(
      'world.json'
    )
    if (!world) throw new Error('world file')
    const r = planTimelineUpdates(
      [],
      new Map([['2025-2026', new Map([['world.json', world]])]]),
      PY
    )
    expect(r.written).toEqual([])
    expect(r.rows.map(x => x.asOf)).toEqual([D1])
  })

  it('a date with no available district is skipped and named, never fatal', () => {
    const none = foldReportsDate({
      programYear: PY,
      date: D3,
      reports: [],
      regionHistory,
    })
    const r = planTimelineUpdates([none], new Map([[PY, new Map()]]), PY)
    expect(r.written).toEqual([])
    expect(r.skipped).toEqual([{ programYear: PY, reason: expect.any(String) }])
  })

  it('a blocked (unreadable) PY is left alone and not named', () => {
    const r = planTimelineUpdates(
      [rollupAt(PY, D3)],
      new Map([[PY, filesOf([D1])]]),
      PY,
      new Set([PY])
    )
    expect(r.written).toEqual([])
    expect(r.rows).toEqual([])
  })

  describe('a ghost for every entity, whenever its prior-year file exists (review fix 1)', () => {
    const PRIOR = '2025-2026'
    const multi = (
      programYear: string,
      date: string,
      ns: Record<string, number>
    ) =>
      foldReportsDate({
        programYear,
        date,
        reports: Object.entries(ns).map(([id, n]) => ({
          ...dataset(id, n),
          programYear,
        })),
        regionHistory,
      })
    const priorFiles = (): TimelineFiles =>
      splitTimeline(
        upsertTimelineDate(
          null,
          PRIOR,
          '2025-10-12',
          multi(PRIOR, '2025-10-12', { '49': 30, '61': 10, '85': 5 })
        )
      )
    const merged = (
      base: TimelineFiles,
      written: Map<string, EducationTimelineEntity> | undefined
    ): TimelineFiles => new Map([...base, ...(written ?? [])])

    it('a district that first reports on day 10 gets its prior-year series', () => {
      const day1 = planTimelineUpdates(
        [multi(PY, D1, { '49': 20 })],
        new Map<string, TimelineFiles>([
          [PY, new Map()],
          [PRIOR, priorFiles()],
        ]),
        PY
      )
      const stored = merged(new Map(), day1.written[0]?.files)
      expect(stored.get('district-49.json')?.prior).not.toBeNull()
      expect(stored.has('district-61.json')).toBe(false)
      const day10 = planTimelineUpdates(
        [multi(PY, D2, { '49': 50, '61': 30 })],
        new Map([
          [PY, stored],
          [PRIOR, priorFiles()],
        ]),
        PY
      )
      const fresh = day10.written[0]?.files.get('district-61.json')
      expect(fresh?.prior).toMatchObject({
        programYear: PRIOR,
        source: 'timeline',
        grain: 'day',
      })
      expect(fresh?.prior?.points).toEqual(
        priorFiles()
          .get('district-61.json')
          ?.points.map(p => ({ at: p.date, total: awardsAt(p) }))
      )
    })

    it('a prior-year timeline that appears after seeding is attached, even to an entity not reporting today', () => {
      const seeded = planTimelineUpdates(
        [multi(PY, D1, { '49': 20, '85': 5 })],
        new Map([[PY, new Map()]]),
        PY
      )
      const stored = merged(new Map(), seeded.written[0]?.files)
      expect(stored.get('district-85.json')?.prior).toBeNull()
      // Next day only D49 reports; the prior year's files have since appeared.
      const next = planTimelineUpdates(
        [multi(PY, D2, { '49': 50 })],
        new Map([
          [PY, stored],
          [PRIOR, priorFiles()],
        ]),
        PY
      )
      const w = next.written[0]?.files
      expect(w?.get('district-85.json')?.prior?.programYear).toBe(PRIOR)
      expect(w?.get('district-49.json')?.prior?.programYear).toBe(PRIOR)
    })

    it('names the entity files still without a ghost and without a prior-year file read', () => {
      const r = planTimelineUpdates(
        [multi(PY, D1, { '49': 20, '85': 5 })],
        new Map([[PY, new Map()]]),
        PY
      )
      expect(r.needsPrior).toEqual([
        'district-49.json',
        'district-85.json',
        'region-01.json',
        'region-14.json',
        'world.json',
      ])
    })

    it('does not name an entity whose prior-year file was read', () => {
      const r = planTimelineUpdates(
        [multi(PY, D1, { '49': 20, '85': 5 })],
        new Map<string, TimelineFiles>([
          [PY, new Map()],
          [PRIOR, priorFiles()],
        ]),
        PY
      )
      // The prior year has no region-01 file (D49 was in region 02 then).
      expect(r.needsPrior).toEqual(['region-01.json'])
    })
  })

  describe('a blocked PY keeps its index row (review fix 2)', () => {
    const row = {
      programYear: PY,
      prefix: `derived/education-timeline/${PY}`,
      asOf: D1,
      dates: 1,
      priorGrain: null,
    }
    it('carries the previous index row forward and writes nothing', () => {
      const r = planTimelineUpdates(
        [rollupAt(PY, D3)],
        new Map([[PY, filesOf([D1])]]),
        PY,
        new Set([PY]),
        [row]
      )
      expect(r.written).toEqual([])
      expect(r.rows).toEqual([row])
    })
    it('carries only the blocked PY row; other PYs are named from their own files', () => {
      const other = {
        ...row,
        programYear: '2025-2026',
        prefix: 'derived/education-timeline/2025-2026',
      }
      const r = planTimelineUpdates(
        [],
        new Map([
          [PY, filesOf([D1])],
          [
            '2025-2026',
            new Map([['world.json', filesOf([D1]).get('world.json') as never]]),
          ],
        ]),
        PY,
        new Set(['2025-2026']),
        [row, other]
      )
      expect(r.rows.map(x => x.programYear)).toEqual(['2025-2026', PY])
      expect(r.rows[0]).toEqual(other)
    })
  })

  describe('rollover and region moves (review fix 4)', () => {
    const NEXT = '2027-2028'
    const at = (programYear: string, date: string, n: number) =>
      foldReportsDate({
        programYear,
        date,
        reports: [{ ...dataset('49', n), programYear }],
        regionHistory,
      })

    it('when the current PY switches, the old PY stays frozen and the new one is seeded with its ghost', () => {
      const old = splitTimeline(
        upsertTimelineDate(null, PY, '2027-06-30', at(PY, '2027-06-30', 81))
      )
      const r = planTimelineUpdates(
        // The ended year still rolls up (its June close), the new one has its first date.
        [at(PY, '2027-06-30', 81), at(NEXT, '2027-07-31', 10)],
        new Map([
          [NEXT, new Map()],
          [PY, old],
        ]),
        NEXT
      )
      expect(r.written.map(w => w.programYear)).toEqual([NEXT])
      expect(r.rows.map(x => x.programYear)).toEqual([PY, NEXT])
      expect(r.rows[0]?.asOf).toBe('2027-06-30')
      const first = r.written[0]?.files.get('district-49.json')
      expect(first?.prior?.programYear).toBe(PY)
      expect(first?.prior?.points.at(-1)?.total).toBe(rawTotal(81))
    })

    it('a district that moves region between dates leaves each region only the dates it was in', () => {
      const moved = {
        ...regionHistory,
        districts: {
          ...regionHistory.districts,
          '49': {
            ...regionHistory.districts['49'],
            byProgramYear: {
              ...regionHistory.districts['49']?.byProgramYear,
              [PY]: '05',
            },
          },
        },
      } as typeof regionHistory
      const fold = (date: string, h: typeof regionHistory) =>
        foldReportsDate({
          programYear: PY,
          date,
          reports: [dataset('49', date === D1 ? 20 : 50)],
          regionHistory: h,
        })
      const day1 = upsertTimelineDate(null, PY, D1, fold(D1, regionHistory))
      const day2 = upsertTimelineDate(day1, PY, D2, fold(D2, moved))
      const files = splitTimeline(day2)
      expect(files.get('region-01.json')?.points.map(p => p.date)).toEqual([D1])
      expect(files.get('region-05.json')?.points.map(p => p.date)).toEqual([D2])
      expect(files.get('district-49.json')?.points.map(p => p.date)).toEqual([
        D1,
        D2,
      ])
      expect(files.get('world.json')?.points.map(p => p.date)).toEqual([D1, D2])
      expect(valid(day2)).toBe(true)
    })
  })

  describe('a late re-collection of the prior year close (#3321)', () => {
    const PRIOR = '2025-2026'
    const LAST = '2026-06-29'
    const CLOSE = '2026-06-30'
    const priorStored = (): TimelineFiles =>
      splitTimeline(
        upsertTimelineDate(null, PRIOR, LAST, rollupAt(PRIOR, LAST, 30))
      )
    const worldOnly = (): TimelineFiles =>
      new Map([['world.json', priorStored().get('world.json') as never]])
    const today = () => rollupAt(PY, D3, 81)
    const late = () => rollupAt(PRIOR, CLOSE, 81)
    const plan = (prior: TimelineFiles, full: ReadonlySet<string>) =>
      planTimelineUpdates(
        [late(), today()],
        new Map<string, TimelineFiles>([
          [PY, filesOf([D1, D2])],
          [PRIOR, prior],
        ]),
        PY,
        new Set(),
        [],
        full
      )
    /** The new year's files, minus their ghost, once the plan's writes land. */
    const minusGhostAfter = (
      r: ReturnType<typeof planTimelineUpdates>,
      stored: TimelineFiles
    ) => {
      const out = new Map(stored)
      for (const [name, f] of r.written.find(x => x.programYear === PY)
        ?.files ?? [])
        out.set(name, f)
      return new Map(
        [...out].map(([name, f]) => [name, { ...f, prior: undefined }])
      )
    }

    it('upserts the close into the prior year, read in full, when it is newer than its asOf', () => {
      const r = plan(priorStored(), new Set([PRIOR]))
      const w = r.written.find(x => x.programYear === PRIOR)?.files
      expect(w?.get('world.json')?.points.map(p => p.date)).toEqual([
        LAST,
        CLOSE,
      ])
      expect(w?.get('district-49.json')?.points.at(-1)).toMatchObject({
        date: CLOSE,
      })
      expect(awardsAt(w?.get('district-49.json')?.points.at(-1) as never)).toBe(
        rawTotal(81)
      )
      expect(r.rows.find(x => x.programYear === PRIOR)).toMatchObject({
        asOf: CLOSE,
        dates: 2,
      })
      expect(r.needsFull).toEqual([])
    })

    // #3367 changed this: the new year's ghosts now follow the refolded
    // prior year, so only its points must match a run without the close.
    it('leaves the new year points as they would be without the late close', () => {
      const without = planTimelineUpdates(
        [today()],
        new Map<string, TimelineFiles>([
          [PY, filesOf([D1, D2])],
          [PRIOR, priorStored()],
        ]),
        PY
      )
      const r = plan(priorStored(), new Set([PRIOR]))
      expect(minusGhostAfter(r, filesOf([D1, D2]))).toEqual(
        minusGhostAfter(without, filesOf([D1, D2]))
      )
      expect(r.needsPrior).toEqual(without.needsPrior)
      expect(r.removed).toEqual(without.removed)
    })

    it('a prior year read only by its world.json is not written: it is named for a full read', () => {
      const r = plan(worldOnly(), new Set())
      expect(r.written.map(x => x.programYear)).toEqual([PY])
      expect(r.needsFull).toEqual([PRIOR])
      expect(r.rows.find(x => x.programYear === PRIOR)?.asOf).toBe(LAST)
    })

    // #3367 changed this: a same-date close with new totals is refolded, so
    // "nothing" now needs the same totals (or an older date).
    it('a close at the stored asOf with the same totals writes nothing and asks for nothing', () => {
      const stored = splitTimeline(
        upsertTimelineDate(null, PRIOR, CLOSE, rollupAt(PRIOR, CLOSE, 81))
      )
      const r = plan(stored, new Set())
      expect(r.written.map(x => x.programYear)).toEqual([PY])
      expect(r.needsFull).toEqual([])
    })

    it('a rollup older than the stored asOf writes nothing and asks for nothing', () => {
      const stored = splitTimeline(
        upsertTimelineDate(null, PRIOR, CLOSE, rollupAt(PRIOR, CLOSE, 30))
      )
      const r = planTimelineUpdates(
        [rollupAt(PRIOR, LAST, 81), today()],
        new Map<string, TimelineFiles>([
          [PY, filesOf([D1, D2])],
          [PRIOR, stored],
        ]),
        PY,
        new Set(),
        [],
        new Set([PRIOR])
      )
      expect(r.written.map(x => x.programYear)).toEqual([PY])
      expect(r.needsFull).toEqual([])
    })

    it('never seeds a prior year with no stored timeline, nor touches a blocked one', () => {
      const none = planTimelineUpdates(
        [late(), today()],
        new Map<string, TimelineFiles>([[PY, filesOf([D1, D2])]]),
        PY,
        new Set(),
        [],
        new Set([PRIOR])
      )
      expect(none.written.map(x => x.programYear)).toEqual([PY])
      expect(none.needsFull).toEqual([])
      const blocked = planTimelineUpdates(
        [late(), today()],
        new Map<string, TimelineFiles>([
          [PY, filesOf([D1, D2])],
          [PRIOR, priorStored()],
        ]),
        PY,
        new Set([PRIOR]),
        [],
        new Set([PRIOR])
      )
      expect(blocked.written.map(x => x.programYear)).toEqual([PY])
      expect(blocked.needsFull).toEqual([])
    })

    it('names no prior-year file for removal', () => {
      const r = plan(priorStored(), new Set([PRIOR]))
      expect(r.removed.every(x => x.programYear === PY)).toBe(true)
    })

    describe('the ghost copy and a same-date re-collection (#3367)', () => {
      /** The new year as an earlier run left it: ghosts from LAST. */
      const ghosted = (): TimelineFiles =>
        splitTimeline(
          withPrior(
            build([D1, D2]) as EducationTimeline,
            ghostFromTimeline(joinTimeline(priorStored()) as EducationTimeline)
          )
        )
      const newYear = (r: ReturnType<typeof planTimelineUpdates>) =>
        r.written.find(x => x.programYear === PY)?.files

      it('refreshes the new year ghost from the refolded prior year in the same run', () => {
        const r = planTimelineUpdates(
          [late(), today()],
          new Map<string, TimelineFiles>([
            [PY, ghosted()],
            [PRIOR, priorStored()],
          ]),
          PY,
          new Set(),
          [],
          new Set([PRIOR])
        )
        for (const name of ['world.json', 'district-49.json']) {
          const ghost = newYear(r)?.get(name)?.prior
          expect(
            ghost?.points.map(p => p.at),
            name
          ).toEqual([LAST, CLOSE])
          expect(ghost?.points.at(-1)?.total, name).toBe(rawTotal(81))
        }
      })

      it('refreshes a ghost even on a file whose points did not change', () => {
        // D61 reports in the prior year but not today, so its new-year
        // points stay as they are while its ghost must still move.
        const both = (date: string, n: number) =>
          foldReportsDate({
            programYear: PRIOR,
            date,
            reports: [
              { ...dataset('49', n), programYear: PRIOR },
              { ...dataset('61', n), programYear: PRIOR },
            ],
            regionHistory,
          })
        const prior = splitTimeline(
          upsertTimelineDate(null, PRIOR, LAST, both(LAST, 30))
        )
        const current = splitTimeline(
          withPrior(
            build([D1, D2]) as EducationTimeline,
            ghostFromTimeline(joinTimeline(prior) as EducationTimeline)
          )
        )
        const r = planTimelineUpdates(
          [both(CLOSE, 81), today()],
          new Map<string, TimelineFiles>([
            [PY, current],
            [PRIOR, prior],
          ]),
          PY,
          new Set(),
          [],
          new Set([PRIOR])
        )
        const d61 = newYear(r)?.get('district-61.json')
        expect(d61?.points).toEqual(current.get('district-61.json')?.points)
        expect(d61?.prior?.points.map(p => p.at)).toEqual([LAST, CLOSE])
      })

      it('a new year entity with no ghost takes the refolded prior file', () => {
        const r = plan(priorStored(), new Set([PRIOR]))
        expect(
          newYear(r)
            ?.get('world.json')
            ?.prior?.points.map(p => p.at)
        ).toEqual([LAST, CLOSE])
      })

      it('a run whose current fold was skipped leaves a stale ghost that the next run refreshes', () => {
        // Run 1: the prior year is refolded, but no current-year rollup
        // came, so the new year's files keep the LAST ghost.
        const run1 = planTimelineUpdates(
          [late()],
          new Map<string, TimelineFiles>([
            [PY, ghosted()],
            [PRIOR, priorStored()],
          ]),
          PY,
          new Set(),
          [],
          new Set([PRIOR])
        )
        expect(newYear(run1)).toBeUndefined()
        const prior = new Map(priorStored())
        for (const [name, f] of run1.written.find(x => x.programYear === PRIOR)
          ?.files ?? [])
          prior.set(name, f)
        // Run 2: the prior year already matches its rollup.
        const world = new Map([
          ['world.json', prior.get('world.json') as EducationTimelineEntity],
        ])
        const run2 = (files: TimelineFiles, full: ReadonlySet<string>) =>
          planTimelineUpdates(
            [late(), today()],
            new Map<string, TimelineFiles>([
              [PY, ghosted()],
              [PRIOR, files],
            ]),
            PY,
            new Set(),
            [],
            full
          )
        expect(run2(world, new Set()).needsFull).toEqual([PRIOR])
        const r = run2(prior, new Set([PRIOR]))
        expect(r.written.map(x => x.programYear)).toEqual([PY])
        for (const name of ['world.json', 'district-49.json']) {
          expect(
            newYear(r)
              ?.get(name)
              ?.prior?.points.map(p => p.at),
            name
          ).toEqual([LAST, CLOSE])
        }
        expect(r.needsFull).toEqual([])
      })

      it('leaves the ghost alone when the prior year is not refolded', () => {
        const r = planTimelineUpdates(
          [today()],
          new Map<string, TimelineFiles>([
            [PY, ghosted()],
            [PRIOR, priorStored()],
          ]),
          PY
        )
        expect(
          newYear(r)
            ?.get('world.json')
            ?.prior?.points.map(p => p.at)
        ).toEqual([LAST])
      })

      const sameDate = () =>
        splitTimeline(
          upsertTimelineDate(null, PRIOR, CLOSE, rollupAt(PRIOR, CLOSE, 30))
        )

      it('a close at the stored asOf with new totals is named for a full read', () => {
        const r = plan(sameDate(), new Set())
        expect(r.written.map(x => x.programYear)).toEqual([PY])
        expect(r.needsFull).toEqual([PRIOR])
      })

      it('a close at the stored asOf with new totals is refolded over a full read', () => {
        const r = plan(sameDate(), new Set([PRIOR]))
        const w = r.written.find(x => x.programYear === PRIOR)?.files
        const world = w?.get('world.json')?.points
        expect(world?.map(p => p.date)).toEqual([CLOSE])
        expect(awardsAt(world?.at(-1) as never)).toBe(rawTotal(81))
        expect(r.rows.find(x => x.programYear === PRIOR)).toMatchObject({
          asOf: CLOSE,
          dates: 1,
        })
        expect(r.needsFull).toEqual([])
      })

      it('the same-date refold refreshes the new year ghost too', () => {
        const r = plan(sameDate(), new Set([PRIOR]))
        expect(newYear(r)?.get('world.json')?.prior?.points).toEqual([
          { at: CLOSE, total: rawTotal(81) },
        ])
      })
    })

    describe('a ghost that disagrees with the prior year rollup (#3399)', () => {
      type Plan = ReturnType<typeof planTimelineUpdates>
      /** The prior year's rollup for one date, with D49 and D61. */
      const pair = (date: string, n49: number, n61: number) =>
        foldReportsDate({
          programYear: PRIOR,
          date,
          reports: [
            { ...dataset('49', n49), programYear: PRIOR },
            { ...dataset('61', n61), programYear: PRIOR },
          ],
          regionHistory,
        })
      const priorAt = (date: string, n49: number, n61: number): TimelineFiles =>
        splitTimeline(
          upsertTimelineDate(null, PRIOR, date, pair(date, n49, n61))
        )
      /** The new year as an earlier run left it: ghosts copied from `prior`. */
      const ghostedFrom = (prior: TimelineFiles): TimelineFiles =>
        splitTimeline(
          withPrior(
            build([D1, D2]) as EducationTimeline,
            ghostFromTimeline(joinTimeline(prior) as EducationTimeline)
          )
        )
      const worldOf = (files: TimelineFiles): TimelineFiles =>
        new Map([
          ['world.json', files.get('world.json') as EducationTimelineEntity],
        ])
      /** `stored` once the plan's writes for `py` land (only `only`, if set). */
      const landed = (
        stored: TimelineFiles,
        r: Plan,
        py: string,
        only?: string[]
      ): TimelineFiles => {
        const out = new Map(stored)
        for (const [name, f] of r.written.find(x => x.programYear === py)
          ?.files ?? []) {
          if (!only || only.includes(name)) out.set(name, f)
        }
        return out
      }
      const run = (
        rollups: ReturnType<typeof pair>[],
        current: TimelineFiles,
        prior: TimelineFiles,
        full: ReadonlySet<string> = new Set(),
        blocked: ReadonlySet<string> = new Set(),
        unreadable: ReadonlyMap<string, ReadonlySet<string>> = new Map()
      ): Plan =>
        planTimelineUpdates(
          rollups,
          new Map<string, TimelineFiles>([
            [PY, current],
            [PRIOR, prior],
          ]),
          PY,
          blocked,
          [],
          full,
          unreadable
        )
      const ghostOf = (r: Plan, name: string) =>
        r.written.find(x => x.programYear === PY)?.files.get(name)?.prior
          ?.points

      it('case 1: new-year files a partial upload left with the old ghost are read for and refreshed', () => {
        const prior = priorAt(LAST, 30, 30)
        const current = ghostedFrom(prior)
        const close = pair(CLOSE, 81, 40)
        const run1 = run([close, today()], current, prior, new Set([PRIOR]))
        // Every prior-year file lands; of the new year's, only world.json.
        const prior2 = landed(prior, run1, PRIOR)
        const current2 = landed(current, run1, PY, ['world.json'])
        expect(
          current2.get('district-61.json')?.prior?.points.map(p => p.at)
        ).toEqual([LAST])
        expect(
          run([close, today()], current2, worldOf(prior2)).needsFull
        ).toEqual([PRIOR])
        const r = run([close, today()], current2, prior2, new Set([PRIOR]))
        expect(ghostOf(r, 'district-61.json')).toEqual([
          { at: LAST, total: rawTotal(30) },
          { at: CLOSE, total: rawTotal(40) },
        ])
        expect(r.needsFull).toEqual([])
      })

      it('once every file has landed, the next run asks for no full read', () => {
        const prior = priorAt(LAST, 30, 30)
        const current = ghostedFrom(prior)
        const close = pair(CLOSE, 81, 40)
        const run1 = run([close, today()], current, prior, new Set([PRIOR]))
        const r = run(
          [close, today()],
          landed(current, run1, PY),
          worldOf(landed(prior, run1, PRIOR))
        )
        expect(r.needsFull).toEqual([])
      })

      it('case 2: awards that move between districts, the world unchanged, are read for and refolded', () => {
        const prior = priorAt(CLOSE, 30, 81)
        const current = ghostedFrom(prior)
        const moved = pair(CLOSE, 81, 30)
        // The world point is the same: only the districts differ.
        expect(
          splitTimeline(upsertTimelineDate(null, PRIOR, CLOSE, moved)).get(
            'world.json'
          )?.points
        ).toEqual(prior.get('world.json')?.points)
        expect(
          run([moved, today()], current, worldOf(prior)).needsFull
        ).toEqual([PRIOR])
        const r = run([moved, today()], current, prior, new Set([PRIOR]))
        const w = r.written.find(x => x.programYear === PRIOR)?.files
        expect(
          awardsAt(w?.get('district-49.json')?.points.at(-1) as never)
        ).toBe(rawTotal(81))
        expect(
          awardsAt(w?.get('district-61.json')?.points.at(-1) as never)
        ).toBe(rawTotal(30))
        expect(ghostOf(r, 'district-49.json')).toEqual([
          { at: CLOSE, total: rawTotal(81) },
        ])
        expect(ghostOf(r, 'district-61.json')).toEqual([
          { at: CLOSE, total: rawTotal(30) },
        ])
        expect(r.needsFull).toEqual([])
      })

      it('case 3: an unreadable prior-year file is left alone, the rest is refreshed, and the next run asks for no full read', () => {
        const prior = priorAt(LAST, 30, 30)
        const current = ghostedFrom(prior)
        const close = pair(CLOSE, 81, 40)
        const bad = 'district-61.json'
        const readable = new Map([...prior].filter(([name]) => name !== bad))
        const r = run(
          [close, today()],
          current,
          readable,
          new Set([PRIOR]),
          new Set([PRIOR]),
          new Map([[PRIOR, new Set([bad])]])
        )
        const w = r.written.find(x => x.programYear === PRIOR)?.files
        expect(w?.get('world.json')?.points.map(p => p.date)).toEqual([
          LAST,
          CLOSE,
        ])
        expect(w?.has(bad)).toBe(false)
        expect(ghostOf(r, 'world.json')?.at(-1)).toEqual({
          at: CLOSE,
          total: rawTotal(81) + rawTotal(40),
        })
        // Its new-year ghost takes the rollup's total for the close.
        expect(ghostOf(r, bad)).toEqual([
          { at: LAST, total: rawTotal(30) },
          { at: CLOSE, total: rawTotal(40) },
        ])
        expect(r.blockedRefresh).toEqual([
          { programYear: PRIOR, reason: expect.stringContaining(bad) },
        ])
        const next = run(
          [close, today()],
          landed(current, r, PY),
          worldOf(landed(readable, r, PRIOR))
        )
        expect(next.needsFull).toEqual([])
      })

      it('a blocked current year with a disagreeing ghost asks for no full read (#3411)', () => {
        const prior = priorAt(CLOSE, 30, 81)
        const current = ghostedFrom(prior)
        const moved = pair(CLOSE, 81, 30)
        // Unblocked, the ghosts disagree and the prior year is read for.
        expect(
          run([moved, today()], current, worldOf(prior)).needsFull
        ).toEqual([PRIOR])
        // Blocked, the ghost refresh cannot run, so a full read buys nothing.
        const r = run(
          [moved, today()],
          current,
          worldOf(prior),
          new Set(),
          new Set([PY]),
          new Map([[PY, new Set(['region-14.json'])]])
        )
        expect(r.needsFull).toEqual([])
      })
    })

    describe('a refold without region history (#3411)', () => {
      const both = (date: string, n: number, withRegions: boolean) =>
        foldReportsDate({
          programYear: PRIOR,
          date,
          reports: [
            { ...dataset('49', n), programYear: PRIOR },
            { ...dataset('61', n), programYear: PRIOR },
          ],
          regionHistory: withRegions ? regionHistory : null,
        })
      const prior = (): TimelineFiles =>
        splitTimeline(
          upsertTimelineDate(
            upsertTimelineDate(null, PRIOR, LAST, both(LAST, 20, true)),
            PRIOR,
            CLOSE,
            both(CLOSE, 30, true)
          )
        )
      const refold = () =>
        planTimelineUpdates(
          [both(CLOSE, 81, false), today()],
          new Map<string, TimelineFiles>([
            [PY, filesOf([D1, D2])],
            [PRIOR, prior()],
          ]),
          PY,
          new Set(),
          [],
          new Set([PRIOR])
        )

      it('keeps every region point at the refolded date', () => {
        const stored = prior()
        const regions = [...stored.keys()].filter(n => n.startsWith('region-'))
        expect(regions.length).toBeGreaterThan(0)
        const r = refold()
        const after = new Map(stored)
        for (const [name, f] of r.written.find(x => x.programYear === PRIOR)
          ?.files ?? [])
          after.set(name, f)
        for (const name of regions) {
          expect(
            after.get(name)?.points.map(p => p.date),
            name
          ).toEqual([LAST, CLOSE])
        }
      })

      it('refuses the refold, keeps the files and names the reason', () => {
        const r = refold()
        expect(r.written.map(x => x.programYear)).toEqual([PY])
        expect(r.skipped).toEqual([
          {
            programYear: PRIOR,
            reason: expect.stringContaining('region history'),
          },
        ])
        expect(r.needsFull).toEqual([])
        expect(r.removed.every(x => x.programYear === PY)).toBe(true)
      })
    })
  })

  describe('older-year ghosts, dropped districts and a missing region history (#3387)', () => {
    type Plan = ReturnType<typeof planTimelineUpdates>
    const PRIOR = '2025-2026'
    const OLDER = '2024-2025'
    const OLDER_LAST = '2025-06-29'
    const OLDER_CLOSE = '2025-06-30'
    const PRIOR_DAY = '2025-10-12'
    const CLOSE = '2026-06-30'
    const today = () => rollupAt(PY, D3, 81)
    /** A rollup of `programYear` at `date` with the given districts. */
    const fold = (programYear: string, date: string, ns: [string, number][]) =>
      foldReportsDate({
        programYear,
        date,
        reports: ns.map(([id, n]) => ({ ...dataset(id, n), programYear })),
        regionHistory,
      })
    const filesFor = (
      programYear: string,
      date: string,
      ns: [string, number][],
      ghostOf?: TimelineFiles
    ): TimelineFiles => {
      const t = upsertTimelineDate(
        null,
        programYear,
        date,
        fold(programYear, date, ns)
      )
      return splitTimeline(
        ghostOf
          ? withPrior(
              t,
              ghostFromTimeline(joinTimeline(ghostOf) as EducationTimeline)
            )
          : t
      )
    }
    const plan = (
      rollups: ReturnType<typeof fold>[],
      existing: [string, TimelineFiles][],
      full: string[] = []
    ): Plan =>
      planTimelineUpdates(
        rollups,
        new Map(existing),
        PY,
        new Set(),
        [],
        new Set(full)
      )
    const landed = (stored: TimelineFiles, r: Plan, py: string) => {
      const out = new Map(stored)
      for (const [name, f] of r.written.find(x => x.programYear === py)
        ?.files ?? [])
        out.set(name, f)
      for (const name of r.removed.find(x => x.programYear === py)?.files ?? [])
        out.delete(name)
      return out
    }
    const worldOf = (files: TimelineFiles): TimelineFiles =>
      new Map([
        ['world.json', files.get('world.json') as EducationTimelineEntity],
      ])

    describe('a refolded year two back refreshes the ghost of the year after it', () => {
      const older = () => filesFor(OLDER, OLDER_LAST, [['49', 30]])
      const prior = () => filesFor(PRIOR, PRIOR_DAY, [['49', 30]], older())
      const rollups = () => [
        fold(OLDER, OLDER_CLOSE, [['49', 81]]),
        fold(PRIOR, PRIOR_DAY, [['49', 30]]),
        today(),
      ]

      it('asks for both years in full', () => {
        const r = plan(rollups(), [
          [PY, filesOf([D1, D2])],
          [PRIOR, worldOf(prior())],
          [OLDER, worldOf(older())],
        ])
        expect(r.needsFull).toEqual([OLDER, PRIOR])
      })

      it('read in full, the year after it takes the refolded close as its ghost', () => {
        const r = plan(
          rollups(),
          [
            [PY, filesOf([D1, D2])],
            [PRIOR, prior()],
            [OLDER, older()],
          ],
          [OLDER, PRIOR]
        )
        const w = r.written.find(x => x.programYear === PRIOR)?.files
        for (const name of ['world.json', 'district-49.json']) {
          expect(w?.get(name)?.prior?.points, name).toEqual([
            { at: OLDER_LAST, total: rawTotal(30) },
            { at: OLDER_CLOSE, total: rawTotal(81) },
          ])
          // Its own points are not touched.
          expect(w?.get(name)?.points, name).toEqual(prior().get(name)?.points)
        }
        expect(r.needsFull).toEqual([])
      })

      it('an upload that stops after the older year leaves a ghost the next run refreshes', () => {
        const run1 = plan(
          rollups(),
          [
            [PY, filesOf([D1, D2])],
            [PRIOR, prior()],
            [OLDER, older()],
          ],
          [OLDER, PRIOR]
        )
        const older2 = landed(older(), run1, OLDER)
        // The year after it never landed: it keeps the old ghost.
        const run2 = (p: TimelineFiles, o: TimelineFiles, full: string[]) =>
          plan(
            rollups(),
            [
              [PY, filesOf([D1, D2])],
              [PRIOR, p],
              [OLDER, o],
            ],
            full
          )
        expect(run2(worldOf(prior()), worldOf(older2), []).needsFull).toEqual([
          OLDER,
          PRIOR,
        ])
        const r = run2(prior(), older2, [OLDER, PRIOR])
        expect(
          r.written
            .find(x => x.programYear === PRIOR)
            ?.files.get('world.json')
            ?.prior?.points.at(-1)
        ).toEqual({ at: OLDER_CLOSE, total: rawTotal(81) })
        expect(r.written.map(x => x.programYear)).not.toContain(OLDER)
        const settled = run2(
          worldOf(landed(prior(), r, PRIOR)),
          worldOf(older2),
          []
        )
        expect(settled.needsFull).toEqual([])
      })
    })

    describe('a same-date refold that drops a district', () => {
      const prior = () =>
        filesFor(PRIOR, CLOSE, [
          ['49', 30],
          ['61', 30],
        ])
      const refold = () => fold(PRIOR, CLOSE, [['49', 81]])
      const run = () =>
        plan(
          [refold(), today()],
          [
            [
              PY,
              splitTimeline(
                withPrior(
                  build([D1, D2]) as EducationTimeline,
                  ghostFromTimeline(joinTimeline(prior()) as EducationTimeline)
                )
              ),
            ],
            [PRIOR, prior()],
          ],
          [PRIOR]
        )

      it('names the earlier year files it empties for removal', () => {
        const r = run()
        const gone = r.removed.find(x => x.programYear === PRIOR)?.files
        expect(gone).toContain('district-61.json')
        expect(gone).not.toContain('district-49.json')
        // What is left is what a fresh fold of the refolded date gives.
        expect([...landed(prior(), r, PRIOR).keys()].sort()).toEqual(
          [
            ...splitTimeline(
              upsertTimelineDate(null, PRIOR, CLOSE, refold())
            ).keys(),
          ].sort()
        )
      })

      it('drops the dropped district ghost in the new year', () => {
        const r = run()
        const d61 = r.written
          .find(x => x.programYear === PY)
          ?.files.get('district-61.json')
        expect(d61?.prior).toBeNull()
      })

      it('in a year two back, removes its file there too', () => {
        const older = filesFor(OLDER, OLDER_CLOSE, [
          ['49', 30],
          ['61', 30],
        ])
        const r = plan(
          [fold(OLDER, OLDER_CLOSE, [['49', 81]]), today()],
          [
            [PY, filesOf([D1, D2])],
            [PRIOR, filesFor(PRIOR, PRIOR_DAY, [['49', 30]], older)],
            [OLDER, older],
          ],
          [OLDER, PRIOR]
        )
        expect(r.removed.find(x => x.programYear === OLDER)?.files).toContain(
          'district-61.json'
        )
      })

      // A partial re-collection: the rankings still name D61, but its
      // reports file is missing that date. That is not a dropped district.
      it('keeps a district the rankings still name but whose file is missing, and its new-year ghost', () => {
        const partial = rollUpEducationProgramYear({
          programYear: PRIOR,
          source: 'reports',
          sourceDate: CLOSE,
          ledgerFiles: [],
          reports: [{ ...dataset('49', 81), programYear: PRIOR }],
          districtIds: ['49', '61'],
          regionHistory,
        })
        expect(partial.districts['61']).toMatchObject({
          status: 'not-available',
          reason: 'no-file',
        })
        const current = splitTimeline(
          withPrior(
            build([D1, D2]) as EducationTimeline,
            ghostFromTimeline(joinTimeline(prior()) as EducationTimeline)
          )
        )
        const r = plan(
          [partial, today()],
          [
            [PY, current],
            [PRIOR, prior()],
          ],
          [PRIOR]
        )
        expect(r.removed.find(x => x.programYear === PRIOR)).toBeUndefined()
        const d61 =
          r.written
            .find(x => x.programYear === PY)
            ?.files.get('district-61.json') ?? current.get('district-61.json')
        expect(d61?.prior).toEqual(current.get('district-61.json')?.prior)
      })

      // #3433: removals over the ceiling are held back. The plan is made
      // again with them held, so a held file is kept like one the rankings
      // still name: not removed, and its ghosts are not cleared.
      describe('with its removals held back over the ceiling (#3433)', () => {
        const current = () =>
          splitTimeline(
            withPrior(
              build([D1, D2]) as EducationTimeline,
              ghostFromTimeline(joinTimeline(prior()) as EducationTimeline)
            )
          )
        const heldOf = (r: Plan) =>
          new Map(r.removed.map(x => [x.programYear, new Set(x.files)]))
        const runHeld = (
          rollups: ReturnType<typeof fold>[],
          existing: [string, TimelineFiles][],
          full: string[],
          held: ReadonlyMap<string, ReadonlySet<string>>
        ): Plan =>
          planTimelineUpdates(
            rollups,
            new Map(existing),
            PY,
            new Set(),
            [],
            new Set(full),
            new Map(),
            held
          )

        it('keeps the held file in its year and names nothing for removal', () => {
          const held = heldOf(run())
          expect(held.get(PRIOR)?.has('district-61.json')).toBe(true)
          const r = runHeld(
            [refold(), today()],
            [
              [PY, current()],
              [PRIOR, prior()],
            ],
            [PRIOR],
            held
          )
          expect(r.removed).toEqual([])
          expect(landed(prior(), r, PRIOR).get('district-61.json')).toEqual(
            prior().get('district-61.json')
          )
        })

        it('keeps the held district ghost in the new year', () => {
          const r = runHeld(
            [refold(), today()],
            [
              [PY, current()],
              [PRIOR, prior()],
            ],
            [PRIOR],
            heldOf(run())
          )
          const d61 =
            r.written
              .find(x => x.programYear === PY)
              ?.files.get('district-61.json') ??
            current().get('district-61.json')
          expect(d61?.prior).not.toBeNull()
          expect(d61?.prior).toEqual(current().get('district-61.json')?.prior)
          expect(r.needsPrior).not.toContain('district-61.json')
        })

        it('in a year two back, keeps the ghost of the year after it', () => {
          const older = filesFor(OLDER, OLDER_CLOSE, [
            ['49', 30],
            ['61', 30],
          ])
          const after = filesFor(
            PRIOR,
            PRIOR_DAY,
            [
              ['49', 30],
              ['61', 30],
            ],
            older
          )
          const rollups = [fold(OLDER, OLDER_CLOSE, [['49', 81]]), today()]
          const existing: [string, TimelineFiles][] = [
            [PY, filesOf([D1, D2])],
            [PRIOR, after],
            [OLDER, older],
          ]
          const free = plan(rollups, existing, [OLDER, PRIOR])
          // Without the hold, its ghost goes with the removal (#3387).
          expect(
            free.written
              .find(x => x.programYear === PRIOR)
              ?.files.get('district-61.json')?.prior
          ).toBeNull()
          const r = runHeld(rollups, existing, [OLDER, PRIOR], heldOf(free))
          expect(r.removed).toEqual([])
          const d61 =
            r.written
              .find(x => x.programYear === PRIOR)
              ?.files.get('district-61.json') ?? after.get('district-61.json')
          expect(d61?.prior).toEqual(after.get('district-61.json')?.prior)
        })

        it('in the current year, keeps the held files as they are', () => {
          const stored = filesOf([D3])
          const rollups = [rollupAt(PY, D3, 81)]
          const free = planTimelineUpdates(rollups, new Map([[PY, stored]]), PY)
          expect(free.removed).not.toEqual([])
          const r = runHeld(rollups, [[PY, stored]], [], heldOf(free))
          expect(r.removed).toEqual([])
          for (const name of heldOf(free).get(PY) ?? []) {
            expect(r.written[0]?.files.has(name), name).toBe(false)
            expect(stored.has(name), name).toBe(true)
          }
        })
      })
    })

    describe('the current-year fold without region history', () => {
      const noRegions = () =>
        foldReportsDate({
          programYear: PY,
          date: D3,
          reports: STATES[D3] ?? [],
          regionHistory: null,
        })

      it('is refused, with a reason, when the stored year has region files', () => {
        const stored = filesOf([D1, D2])
        expect([...stored.keys()].some(n => n.startsWith('region-'))).toBe(true)
        const r = planTimelineUpdates(
          [noRegions()],
          new Map([[PY, stored]]),
          PY
        )
        expect(r.written).toEqual([])
        expect(r.removed).toEqual([])
        expect(r.skipped).toEqual([
          {
            programYear: PY,
            reason: expect.stringContaining('region history'),
          },
        ])
      })

      it('still folds a year that has no region files to lose', () => {
        const r = planTimelineUpdates(
          [noRegions()],
          new Map([[PY, new Map()]]),
          PY
        )
        expect(r.written.map(x => x.programYear)).toEqual([PY])
        expect(r.skipped).toEqual([])
      })
    })
  })
})
