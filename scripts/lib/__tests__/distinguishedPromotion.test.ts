/**
 * The promotion path of the #3650 correction: a staging write bound to a
 * reviewed dry-run report, checks before and after promotion, and both ways
 * back. Buckets are in memory; the promotion plan is the real planner's.
 */

import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  diffSnapshots,
  digestDate,
  evaluatePromote,
} from '../../../packages/collector-cli/src/services/SnapshotValueDiff.js'
import { runDistinguishedCorrection } from '../distinguishedCorrection.js'
import {
  assertPlanIsManifest,
  assertProductionUnchanged,
  backupProduction,
  parseReviewedReport,
  readRunManifest,
  restoreProduction,
  restoreStaging,
  reviewedValueChanges,
  verifyProduction,
  verifyStaged,
  writeReviewedCorrection,
} from '../distinguishedPromotion.js'
import { main } from '../../distinguished-promotion.js'
import {
  formatPromotionPlan,
  planManifestPromotion,
} from '../manifestPromotion.js'
import { parseRunManifest, type RunManifestEntry } from '../runManifest.js'
import {
  FakeBucket,
  OLD_WORLD,
  STAGING,
  publishedBucket,
  runPipeline,
} from './distinguishedCorrectionWorld.js'

const PROD = 'toast-stats-data-ca'
const DATE = OLD_WORLD.date
const DATES = [DATE]
const RANKINGS = `snapshots/${DATE}/all-districts-rankings.json`
const TOTALS = `snapshots/${DATE}/global-totals.json`
const HISTORY = 'v1/rank-history/91.json'
const silent = () => {}

let published: Record<string, string>

beforeAll(async () => {
  published = await runPipeline(OLD_WORLD, false)
}, 60000)

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')

interface World {
  staging: FakeBucket
  prod: FakeBucket
  bytes: Buffer
}

/** Both buckets as published, and the bytes of the dry-run report. */
async function world(): Promise<World> {
  const staging = publishedBucket(OLD_WORLD, published)
  const prod = publishedBucket(OLD_WORLD, published, new FakeBucket(PROD))
  const { markdown, ...report } = await runDistinguishedCorrection(staging, {
    dates: DATES,
    dryRun: true,
    log: silent,
  })
  expect(markdown).toBeTruthy()
  // Every file carries headers and custom metadata of its own, the same in
  // both buckets, so a write that drops or swaps them shows.
  for (const bucket of [staging, prod]) {
    for (const [name, o] of bucket.objects) {
      o.meta = {
        ...o.meta,
        cacheControl: `public, max-age=300, x-file="${name}"`,
        contentDisposition: 'inline',
        contentLanguage: 'en',
        metadata: { source: name },
      }
    }
  }
  return { staging, prod, bytes: Buffer.from(JSON.stringify(report)) }
}

/** Headers and custom metadata of the named objects. */
const headers = (b: FakeBucket, names: ReadonlyArray<{ path: string }>) =>
  names.map(({ path }) => [path, b.objects.get(path)!.meta])

const reviewed = (w: World) => parseReviewedReport(w.bytes, sha(w.bytes), DATES)

const write = (w: World, runId = '100') =>
  writeReviewedCorrection(w.staging, w.prod, {
    report: reviewed(w),
    runId,
    log: silent,
  })

/** What the promoter does with the manifest: copy each object to prod. */
function copyToProd(w: World, manifest: ReadonlyArray<{ path: string }>): void {
  for (const { path } of manifest) {
    const from = w.staging.objects.get(path)!
    const to = w.prod.objects.get(path)!
    w.prod.objects.set(path, {
      bytes: from.bytes,
      meta: from.meta,
      generation: to.generation + 1,
    })
  }
}

const backup = (w: World, manifest: RunManifestEntry[]) =>
  backupProduction(w.staging, w.prod, manifest, {
    promoteRunId: '200',
    attempt: '1',
    writeRunId: '100',
  })

describe('the reviewed report (#3650)', () => {
  it('is refused when its bytes are not the reviewed ones', async () => {
    const w = await world()
    const other = Buffer.from(w.bytes.toString().replace('planned', 'planned '))
    expect(() => parseReviewedReport(other, sha(w.bytes), DATES)).toThrow(
      /sha256/
    )
  })

  it('is refused when it is not about exactly the listed dates', async () => {
    const w = await world()
    expect(() =>
      parseReviewedReport(w.bytes, sha(w.bytes), [DATE, '2025-02-28'])
    ).toThrow(/dates/)
  })

  it('is refused when a date in it was refused', async () => {
    const w = await world()
    const bad = Buffer.from(
      w.bytes.toString().replace('"failed":false', '"failed":true')
    )
    expect(() => parseReviewedReport(bad, sha(bad), DATES)).toThrow(/refused/)
  })
})

