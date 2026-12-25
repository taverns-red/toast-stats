/**
 * The value gate's reviewed mode (#3650): it promotes exactly the listed
 * changes, by digest, and nothing else. The default mode is unchanged.
 */

import { describe, expect, it } from 'vitest'
import {
  evaluatePromote,
  valueDigest,
  type ValueDiffReport,
} from '../SnapshotValueDiff.js'
import { readReviewedChanges } from '../SnapshotValueDiffLoader.js'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

interface Side {
  staging: string
  prod: string
}

/** A diff and its digests, from each date's [staging, prod] combined digest. */
function world(
  dates: Record<string, Side>,
  over: Partial<ValueDiffReport> = {}
) {
  const moved = Object.keys(dates).filter(
    d => dates[d]!.staging !== dates[d]!.prod
  )
  const report: ValueDiffReport = {
    overlap: Object.keys(dates).length,
    added: [],
    removed: [],
    changed: moved.map(date => ({ date, changedDistricts: ['61'] })),
    unchanged: Object.keys(dates).filter(d => !moved.includes(d)),
    ...over,
  }
  const side = (key: keyof Side) =>
    Object.entries(dates).map(([date, v]) => ({
      date,
      totalDistricts: 1,
      districtDigests: {},
      combined: v[key],
    }))
  return { report, digests: { staging: side('staging'), prod: side('prod') } }
}

const moved = { staging: 'a', prod: 'b' }
const same = { staging: 'c', prod: 'c' }
const good = {
  '2020-01-31': moved,
  '2020-02-29': moved,
  '2020-03-31': same,
}

const of = (combined: string) =>
  valueDigest({
    date: '',
    totalDistricts: 1,
    districtDigests: {},
    combined,
  })
const reviewedChanges = [
  { date: '2020-01-31', before: of('b'), after: of('a') },
  { date: '2020-02-29', before: of('b'), after: of('a') },
]

const decide = (w: ReturnType<typeof world>, extra = {}) =>
  evaluatePromote(w.report, { reviewedChanges, ...extra }, w.digests)

describe('evaluatePromote with reviewed changes (#3650)', () => {
  it('promotes exactly the reviewed changes', () => {
    expect(decide(world(good)).promote).toBe(true)
  })

  it.each([
    [
      'a date the review does not list changed',
      world({ ...good, '2020-03-31': moved }),
    ],
    ['a reviewed date did not change', world({ ...good, '2020-02-29': same })],
    [
      'staging is not what was reviewed',
      world({ ...good, '2020-01-31': { staging: 'x', prod: 'b' } }),
    ],
    [
      'production is not what was reviewed',
      world({ ...good, '2020-01-31': { staging: 'a', prod: 'x' } }),
    ],
    ['a date was removed', world(good, { removed: ['2019-12-31'] })],
    ['a date was added', world(good, { added: ['2026-12-24'] })],
  ])('holds when %s', (_what, w) => {
    const decision = decide(w)
    expect(decision.promote).toBe(false)
    expect(decision.requiresReview).toBe(true)
  })

  it('cannot be combined with the blanket override', () => {
    expect(decide(world(good), { allowValueChanges: true }).promote).toBe(false)
  })

  it('holds without the digests to compare', () => {
    expect(
      evaluatePromote(world(good).report, { reviewedChanges }).promote
    ).toBe(false)
  })

  it('holds on an empty review', () => {
    const w = world({ '2020-03-31': same })
    expect(
      evaluatePromote(w.report, { reviewedChanges: [] }, w.digests).promote
    ).toBe(false)
  })

  it('leaves the default mode holding the same changes', () => {
    const w = world(good)
    expect(evaluatePromote(w.report, {}, w.digests).promote).toBe(false)
  })
})

describe('readReviewedChanges (#3650)', () => {
  const file = (text: string) => {
    const path = join(mkdtempSync(join(tmpdir(), 'reviewed-')), 'r.json')
    writeFileSync(path, text)
    return path
  }

  it('reads the changes', () => {
    expect(
      readReviewedChanges(file(JSON.stringify({ changes: reviewedChanges })))
    ).toEqual(reviewedChanges)
  })

  it.each(['', '{}', '{"changes":[]}', '{"changes":[{"date":"2020-01-31"}]}'])(
    'throws on %j, so the gate fails closed',
    text => {
      expect(() => readReviewedChanges(file(text))).toThrow()
    }
  )
})
