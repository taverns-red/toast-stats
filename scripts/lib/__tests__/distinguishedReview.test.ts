/**
 * What the dry-run report gives a reviewer (#3650): the confirmed count per
 * district, every status that moves, and a digest of each file it would
 * change. A status may only go up.
 */

import { createHash } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as core from '@taverns-red/analytics-core'
import { runDistinguishedCorrection } from '../distinguishedCorrection.js'
import { statusChanges } from '../distinguishedReview.js'
import {
  OLD_WORLD,
  publishedBucket,
  runPipeline,
} from './distinguishedCorrectionWorld.js'

const DATE = OLD_WORLD.date
let published: Record<string, string>

beforeAll(async () => {
  published = await runPipeline(OLD_WORLD, false)
}, 60000)

afterEach(() => vi.restoreAllMocks())

const bucketOf = () => publishedBucket(OLD_WORLD, published)

const dryRun = (bucket = bucketOf()) =>
  runDistinguishedCorrection(bucket, {
    dates: [DATE],
    dryRun: true,
    log: () => {},
  })

const sha = (s: string) => createHash('sha256').update(s).digest('hex')

describe('the dry-run report (#3650)', () => {
  it('gives the confirmed count of every district, before and after', async () => {
    const [report] = (await dryRun()).dates
    expect(report!.confirmedByDistrict).toMatchObject({ '94': [0, 2] })
    expect(Object.keys(report!.confirmedByDistrict!).sort()).toEqual([
      '91',
      '92',
      '93',
      '94',
      'U',
    ])
    const after = Object.values(report!.confirmedByDistrict!)
    expect(after.reduce((n, [, a]) => n + a, 0)).toBe(report!.confirmedAfter)
  })

  it('lists every status that moves, by district', async () => {
    const result = await dryRun()
    const changes = result.dates[0]!.statusChanges!
    expect(changes).toContainEqual({
      districtId: '91',
      field: 'officerAwards.educationTraining.qualifies',
      from: false,
      to: true,
    })
    expect(changes).toContainEqual(
      expect.objectContaining({
        districtId: '91',
        field: 'distinguishedDistrict.currentTier',
        from: 'NotDistinguished',
      })
    )
    expect(result.markdown).toContain(
      `${DATE} district 91 officerAwards.educationTraining.qualifies: false -> true`
    )
  })

  it('binds each changed file by the digest of what is there and what would be', async () => {
    const bucket = bucketOf()
    const [report] = (await dryRun(bucket)).dates
    const written = bucketOf()
    await runDistinguishedCorrection(written, {
      dates: [DATE],
      dryRun: false,
      log: () => {},
    })
    const dated = Object.entries(report!.datedFiles!)
    for (const [name, { before, after }] of dated) {
      expect(before).toBe(sha(bucket.text(name)))
      expect(after).toBe(sha(written.text(name)))
    }
    expect(
      [...dated.map(([n]) => n), ...Object.keys(report!.historyChanges!)].sort()
    ).toEqual([...written.writes].sort())
    expect(report!.valueDigest!.before).not.toBe(report!.valueDigest!.after)
  })

  it('binds a rank history by the point alone, so a later daily keeps it valid', async () => {
    const first = (await dryRun()).dates[0]!.historyChanges
    const bucket = bucketOf()
    const name = 'v1/rank-history/91.json'
    const doc = bucket.json<{ history: Array<Record<string, unknown>> }>(name)
    doc.history.push({ ...doc.history.at(-1), date: '2026-12-24' })
    bucket.put(name, JSON.stringify(doc))
    expect((await dryRun(bucket)).dates[0]!.historyChanges).toEqual(first)
  })

  it('refuses a date on which a status would go down', async () => {
    const real = core.OfficerAwardsCalculator.prototype.calculate
    // As if the published award had been earned and the count took it away.
    vi.spyOn(
      core.OfficerAwardsCalculator.prototype,
      'calculate'
    ).mockImplementation(function (this: unknown, rows, programYear) {
      const out = real.call(this as never, rows, programYear)
      const counted = rows.some(r => r.distinguishedClubs > 0)
      return {
        ...out,
        educationTraining: out.educationTraining.map(r => ({
          ...r,
          qualifies: !counted,
        })),
      }
    })
    const bucket = bucketOf()
    const name = `snapshots/${DATE}/competitive-awards.json`
    const awards = bucket.json<{
      officerAwards: { educationTraining: Array<{ qualifies: boolean }> }
    }>(name)
    for (const row of awards.officerAwards.educationTraining) {
      row.qualifies = true
    }
    bucket.put(name, JSON.stringify(awards, null, 2))
    const result = await dryRun(bucket)
    expect(result.dates[0]!.status).toBe('refused')
    expect(result.dates[0]!.reason).toMatch(/would go down.*true to false/)
    expect(result.failed).toBe(true)
  })
})

describe('statusChanges (#3650)', () => {
  const file = (tier: string, qualifies: boolean, onTrack: boolean) => ({
    distinguishedDistrict: { '91': { currentTier: tier } },
    officerAwards: {
      educationTraining: [{ districtId: '91', qualifies }],
    },
    leadershipExcellenceAward: {
      allDistricts: [{ districtId: '91', onTrack, streakDetails: [] }],
    },
  })
  const low = file('Distinguished', false, false)

  it.each([
    ['NotDistinguished', 'Distinguished'],
    ['NotDistinguished', 'Unknown'],
    ['Unknown', 'Select'],
    ['Select', 'Smedley'],
  ])('accepts a tier going from %s to %s', (from, to) => {
    expect(
      statusChanges(file(from, false, false), file(to, false, false))
    ).toHaveLength(1)
  })

  it.each([
    ['the district tier', file('NotDistinguished', false, false), low],
    ['a tier no longer known', file('Unknown', false, false), low],
    ['the officer award', low, file('Distinguished', true, false)],
    ['the leadership award', low, file('Distinguished', false, true)],
  ])('refuses %s going down', (_what, next, published) => {
    expect(() => statusChanges(published, next)).toThrow(/would go down/)
  })

  it('refuses a tier it does not know', () => {
    expect(() => statusChanges(low, file('Gold', false, false))).toThrow(
      /would go down|unknown/
    )
  })
})