describe('the staging write (#3650)', () => {
  it('records its manifest in the promotion format, then writes', async () => {
    const w = await world()
    const order: string[] = []
    const realWrite = w.staging.write.bind(w.staging)
    w.staging.write = (name, ...rest) => {
      order.push(name)
      return realWrite(name, ...rest)
    }
    const manifest = await write(w)
    expect(order[0]).toBe('runs/100/written.jsonl')
    expect(parseRunManifest(w.staging.text('runs/100/written.jsonl'))).toEqual(
      manifest
    )
    for (const e of manifest) {
      expect(e.sha256).toBe(sha(w.staging.text(e.path)))
      expect(e.stage).toBe('correct-distinguished')
    }
    expect(manifest.map(e => e.path).sort()).toEqual(order.slice(1).sort())
    expect(manifest.find(e => e.path === RANKINGS)!.date).toBe(DATE)
    expect(manifest.find(e => e.path === HISTORY)!.date).toBeNull()
    expect(w.prod.writes).toEqual([])
    expect(await readRunManifest(w.staging, '100', DATES)).toEqual(manifest)
  })

  it('writes nothing when staging no longer gives the reviewed plan', async () => {
    const w = await world()
    const report = reviewed(w)
    const changed = { dates: structuredClone(report.dates) }
    changed.dates[0]!.datedFiles![TOTALS]!.after = sha('something else')
    const before = w.staging.dump()
    await expect(
      writeReviewedCorrection(w.staging, w.prod, {
        report: changed,
        runId: '100',
        log: silent,
      })
    ).rejects.toThrow(/reviewed report/)
    expect(w.staging.dump()).toEqual(before)
  })

  it('writes nothing when staging and production already differ', async () => {
    const w = await world()
    const doc = w.prod.json<{ history: unknown[] }>(HISTORY)
    doc.history.pop()
    w.prod.put(HISTORY, JSON.stringify(doc))
    const before = w.staging.dump()
    await expect(write(w)).rejects.toThrow(/production.*rank-history\/91/)
    expect(w.staging.dump()).toEqual(before)
  })

  it('refuses a production bucket to write to', async () => {
    const w = await world()
    await expect(
      writeReviewedCorrection(w.prod, w.prod, {
        report: reviewed(w),
        runId: '100',
        log: silent,
      })
    ).rejects.toThrow(/staging/)
  })

  it('refuses a manifest naming a file outside the five families', async () => {
    const w = await world()
    await write(w)
    const name = 'runs/100/written.jsonl'
    w.staging.put(
      name,
      w.staging.text(name).replace(TOTALS, `snapshots/${DATE}/metadata.json`)
    )
    await expect(readRunManifest(w.staging, '100', DATES)).rejects.toThrow(
      /refused/
    )
  })
})

