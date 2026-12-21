/**
 * #3593: the census that runs after a restore writes to prod. A restore can
 * put back a file from before the street rewrite, and the planner has no
 * content check, so the published files are counted afterwards.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { CensusObject } from '../locationCensus.js'
import type { RestorePlan } from '../dataRestorePlan.js'
import { restoreCensus, restoredDates } from '../restoreCensus.js'
import { POST_RESTORE_CHECK_ON, parseStreetArgs } from '../streetRewrite.js'

const STREET = 'SENTINEL-12-Hidden-Lane'

const obj = (name: string, body: unknown): CensusObject => {
  const bytes = Buffer.from(JSON.stringify(body))
  return { name, size: bytes.length, read: async () => bytes }
}

const file = (date: string) => `snapshots/${date}/district_61.json`
const withStreet = { a: { address: { street: STREET } } }
const longPoint = { a: { coordinates: { lat: 45.12345, lng: -75.5 } } }
const clean = { a: { address: { city: 'Ottawa' } } }

const run = (objects: CensusObject[], dates: string[], on = true) =>
  restoreCensus(objects, dates, { on, log: () => {} })

describe('the switch (#3593)', () => {
  it('is off today', () => {
    expect(POST_RESTORE_CHECK_ON).toBe(false)
  })

  it('refuses a prod write while off, and allows dry runs and staging', () => {
    const base = ['--out-dir', 'o']
    const prod = [
      ...base,
      '--execute',
      '--confirm',
      'remove street in prod',
      '--backup-stamp',
      '20261222T120000Z',
    ]
    const off = { forwardRoundingMerged: false, postRestoreCheck: false }
    expect(parseStreetArgs(prod, off).ok).toBe(false)
    expect(parseStreetArgs(base, off).ok).toBe(true)
    expect(
      parseStreetArgs(
        [
          ...base,
          '--bucket',
          'staging',
          '--no-backup',
          '--execute',
          '--confirm',
          'remove street in staging',
        ],
        off
      ).ok
    ).toBe(true)
    expect(parseStreetArgs(prod, { ...off, postRestoreCheck: true }).ok).toBe(
      true
    )
  })
})

describe('restoredDates (#3593)', () => {
  it('takes the snapshot dates the plan restores, and nothing else', () => {
    const entry = (name: string, action: string) => ({
      name,
      action,
      liveGeneration: '2',
      reason: '',
    })
    const plan = {
      entries: [
        entry(file('2026-10-14'), 'restore'),
        entry('snapshots/2026-10-14/manifest.json', 'restore'),
        entry(file('2026-09-30'), 'restore'),
        entry(file('2026-10-15'), 'delete'),
        entry(file('2026-10-16'), 'noop'),
        entry('v1/latest.json', 'restore'),
      ],
    } as unknown as RestorePlan
    expect(restoredDates(plan)).toEqual(['2026-09-30', '2026-10-14'])
  })
})

describe('restoreCensus (#3593)', () => {
  it('passes clean restored dates and ignores other dates', async () => {
    const result = await run(
      [obj(file('2026-10-14'), clean), obj(file('2026-10-15'), withStreet)],
      ['2026-10-14']
    )
    expect(result.ok).toBe(true)
  })

  it.each([
    ['a street', withStreet],
    ['a coordinate over 3 decimals', longPoint],
    ['an unrecognised street key', { Address: { Street: STREET } }],
  ])(
    'fails %s when the switch is on, and passes it when off',
    async (_l, b) => {
      const objects = [obj(file('2026-10-14'), b)]
      expect((await run(objects, ['2026-10-14'])).ok).toBe(false)
      expect((await run(objects, ['2026-10-14'], false)).ok).toBe(true)
    }
  )

  it.each([true, false])(
    'fails when it reads no file or cannot read one (switch %s)',
    async on => {
      expect((await run([], ['2026-10-14'], on)).ok).toBe(false)
      const broken: CensusObject = {
        name: file('2026-10-14'),
        size: 1,
        read: async () => {
          throw new Error(STREET)
        },
      }
      expect((await run([broken], ['2026-10-14'], on)).ok).toBe(false)
    }
  )

  it('passes a restore with no snapshot date, saying so', async () => {
    const result = await run([], [])
    expect(result.ok).toBe(true)
    expect(result.markdown).toContain('No snapshot date was restored')
  })

  it('gives the rerun for the restored dates and the purge, with no value', async () => {
    const result = await run(
      [
        obj(file('2026-09-30'), withStreet),
        obj(file('2026-10-14'), withStreet),
      ],
      ['2026-09-30', '2026-10-14']
    )
    expect(result.markdown).toContain(
      'gh workflow run street-rewrite.yml --ref main -f target=prod -f from=2026-09-30 -f to=2026-10-14 -f dry_run=false -f confirm="remove street in prod"'
    )
    expect(result.markdown).toContain(
      "gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '/*'"
    )
    expect(result.markdown).toContain('owner')
    expect(result.markdown).not.toContain('SENTINEL')
  })
})

describe('the restore runbook (#3593)', () => {
  const text = fs.readFileSync(
    path.join(process.cwd(), 'docs/runbooks/data-restore.md'),
    'utf-8'
  )

  it('requires the census in the manual command sequence', () => {
    expect(text).toContain(
      'npx tsx scripts/restore-census.ts --plan "$WORK/plan.json"'
    )
  })

  it('says a hand-run restore has no guard', () => {
    expect(text).toContain(
      'A hand-run `gcloud storage restore` has no guard for the 30-day soft-delete window.'
    )
  })
})
