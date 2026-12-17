/**
 * snapshots/<date>/club-standing.json and v1/club-standing-latest.json in
 * the pipeline (#3595).
 *
 * compute-analytics writes the file into the date's snapshot directory, so
 * the per-date upload records it in the run manifest and promotion copies
 * it with its date. Pinned here:
 *   1. the content gate gives the file and the pointer their own kinds,
 *      always checked: schema (the key allowlist), the path's date, and
 *      keys that agree with the club numbers inside;
 *   2. the file is promoted with its date, the pointer as a global;
 *   3. the pointer moves only to a date whose file exists in staging, so a
 *      consumer never follows it to a missing object. `v1/latest.json` has
 *      no such guarantee: a failed race file leaves the date published
 *      without its club-standing.json.
 */

import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parse } from 'yaml'
import {
  CLUB_STANDING_LATEST_PATH,
  ClubStandingLatestSchema,
  clubStandingPath,
} from '@taverns-red/shared-contracts'
import { clubStandingLatestJson } from '../../manifests/cdnManifests.js'
import { classifyPromotionPath } from '../manifestPromotion.js'
import {
  checkObject,
  classifyObject,
  planContentChecks,
  type CheckContext,
  type StoredObject,
} from '../promotionContentGate.js'
import { CLUB_STANDING } from '../../../packages/shared-contracts/src/__tests__/__fixtures__/reader-payloads.js'

const DATE = CLUB_STANDING.date
const PATH = `snapshots/${DATE}/club-standing.json`
const AT = '2026-12-16T10:07:34.650Z'

const CTX: CheckContext = {
  latestSnapshotDate: DATE,
  availableDates: [DATE],
  clubHistoryShards: { staging: [], prod: [] },
}

const plain = (value: unknown): StoredObject => ({
  bytes: new TextEncoder().encode(JSON.stringify(value)),
})

const check = (p: string, value: unknown, ctx: CheckContext = CTX) =>
  checkObject({ path: p, kind: classifyObject(p)! }, plain(value), null, ctx)

describe('content gate: club-standing.json (#3595)', () => {
  it('is its own kind, and the pointer another', () => {
    expect(classifyObject(PATH)).toBe('club-standing')
    expect(classifyObject('config/club-standing.json')).toBe('json')
    expect(classifyObject(CLUB_STANDING_LATEST_PATH)).toBe(
      'club-standing-latest'
    )
  })

  it('is always checked, never sampled out', () => {
    const meta = (name: string) => ({ name, size: 1 })
    const plan = planContentChecks(
      [
        ...Array.from({ length: 20 }, (_, i) =>
          meta(`snapshots/${DATE}/district_${i + 100}.json`)
        ),
        meta(PATH),
        meta(CLUB_STANDING_LATEST_PATH),
      ],
      { random: () => 0, caps: { generic: 0 } }
    )
    expect(plan.checks.map(c => c.path).sort()).toEqual(
      [CLUB_STANDING_LATEST_PATH, PATH].sort()
    )
  })

  it('passes the published shape', () => {
    expect(check(PATH, CLUB_STANDING)).toBeNull()
  })

  it('fails a club with a field outside the allowlist', () => {
    const bad = structuredClone(CLUB_STANDING) as unknown as {
      clubs: Record<string, Record<string, unknown>>
    }
    bad.clubs['3045']!['address'] = '1 Main St'
    expect(check(PATH, bad)).toMatch(/schema/)
  })

  it('fails a file served under another date', () => {
    expect(
      check('snapshots/2026-12-14/club-standing.json', CLUB_STANDING)
    ).toMatch(/2026-12-15.*2026-12-14/)
  })

  it('fails a club filed under another number', () => {
    const bad = structuredClone(CLUB_STANDING)
    bad.clubs['3045'].clubNumber = '3046'
    expect(check(PATH, bad)).toMatch(/3045/)
  })

  it('fails a file with no clubs', () => {
    expect(check(PATH, { ...CLUB_STANDING, clubs: {} })).toMatch(/no clubs/)
  })

  it('fails a place beyond its group', () => {
    const bad = structuredClone(CLUB_STANDING)
    bad.clubs['3045'].standing.members.area = {
      rank: 9,
      of: 6,
      tied: false,
    }
    expect(check(PATH, bad)).toMatch(/3045.*members/)
  })

  it('fails a schemaVersion this release does not write', () => {
    expect(check(PATH, { ...CLUB_STANDING, schemaVersion: 0 })).toMatch(
      /schemaVersion/
    )
  })
})