describe('before promotion (#3650)', () => {
  const staged = async () => {
    const w = await world()
    const manifest = await write(w)
    const verify = () =>
      verifyStaged(w.staging, w.prod, reviewed(w), manifest, DATES)
    return { w, manifest, verify }
  }

  it('accepts staged files that equal the reviewed report', async () => {
    const { verify } = await staged()
    await expect(verify()).resolves.toBeUndefined()
  })

  it.each([
    ['a staged dated file was rewritten', TOTALS],
    ['a staged rankings file was rewritten', RANKINGS],
  ])('stops when %s', async (_what, name) => {
    const { w, verify } = await staged()
    w.staging.put(name, `${w.staging.text(name)} `)
    await expect(verify()).rejects.toThrow(name)
  })

  it('stops when a daily added a rank history point', async () => {
    const { w, verify } = await staged()
    const doc = w.staging.json<{ history: Array<Record<string, unknown>> }>(
      HISTORY
    )
    doc.history.push({ ...doc.history[0], date: '2026-12-24' })
    w.staging.put(HISTORY, JSON.stringify(doc))
    await expect(verify()).rejects.toThrow(HISTORY)
  })

  it('stops when a rank history moves a point the report does not', async () => {
    const { w, verify } = await staged()
    const doc = w.staging.json<{ history: Array<Record<string, unknown>> }>(
      HISTORY
    )
    doc.history.find(p => p['date'] !== DATE)!['overallRank'] = 99
    w.staging.put(HISTORY, JSON.stringify(doc))
    await expect(verify()).rejects.toThrow(HISTORY)
  })

  // The report, not the manifest, says what staging may hold.
  it.each([
    ['a dated file', TOTALS],
    ['a reviewed history point', HISTORY],
    ['a history point the report does not list', HISTORY],
  ])(
    'stops when %s differs, though the manifest agrees with it',
    async (what, name) => {
      const { w, manifest } = await staged()
      if (name === TOTALS) {
        w.staging.put(name, `${w.staging.text(name)} `)
      } else {
        const doc = w.staging.json<{
          history: Array<Record<string, unknown>>
        }>(name)
        const reviewedPoint = what === 'a reviewed history point'
        doc.history.find(p => (p['date'] === DATE) === reviewedPoint)![
          'overallRank'
        ] = 99
        w.staging.put(name, JSON.stringify(doc))
      }
      const agreeing = manifest.map(e =>
        e.path === name ? { ...e, sha256: sha(w.staging.text(name)) } : e
      )
      await expect(
        verifyStaged(w.staging, w.prod, reviewed(w), agreeing, DATES)
      ).rejects.toThrow(`staging is not as reviewed: ${name}`)
    }
  )

  it('stops when production changed', async () => {
    const { w, verify } = await staged()
    w.prod.put(TOTALS, `${w.prod.text(TOTALS)} `)
    await expect(verify()).rejects.toThrow(/production/)
  })

  it('stops when the manifest does not list every reviewed file', async () => {
    const { w, manifest } = await staged()
    await expect(
      verifyStaged(
        w.staging,
        w.prod,
        reviewed(w),
        manifest.filter(e => e.path !== TOTALS),
        DATES
      )
    ).rejects.toThrow(TOTALS)
  })

  it('backs up every production file, and stops if one then changes', async () => {
    const { w, manifest } = await staged()
    await backup(w, manifest)
    for (const { path } of manifest) {
      expect(w.staging.text(`runs/200/prod-backup-a1/${path}`)).toBe(
        w.prod.text(path)
      )
    }
    await assertProductionUnchanged(w.staging, w.prod, '200')
    w.prod.put(TOTALS, w.prod.text(TOTALS))
    await expect(
      assertProductionUnchanged(w.staging, w.prod, '200')
    ).rejects.toThrow(TOTALS)
  })

  it('accepts a promotion plan that copies the manifest and nothing else', async () => {
    const { manifest } = await staged()
    const plan = formatPromotionPlan(
      planManifestPromotion({
        entries: manifest,
        held: { all: false, dates: [] },
        indexDates: DATES,
        prodDates: new Set(DATES),
      }),
      STAGING,
      PROD
    )
    const check = (text: string) => () =>
      assertPlanIsManifest(text, manifest, STAGING, PROD)
    expect(check(plan)).not.toThrow()
    expect(check(`${plan}remove\tgs://${PROD}/x.json\n`)).toThrow(/remove/)
    expect(check(`${plan}hold\t${TOTALS}\theld\n`)).toThrow(/hold/)
    expect(
      check(`${plan}copy\tdates\tgs://${STAGING}/x\tgs://${PROD}/x\n`)
    ).toThrow(/manifest/)
    expect(check(plan.split('\n').slice(1).join('\n'))).toThrow(/manifest/)
  })

  it('passes the value gate with exactly the reviewed changes', async () => {
    const { w } = await staged()
    const digests = (b: FakeBucket) => [digestDate(DATE, b.json(RANKINGS))]
    const sides = { staging: digests(w.staging), prod: digests(w.prod) }
    const decision = evaluatePromote(
      diffSnapshots(sides.staging, sides.prod),
      { reviewedChanges: reviewedValueChanges(reviewed(w)) },
      sides
    )
    expect(decision.promote).toBe(true)
  })
})

