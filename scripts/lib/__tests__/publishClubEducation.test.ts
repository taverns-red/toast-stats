/**
 * #3619 — publish-club-education.sh, run for real against the gcloud shim:
 * create-only in staging and prod, content gate first, nothing written on a
 * refusal. And the daily education rollup is unchanged by the new raw folder.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync, type SpawnSyncReturns } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  CLUB_EDUCATION_PREFIX,
  EDUCATION_COMPARISON_RAW_PREFIX,
  educationComparisonRawObjectPath,
} from '@taverns-red/shared-contracts'
import {
  DISTRICTS,
  PY,
  builtBody,
  writeBuilt,
  writeReference,
} from './fixtures/clubEducation.js'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/pipeline/publish-club-education.sh')
const ROLLUP = path.join(REPO, 'scripts/pipeline/build-education-rollup.sh')
const SHIM = path.join(
  REPO,
  'scripts/lib/__tests__/fixtures/gcloud-shim/gcloud'
)
const FIX = path.join(REPO, 'scripts/lib/__tests__/fixtures/education-rollup')
const STAGING = 'test-staging'
const PROD = 'test-prod'
const PREFIX = `${CLUB_EDUCATION_PREFIX}/${PY}`

let tmp: string
let root: string
let dir: string
let ref: string
let shimLog: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'club-education-'))
  root = path.join(tmp, 'gcs')
  dir = path.join(tmp, 'built')
  ref = path.join(tmp, 'reference')
  shimLog = path.join(tmp, 'gcloud.log')
  for (const b of [STAGING, PROD]) {
    fs.mkdirSync(path.join(root, b), { recursive: true })
  }
  fs.mkdirSync(dir)
})
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

const env = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...process.env,
  GCLOUD: SHIM,
  SHIM_ROOT: root,
  SHIM_LOG: shimLog,
  SHIM_DOWNLOAD_DECOMPRESS: '1',
  RUN_MANIFEST_FILE: path.join(tmp, 'written.jsonl'),
  GITHUB_STEP_SUMMARY: path.join(tmp, 'summary.md'),
  ...extra,
})

const body = (districtId: string, count = 1, extra: object = {}): string =>
  builtBody(districtId, count, extra)

const build = (ids: string[], count = 1): void => writeBuilt(dir, ids, count)

function seed(bucket: string, objectPath: string, content: string): void {
  const dest = path.join(root, bucket, objectPath)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, content)
}

function objects(bucket: string): Record<string, string> {
  const base = path.join(root, bucket)
  return Object.fromEntries(
    fs
      .readdirSync(base, { recursive: true, withFileTypes: true })
      .filter(e => e.isFile())
      .map(e => path.join(e.parentPath, e.name))
      .sort()
      .map(f => [path.relative(base, f), fs.readFileSync(f, 'utf-8')])
  )
}

const run = (
  extra: Record<string, string>,
  ...buckets: string[]
): SpawnSyncReturns<string> =>
  spawnSync('bash', [SCRIPT, dir, PY, ref, ...buckets], {
    cwd: REPO,
    encoding: 'utf-8',
    env: env(extra),
  })

/**
 * The gate wants all 128 districts, too slow to upload through the shim, so
 * the upload tests stub it; clubEducationGate.test.ts and the gate tests
 * below run it.
 */
const publish = (...buckets: string[]) => run({ TSX: 'true' }, ...buckets)
const publishGated = (...buckets: string[]) => run({}, ...buckets)

const names = (ids: string[]) =>
  ids.map(id => `${PREFIX}/district_${id}.json`).sort()