describe('content gate: v1/club-standing-latest.json (#3595)', () => {
  const pointer = {
    _format: { version: '1.0.0', type: 'club-standing-latest' },
    date: DATE,
    path: PATH,
    generatedAt: AT,
  }

  it('passes a pointer to a date staging lists', () => {
    expect(check(CLUB_STANDING_LATEST_PATH, pointer)).toBeNull()
  })

  it('fails a pointer to a date staging does not list', () => {
    const ctx = { ...CTX, availableDates: ['2026-12-14'] }
    expect(check(CLUB_STANDING_LATEST_PATH, pointer, ctx)).toMatch(DATE)
  })

  it('fails when staging’s date list could not be read, rather than skip the check', () => {
    const ctx = { ...CTX, availableDates: [] }
    expect(check(CLUB_STANDING_LATEST_PATH, pointer, ctx)).toMatch(/dates/)
  })

  it('fails a pointer whose path is not its date’s file', () => {
    const bad = { ...(pointer as object), path: 'snapshots/2026-12-14/x.json' }
    expect(check(CLUB_STANDING_LATEST_PATH, bad)).toMatch(/path/)
  })
})

describe('the pointer builder (#3595)', () => {
  it('names the date and the file for that date', () => {
    const parsed = ClubStandingLatestSchema.parse(
      JSON.parse(clubStandingLatestJson(DATE, AT))
    )
    expect(parsed).toEqual({
      _format: { version: '1.0.0', type: 'club-standing-latest' },
      date: DATE,
      path: clubStandingPath(DATE),
      generatedAt: AT,
    })
    expect(parsed.path).toBe(PATH)
  })

  it('is written by the CDN manifest runner when given a date', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), '3595-runner-'))
    try {
      fs.writeFileSync(path.join(dir, 'dates.txt'), `${DATE}\n`)
      execFileSync(
        'npx',
        [
          'tsx',
          'scripts/manifests/build-cdn-manifests.ts',
          '--latest-date',
          DATE,
          '--latest-out',
          path.join(dir, 'latest.json'),
          '--dates-file',
          path.join(dir, 'dates.txt'),
          '--dates-out',
          path.join(dir, 'dates.json'),
          '--club-standing-date',
          DATE,
          '--club-standing-out',
          path.join(dir, 'club-standing-latest.json'),
        ],
        { cwd: process.cwd(), stdio: 'pipe' }
      )
      const written = JSON.parse(
        fs.readFileSync(path.join(dir, 'club-standing-latest.json'), 'utf-8')
      ) as { date: string }
      expect(written.date).toBe(DATE)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('promotion (#3595)', () => {
  it('moves the file with its date and the pointer as a global', () => {
    expect(classifyPromotionPath(PATH)).toEqual({ kind: 'date', date: DATE })
    expect(classifyPromotionPath(CLUB_STANDING_LATEST_PATH)).toEqual({
      kind: 'global',
    })
  })
})

interface Step {
  name?: string
  run?: string
}

const workflow = parse(
  fs.readFileSync(
    path.resolve(process.cwd(), '.github/workflows/data-pipeline.yml'),
    'utf-8'
  )
) as { jobs: Record<string, { steps?: Step[] }> }

const manifests = Object.values(workflow.jobs)
  .flatMap(j => j.steps ?? [])
  .find(s => s.name === 'Generate CDN manifests')!

describe('"Generate CDN manifests" moves the pointer only after the file exists (#3595)', () => {
  const run = manifests.run ?? ''

  it('asks staging for the latest date’s club-standing.json first', () => {
    expect(run).toMatch(
      /gcloud storage ls "gs:\/\/\$\{GCS_BUCKET\}\/snapshots\/\$\{LATEST_DATE\}\/club-standing\.json"/
    )
    expect(run).toContain('--club-standing-date "${LATEST_DATE}"')
  })

  it('uploads the pointer only when it was built, and no earlier than the existence check', () => {
    const check = run.indexOf('/club-standing.json"')
    const upload = run.indexOf('v1/club-standing-latest.json')
    expect(check).toBeGreaterThan(-1)
    expect(upload).toBeGreaterThan(check)
    expect(run).toMatch(
      /if \[ -f \/tmp\/club-standing-latest\.json \]; then[\s\S]*gcs-upload\.sh cdn-manifests cp[\s\S]*\/tmp\/club-standing-latest\.json "gs:\/\/\$\{GCS_BUCKET\}\/v1\/club-standing-latest\.json"/
    )
  })
})