describe('after promotion, and the ways back (#3650)', () => {
  const promoted = async () => {
    const w = await world()
    const original = w.prod.dump()
    const manifest = await write(w)
    await backup(w, manifest)
    copyToProd(w, manifest)
    return { w, manifest, original }
  }
  const texts = (b: FakeBucket, manifest: RunManifestEntry[]) =>
    manifest.map(e => b.text(e.path))

  it('checks that production holds the promoted bytes', async () => {
    const { w, manifest } = await promoted()
    await verifyProduction(w.prod, manifest)
    w.prod.put(TOTALS, '{}')
    await expect(verifyProduction(w.prod, manifest)).rejects.toThrow(TOTALS)
  })

  it('puts staging back from production when promotion is refused', async () => {
    const w = await world()
    const before = texts(w.staging, await write(w))
    const manifest = await readRunManifest(w.staging, '100', DATES)
    expect(before).not.toEqual(texts(w.prod, manifest))
    const restored = await restoreStaging(w.staging, w.prod, manifest)
    expect(restored.written).toBe(manifest.length)
    expect(texts(w.staging, manifest)).toEqual(texts(w.prod, manifest))
    expect(w.prod.writes).toEqual([])
    // And the same report writes it again.
    await expect(write(w, '101')).resolves.toHaveLength(manifest.length)
  })

  it('restores production from the backup', async () => {
    const { w, manifest } = await promoted()
    const result = await restoreProduction(w.staging, w.prod, {
      promoteRunId: '200',
    })
    expect(result.restored).toBe(manifest.length)
    for (const { path } of manifest) {
      expect(sha(w.prod.objects.get(path)!.bytes)).toBe(
        sha(w.staging.objects.get(`runs/200/prod-backup-a1/${path}`)!.bytes)
      )
    }
  })

  it('leaves a rank history a later daily rebuilt, and says so', async () => {
    const { w } = await promoted()
    const doc = w.prod.json<{ history: unknown[] }>(HISTORY)
    doc.history.push({ date: '2026-12-25' })
    w.prod.put(HISTORY, JSON.stringify(doc))
    const newer = w.prod.text(HISTORY)
    const result = await restoreProduction(w.staging, w.prod, {
      promoteRunId: '200',
    })
    expect(result.rebuiltSince).toEqual([HISTORY])
    expect(w.prod.text(HISTORY)).toBe(newer)
  })

  it('restores nothing when a dated file was changed by something else', async () => {
    const { w } = await promoted()
    w.prod.put(TOTALS, '{}')
    const before = w.prod.dump()
    await expect(
      restoreProduction(w.staging, w.prod, { promoteRunId: '200' })
    ).rejects.toThrow(TOTALS)
    expect(w.prod.dump()).toEqual(before)
  })
})

describe('a promotion that stops part way (#3650)', () => {
  /** The paths in the order the promoter copies them. */
  const copyOrder = (manifest: RunManifestEntry[]) =>
    planManifestPromotion({
      entries: manifest,
      held: { all: false, dates: [] },
      indexDates: DATES,
      prodDates: new Set(DATES),
    }).batches.flatMap(b => b.paths.map(path => ({ path })))

  const stoppedAfter = async (copied: (order: string[]) => number) => {
    const w = await world()
    const original = w.prod.dump()
    const manifest = await write(w)
    await backup(w, manifest)
    const order = copyOrder(manifest)
    expect(order).toHaveLength(13)
    copyToProd(w, order.slice(0, copied(order.map(o => o.path))))
    return { w, manifest, original }
  }

  const cases: Array<[string, (order: string[]) => number]> = [
    ['after 3 of the 13 files', () => 3],
    ['after the last rankings file', order => order.indexOf(RANKINGS) + 1],
  ]

  it.each(cases)(
    'restore-staging refuses %s, and names restore-production',
    async (_when, copied) => {
      const { w, manifest } = await stoppedAfter(copied)
      const staging = w.staging.dump()
      await expect(restoreStaging(w.staging, w.prod, manifest)).rejects.toThrow(
        /run restore-production/
      )
      expect(w.staging.dump()).toEqual(staging)
    }
  )

  // Why the refusal matters: with the rankings copied, the daily's value gate
  // sees no change, though the other files are only half promoted.
  it('leaves the value gate not holding after the rankings', async () => {
    const { w } = await stoppedAfter(order => order.indexOf(RANKINGS) + 1)
    const digests = (b: FakeBucket) => [digestDate(DATE, b.json(RANKINGS))]
    expect(
      evaluatePromote(diffSnapshots(digests(w.staging), digests(w.prod)))
        .promote
    ).toBe(true)
    expect(w.prod.text(HISTORY)).not.toBe(w.staging.text(HISTORY))
  })

  it.each(cases)(
    'restore-production puts both buckets back %s',
    async (_when, copied) => {
      const { w, manifest, original } = await stoppedAfter(copied)
      await restoreProduction(w.staging, w.prod, { promoteRunId: '200' })
      for (const { path } of manifest) {
        const was = original.get(path)
        expect(w.prod.dump().get(path)).toBe(was)
        expect(w.staging.dump().get(path)).toBe(was)
      }
    }
  )

  it('finishes a stopped restore-production when run again', async () => {
    const { w, manifest, original } = await stoppedAfter(() => 13)
    const run = () =>
      restoreProduction(w.staging, w.prod, { promoteRunId: '200' })
    w.prod.failWrites.add(TOTALS)
    await expect(run()).rejects.toThrow()
    w.prod.failWrites.clear()
    await run()
    for (const { path } of manifest) {
      expect(w.prod.dump().get(path)).toBe(original.get(path))
    }
  })
})