describe('publish-club-education.sh (#3619)', () => {
  it('creates the files in staging only when no prod bucket is given', () => {
    build(['61', 'F', 'U'])
    const r = publish(STAGING)
    expect(r.status, r.stderr).toBe(0)
    expect(Object.keys(objects(STAGING))).toEqual(names(['61', 'F', 'U']))
    expect(objects(PROD)).toEqual({})
    expect(fs.readFileSync(shimLog, 'utf-8')).not.toContain(PROD)
    expect(JSON.parse(r.stdout)).toMatchObject({
      staging: { created: 3, unchanged: 0 },
    })
  })

  it('copies the staged files to prod, and a second run creates nothing', () => {
    build(['61', 'F'])
    expect(publish(STAGING).status).toBe(0)
    const r = publish(STAGING, PROD)
    expect(r.status, r.stderr).toBe(0)
    expect(objects(PROD)).toEqual(objects(STAGING))
    expect(JSON.parse(r.stdout)).toMatchObject({
      staging: { created: 0, unchanged: 2 },
      production: { created: 2, unchanged: 0 },
    })
    const again = publish(STAGING, PROD)
    expect(JSON.parse(again.stdout)).toMatchObject({
      production: { created: 0, unchanged: 2 },
    })
  })

  it('leaves every other published object alone', () => {
    for (const b of [STAGING, PROD]) {
      seed(b, 'derived/education-rollup/2025-2026.json', 'rollup')
      seed(b, 'v1/latest.json', 'latest')
    }
    build(['61'])
    expect(publish(STAGING, PROD).status).toBe(0)
    for (const b of [STAGING, PROD]) {
      const after = objects(b)
      expect(after['derived/education-rollup/2025-2026.json']).toBe('rollup')
      expect(after['v1/latest.json']).toBe('latest')
      expect(Object.keys(after)).toHaveLength(3)
    }
  })

  it.each([STAGING, PROD])(
    'refuses to overwrite a different file in %s, writing nothing anywhere',
    bucket => {
      seed(bucket, `${PREFIX}/district_61.json`, body('61', 9))
      build(['61', 'F'])
      const before = [objects(STAGING), objects(PROD)]
      const r = publish(STAGING, PROD)
      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain('refusing to overwrite')
      expect([objects(STAGING), objects(PROD)]).toEqual(before)
    }
  )

  it('refuses when a published district is missing from the build', () => {
    seed(PROD, `${PREFIX}/district_999.json`, body('999'))
    build(['61'])
    const r = publish(STAGING, PROD)
    expect(r.status).not.toBe(0)
    expect(objects(STAGING)).toEqual({})
  })

  it('writes nothing when a listing fails', () => {
    build(['61'])
    const r = run(
      { TSX: 'true', SHIM_FAIL_MATCH: `^ls gs://${PROD}` },
      STAGING,
      PROD
    )
    expect(r.status).not.toBe(0)
    expect(objects(STAGING)).toEqual({})
  })

  it.each([
    ['a file that breaks the contract', body('61', 1, { members: [] })],
    ['a file under another district’s name', body('62')],
    ['one no-data district', body('61', 1, { status: 'no-data', clubs: {} })],
  ])('the gate stops %s before any read of a bucket', (_label, content) => {
    writeBuilt(dir, DISTRICTS, 1)
    writeReference(ref, DISTRICTS, 1)
    fs.writeFileSync(path.join(dir, 'district_61.json'), content)
    const r = publishGated(STAGING, PROD)
    expect(r.status).not.toBe(0)
    expect(fs.existsSync(shimLog)).toBe(false)
  })

  it('runs the real gate on a matching build, then reads the buckets', () => {
    writeBuilt(dir, DISTRICTS, 1)
    writeReference(ref, DISTRICTS, 1)
    const r = run({ SHIM_FAIL_MATCH: `^ls gs://${STAGING}` }, STAGING)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('128 district files pass')
    expect(fs.readFileSync(shimLog, 'utf-8')).toContain(
      `ls gs://${STAGING}/${PREFIX}/`
    )
  })

  it('the gate stops an empty build and names mismatches in the summary', () => {
    expect(publishGated(STAGING).status).not.toBe(0)
    writeBuilt(dir, DISTRICTS, 1)
    writeReference(ref, DISTRICTS, 1)
    writeBuilt(dir, ['61'], 9)
    expect(publishGated(STAGING).status).not.toBe(0)
    expect(fs.existsSync(shimLog)).toBe(false)
    expect(fs.readFileSync(path.join(tmp, 'summary.md'), 'utf-8')).toMatch(
      /61 \(built 9, reports 1\)/
    )
  })
})

describe('the daily education rollup ignores the comparison folder (#3619)', () => {
  function rollup(withComparison: boolean) {
    const at = path.join(tmp, withComparison ? 'with' : 'without')
    const bucket = path.join(at, 'bucket')
    fs.cpSync(FIX, bucket, { recursive: true })
    if (withComparison) {
      const rel = educationComparisonRawObjectPath(PY, '49')
      const dest = path.join(bucket, rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(
        path.join(FIX, 'raw-education-ledger/2018-2019/district_111.json'),
        dest
      )
    }
    const log = path.join(at, 'gcloud.log')
    const r = spawnSync('bash', [ROLLUP, 'bucket'], {
      cwd: REPO,
      encoding: 'utf-8',
      env: env({
        SHIM_ROOT: at,
        SHIM_LOG: log,
        RAW_SOURCE_BUCKET: 'bucket',
        RUN_MANIFEST_FILE: path.join(at, 'written.jsonl'),
      }),
    })
    expect(r.status, r.stderr).toBe(0)
    const derived = Object.fromEntries(
      fs
        .readdirSync(path.join(bucket, 'derived'), {
          recursive: true,
          withFileTypes: true,
        })
        .filter(e => e.isFile())
        .map(e => path.join(e.parentPath, e.name))
        .sort()
        .map(f => [path.relative(bucket, f), fs.readFileSync(f, 'utf-8')])
    )
    return { summary: r.stdout, derived, log: fs.readFileSync(log, 'utf-8') }
  }

  it('builds the same output and never reads the folder', () => {
    const without = rollup(false)
    const withIt = rollup(true)
    expect(Object.keys(without.derived).length).toBeGreaterThan(0)
    expect(withIt.derived).toEqual(without.derived)
    expect(withIt.summary).toBe(without.summary)
    expect(withIt.log).not.toContain(EDUCATION_COMPARISON_RAW_PREFIX)
  })

  it('is named by no file of the daily pipeline', () => {
    const files = [
      '.github/workflows/data-pipeline.yml',
      'scripts/build-education-rollup.ts',
      ...fs
        .readdirSync(path.join(REPO, 'scripts/pipeline'))
        .filter(f => f !== 'publish-club-education.sh')
        .map(f => `scripts/pipeline/${f}`),
    ]
    const offenders = files.filter(f =>
      /raw-education-comparison|EDUCATION_COMPARISON/.test(
        fs.readFileSync(path.join(REPO, f), 'utf-8')
      )
    )
    expect(offenders).toEqual([])
  })
})