// Cache-Control and the rest are part of what is published: every write here
// keeps them, and a difference in them stops the step.
describe('headers and custom metadata (#3650)', () => {
  const promotedWorld = async () => {
    const w = await world()
    const manifest = await write(w)
    const published = headers(w.prod, manifest)
    return { w, manifest, published }
  }

  it('are kept by the staging write', async () => {
    const { w, manifest, published } = await promotedWorld()
    expect(headers(w.staging, manifest)).toEqual(published)
  })

  it('are kept by the backup', async () => {
    const { w, manifest } = await promotedWorld()
    await backup(w, manifest)
    for (const { path } of manifest) {
      expect(
        w.staging.objects.get(`runs/200/prod-backup-a1/${path}`)!.meta
      ).toEqual(w.prod.objects.get(path)!.meta)
    }
  })

  it('are put back by restore-staging', async () => {
    const { w, manifest, published } = await promotedWorld()
    await restoreStaging(w.staging, w.prod, manifest)
    expect(headers(w.staging, manifest)).toEqual(published)
  })

  it('are put back in both buckets by restore-production', async () => {
    const { w, manifest, published } = await promotedWorld()
    await backup(w, manifest)
    copyToProd(w, manifest)
    await restoreProduction(w.staging, w.prod, { promoteRunId: '200' })
    expect(headers(w.prod, manifest)).toEqual(published)
    expect(headers(w.staging, manifest)).toEqual(published)
  })

  it.each(['contentType', 'contentEncoding', 'cacheControl'] as const)(
    'stop the write when %s differs between the buckets',
    async key => {
      const w = await world()
      const o = w.prod.objects.get(TOTALS)!
      o.meta = { ...o.meta, [key]: 'other' }
      const before = w.staging.dump()
      await expect(write(w)).rejects.toThrow(
        `production and staging already differ: ${TOTALS}`
      )
      expect(w.staging.dump()).toEqual(before)
    }
  )

  it.each(['staging', 'prod'] as const)(
    'stop promotion when they change in %s after the write',
    async side => {
      const { w, manifest } = await promotedWorld()
      const o = w[side].objects.get(TOTALS)!
      o.meta = { ...o.meta, cacheControl: 'no-store' }
      await expect(
        verifyStaged(w.staging, w.prod, reviewed(w), manifest, DATES)
      ).rejects.toThrow(`production changed since the review: ${TOTALS}`)
    }
  )
})

describe('what restore-production trusts (#3650)', () => {
  const promoted = async () => {
    const w = await world()
    const original = w.prod.dump()
    const manifest = await write(w)
    await backup(w, manifest)
    return { w, manifest, original }
  }
  const restore = (w: World) =>
    restoreProduction(w.staging, w.prod, { promoteRunId: '200' })

  it('restores nothing from a damaged backup', async () => {
    const { w, manifest } = await promoted()
    copyToProd(w, manifest)
    w.staging.put(`runs/200/prod-backup-a1/${TOTALS}`, '{}')
    const before = w.prod.dump()
    await expect(restore(w)).rejects.toThrow(
      `the backup of ${TOTALS} is damaged`
    )
    expect(w.prod.dump()).toEqual(before)
  })

  // A re-run of a failed promote backs up again, after some files are in
  // prod. '10' sorts before '2' as text.
  it('takes the first attempt, not a later or lower-sorting one', async () => {
    const w = await world()
    const original = w.prod.dump()
    const manifest = await write(w)
    const attempt = (n: string) =>
      backupProduction(w.staging, w.prod, manifest, {
        promoteRunId: '200',
        attempt: n,
        writeRunId: '100',
      })
    await attempt('2')
    copyToProd(w, manifest)
    await attempt('10')
    await restore(w)
    expect(w.prod.dump()).toEqual(original)
  })

  it('writes no file outside the five families, whatever the index names', async () => {
    const { w, manifest } = await promoted()
    copyToProd(w, manifest)
    const other = `snapshots/${DATE}/metadata.json`
    w.prod.put(other, '{"now":true}')
    w.staging.put(`runs/200/prod-backup-a1/${other}`, '{"then":true}')
    const name = 'runs/200/prod-backup-a1/index.json'
    const index = w.staging.json<{ files: object[] }>(name)
    index.files.push({
      path: other,
      generation: '1',
      sha256: sha('{"then":true}'),
      promotedSha256: sha('{"now":true}'),
    })
    w.staging.put(name, JSON.stringify(index))
    const before = w.prod.dump()
    await expect(restore(w)).rejects.toThrow(`refused to write ${other}`)
    expect(w.prod.dump()).toEqual(before)
  })
})

// The runbook's way out when a daily ran between the write and the promotion.
describe('a daily between the write and the promotion (#3650)', () => {
  const HELD = '2026-12-24'
  const addPoint = (b: FakeBucket) => {
    const doc = b.json<{ history: Array<Record<string, unknown>> }>(HISTORY)
    doc.history.push({ ...doc.history[0], date: HELD })
    b.put(HISTORY, JSON.stringify(doc))
  }
  const planFor = (
    manifest: RunManifestEntry[],
    indexDates: string[],
    prodDates: string[]
  ) =>
    formatPromotionPlan(
      planManifestPromotion({
        entries: manifest,
        held: { all: false, dates: [] },
        indexDates,
        prodDates: new Set(prodDates),
      }),
      STAGING,
      PROD
    )

  it('refuses the next promote while the held date is only in staging', async () => {
    const w = await world()
    const manifest = await write(w)
    const plan = planFor(manifest, [DATE, HELD], [DATE])
    expect(() => assertPlanIsManifest(plan, manifest, STAGING, PROD)).toThrow(
      /not only copy: hold\tv1\/rank-history.*in staging dates\.json but not in prod/
    )
  })

  it('takes the same report again once the held date is in prod', async () => {
    const w = await world()
    await write(w)
    addPoint(w.staging) // the held daily rebuilt the history
    await restoreStaging(
      w.staging,
      w.prod,
      await readRunManifest(w.staging, '100', DATES)
    )
    // The held date, re-derived: it promotes, with its history point.
    addPoint(w.staging)
    addPoint(w.prod)
    const manifest = await write(w, '101')
    await expect(
      verifyStaged(w.staging, w.prod, reviewed(w), manifest, DATES)
    ).resolves.toBeUndefined()
    const plan = planFor(manifest, [DATE, HELD], [DATE, HELD])
    expect(() =>
      assertPlanIsManifest(plan, manifest, STAGING, PROD)
    ).not.toThrow()
  })
})

describe('the wrapper the workflow runs (#3650)', () => {
  const none = (): never => {
    throw new Error('no bucket is expected')
  }

  it('check-plan refuses a plan that is not the manifest', async () => {
    const w = await world()
    const manifest = await write(w)
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), '3650-wrapper-'))
    try {
      const plan = path.join(dir, 'plan.tsv')
      const list = path.join(dir, 'written.jsonl')
      await fs.writeFile(list, w.staging.text('runs/100/written.jsonl'))
      const check = () =>
        main(['check-plan', '--plan', plan, '--manifest', list], none)
      const good = formatPromotionPlan(
        planManifestPromotion({
          entries: manifest,
          held: { all: false, dates: [] },
          indexDates: DATES,
          prodDates: new Set(DATES),
        }),
        STAGING,
        PROD
      )
      await fs.writeFile(plan, good)
      await expect(check()).resolves.toBeUndefined()
      await fs.writeFile(plan, good.split('\n').slice(1).join('\n'))
      await expect(check()).rejects.toThrow(/leaves out/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('restore-production puts production and staging back', async () => {
    const w = await world()
    const original = w.prod.dump()
    const manifest = await write(w)
    await backup(w, manifest)
    copyToProd(w, manifest)
    await main(['restore-production', '--promote-run-id', '200'], bucket =>
      bucket === PROD ? w.prod : w.staging
    )
    for (const { path: name } of manifest) {
      expect(w.prod.dump().get(name)).toBe(original.get(name))
      expect(w.staging.dump().get(name)).toBe(original.get(name))
    }
  })
})
