/**
 * The education rollup in the pipeline (#1801, epic #1781; ADR-015 parity).
 *
 * scripts/pipeline/build-education-rollup.sh reads the persisted ledger
 * inputs from STAGING — raw-education-ledger/ (#1802), each reports PY's
 * newest snapshots/<date>/district_*_reports.json, each PY's last
 * all-districts-rankings.json and config/district-region-history.json —
 * folds them (scripts/lib/educationRollup.ts) and uploads
 * derived/education-rollup/{<PY>,index}.json to staging, recorded in the run
 * manifest. derived/ is not a promoted prefix: nothing reaches prod until
 * scoped promotion (#1763) lists it. The contracts here:
 *   1. run for real against the gcloud shim (D10) on recorded fixtures, it
 *      writes schema-valid per-PY objects and the index, plain JSON, under
 *      derived/education-rollup/ only, index last, every object recorded;
 *   2. a PY with no reports at any of its recent dates is omitted and named,
 *      never written as zeros; a missing input degrades, a listing error
 *      fails closed with nothing uploaded;
 *   3. no prod write (the #1755 guard);
 *   4. process-dates.sh runs it once after its loop, non-fatally, and daily
 *      runs the same script in its own job after place-reports (#2028).
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterAll,
  afterEach,
} from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'
import { parse } from 'yaml'
import {
  DistrictRegionHistorySchema,
  DistrictReportsDatasetSchema,
  EducationRollupIndexSchema,
  EducationRollupProgramYearSchema,
  EducationTimelineEntitySchema,
} from '@taverns-red/shared-contracts'
import {
  foldReportsDate,
  ghostFromTimeline,
  joinTimeline,
  splitTimeline,
  upsertTimelineDate,
  withPrior,
  type EducationTimeline,
} from '../educationTimeline.js'
import { prodWriteReasons, type Workflow } from '../prodWriteGuard.js'
import { PROMOTED_PREFIXES } from '../promotionContentGate.js'
import { writeStubExecutable } from './stubExecutable.js'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/pipeline/build-education-rollup.sh')
const PROCESS_DATES = path.join(REPO, 'scripts/pipeline/process-dates.sh')
const SHIM = path.join(
  REPO,
  'scripts/lib/__tests__/fixtures/gcloud-shim/gcloud'
)
const STUBS = path.join(REPO, 'scripts/lib/__tests__/fixtures/process-dates')
const FIX = path.join(REPO, 'scripts/lib/__tests__/fixtures/education-rollup')
const BUCKET = 'test-bucket'
const PREFIX = 'derived/education-rollup/'

let tmp: string
let root: string
let shimLog: string
let stubLog: string
let summary: string
let manifest: string

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'education-rollup-'))
  root = path.join(tmp, 'gcs')
  shimLog = path.join(tmp, 'gcloud.log')
  stubLog = path.join(tmp, 'stubs.log')
  summary = path.join(tmp, 'summary.md')
  manifest = path.join(tmp, 'written.jsonl')
  fs.mkdirSync(path.join(root, BUCKET), { recursive: true })
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

function shimEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GCLOUD: SHIM,
    SHIM_ROOT: root,
    RAW_SOURCE_BUCKET: BUCKET,
    SHIM_LOG: shimLog,
    SHIM_DOWNLOAD_DECOMPRESS: '1',
    CACHE_DIR: path.join(tmp, 'cache'),
    GITHUB_STEP_SUMMARY: summary,
    RUN_MANIFEST_FILE: manifest,
    ...extra,
  }
}

function runScript(extra: Record<string, string> = {}) {
  return spawnSync('bash', [SCRIPT, BUCKET], {
    cwd: REPO,
    encoding: 'utf-8',
    env: shimEnv(extra),
  })
}

/** Stage one fixture object; `gzip` = as the pipeline stages it (-Z). */
function put(objectPath: string, from: string, gzip: boolean): void {
  const dest = path.join(root, BUCKET, objectPath)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const bytes = fs.readFileSync(path.join(FIX, from))
  fs.writeFileSync(dest, gzip ? zlib.gzipSync(bytes) : bytes)
  const meta = path.join(root, '.meta', BUCKET, objectPath)
  fs.mkdirSync(path.dirname(meta), { recursive: true })
  fs.writeFileSync(
    meta,
    `${gzip ? 'content-encoding=gzip\n' : ''}content-type=application/json\n`
  )
}

/** Every recorded fixture at its staging path, encoded as staging has it. */
function seedAll(): void {
  for (const rel of fs
    .readdirSync(FIX, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(FIX, path.join(e.parentPath, e.name)))) {
    // Snapshots are uploaded -Z; the ledger and config/ are plain JSON.
    put(rel, rel, rel.startsWith('snapshots/'))
  }
  // 2020-21: a PY with a snapshot (rankings) but no reports at any date.
  put(
    'snapshots/2021-06-30/all-districts-rankings.json',
    'snapshots/2020-06-30/all-districts-rankings.json',
    true
  )
}

function allObjects(): string[] {
  const dir = path.join(root, BUCKET)
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort()
}
const rollupObjects = () => allObjects().filter(o => o.startsWith(PREFIX))
// The timeline sits beside the rollup (#2591), under its own prefix.
const TL_PREFIX = 'derived/education-timeline/'
const timelineObjects = () => allObjects().filter(o => o.startsWith(TL_PREFIX))
const isDerived = (o: string) => o.startsWith(PREFIX) || o.startsWith(TL_PREFIX)

function readObject(objectPath: string): unknown {
  return JSON.parse(
    fs.readFileSync(path.join(root, BUCKET, objectPath), 'utf-8')
  )
}

/**
 * #2989: build "the state after one run" once, for a describe's beforeAll.
 * `setup` stages the bucket (it runs with the globals pointed at a private
 * directory); the script then runs once there. Each test copies the result
 * back with `restorePrimed` and spawns the script only for the behaviour
 * under test. Every spawn costs ~1.5 s idle and 5 to 11 s under load.
 */
function primeRun(
  setup: () => void,
  env: (dir: string) => Record<string, string> = () => ({})
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'education-rollup-primed-'))
  const saved = { tmp, root, shimLog, summary, manifest }
  tmp = dir
  root = path.join(dir, 'gcs')
  shimLog = path.join(dir, 'gcloud.log')
  summary = path.join(dir, 'summary.md')
  manifest = path.join(dir, 'written.jsonl')
  try {
    fs.mkdirSync(path.join(root, BUCKET), { recursive: true })
    setup()
    const r = runScript(env(dir))
    if (r.status !== 0) throw new Error(`priming run failed: ${r.stderr}`)
  } finally {
    ;({ tmp, root, shimLog, summary, manifest } = saved)
  }
  return dir
}

/** Copy a primed state (bucket and, if any, ledger seed) into this test. */
function restorePrimed(dir: string): void {
  fs.cpSync(path.join(dir, 'gcs'), root, { recursive: true })
  if (fs.existsSync(path.join(dir, 'seed'))) {
    fs.cpSync(path.join(dir, 'seed'), path.join(tmp, 'seed'), {
      recursive: true,
    })
  }
}

function lines(file: string): string[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean)
    : []
}

describe('build-education-rollup.sh: staging derived/education-rollup/', () => {
  it('uploads one schema-valid object per PY and the index', () => {
    seedAll()
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(rollupObjects()).toEqual(
      ['2003-2004', '2018-2019', '2019-2020', '2026-2027', 'index']
        .map(k => `${PREFIX}${k}.json`)
        .sort()
    )
    const y2018 = EducationRollupProgramYearSchema.parse(
      readObject(`${PREFIX}2018-2019.json`)
    )
    expect(y2018.source).toBe('ledger-history')
    expect(y2018.world.totals.awards).toBe(201)
    // 85 is in the 2019-06-30 rankings but has no 2018-19 ledger file.
    expect(y2018.districts['85']).toMatchObject({ reason: 'no-file' })
    expect(y2018.regions?.['08']?.districtsAvailable).toEqual(['111'])

    const y2026 = EducationRollupProgramYearSchema.parse(
      readObject(`${PREFIX}2026-2027.json`)
    )
    expect(y2026).toMatchObject({ source: 'reports', sourceDate: '2026-10-12' })
    const d49 = y2026.districts['49']
    expect(d49?.status === 'available' && d49.awards.membersWithAward).toBe(65)
    expect(y2026.districts['61']).toMatchObject({ reason: 'no-file' })
  })

  it('names a PY with no reports at any date as omitted, never zeros', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const index = EducationRollupIndexSchema.parse(
      readObject(`${PREFIX}index.json`)
    )
    expect(index.programYears.map(p => p.programYear)).toEqual([
      '2003-2004',
      '2018-2019',
      '2019-2020',
      '2026-2027',
    ])
    expect(index.omittedProgramYears.map(o => o.programYear)).toEqual([
      '2020-2021',
    ])
    expect(index.asOf).toBe('2026-10-12')
    expect(rollupObjects()).not.toContain(`${PREFIX}2020-2021.json`)
  })

  it('uploads plain JSON (internal, no -Z), the index after every PY object', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    for (const obj of rollupObjects()) {
      const meta = fs.readFileSync(
        path.join(root, '.meta', BUCKET, obj),
        'utf-8'
      )
      expect(meta, obj).not.toContain('content-encoding=gzip')
      expect(meta, obj).toContain('content-type=application/json')
    }
    const uploads = lines(shimLog).filter(l =>
      /^storage cp .*gs:\/\/\S+\/derived\/education-rollup\/$/.test(l)
    )
    expect(uploads.at(-1)).toMatch(/index\.json gs:/)
    expect(uploads.slice(0, -1).join('\n')).not.toContain('index.json')
  })

  it('records every object in the run manifest with the sha256 of its bytes', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const recorded = lines(manifest).map(
      l => JSON.parse(l) as { path: string; sha256: string; stage: string }
    )
    expect(recorded.map(e => e.path).sort()).toEqual(
      [...rollupObjects(), ...timelineObjects()].sort()
    )
    for (const e of recorded) {
      expect(e.stage).toBe('education-rollup')
      const bytes = fs.readFileSync(path.join(root, BUCKET, e.path))
      expect(e.sha256, e.path).toBe(
        createHash('sha256').update(bytes).digest('hex')
      )
    }
  })

  it('writes nothing outside derived/education-rollup/ and derived/education-timeline/', () => {
    seedAll()
    const before = allObjects().filter(o => !isDerived(o))
    expect(runScript().status).toBe(0)
    expect(allObjects().filter(o => !isDerived(o))).toEqual(before)
  })

  it('reads each reports PY at its newest date only, and only one rankings file per PY', () => {
    seedAll()
    // An older 2026-27 date with reports: listed, never downloaded.
    put(
      'snapshots/2026-10-11/district_49_reports.json',
      'snapshots/2026-10-12/district_49_reports.json',
      true
    )
    put(
      'snapshots/2026-10-11/all-districts-rankings.json',
      'snapshots/2026-10-12/all-districts-rankings.json',
      true
    )
    expect(runScript().status).toBe(0)
    const reads = lines(shimLog)
      .filter(l => /^storage cp gs:\/\/\S+\/snapshots\//.test(l))
      .map(l => /snapshots\/([\d-]+)\/(\S+)/.exec(l)?.slice(1, 3).join('/'))
    expect(reads).not.toContain('2026-10-11/district_*_reports.json')
    expect(reads).not.toContain('2026-10-11/all-districts-rankings.json')
    expect(reads).toContain('2026-10-12/district_*_reports.json')
  })

  it('prints one JSON summary line on stdout (R4)', () => {
    seedAll()
    const r = runScript()
    const out = r.stdout.trim().split('\n')
    expect(out).toHaveLength(1)
    expect(JSON.parse(out[0]!)).toMatchObject({
      programYears: 4,
      omitted: 1,
    })
    expect(fs.readFileSync(summary, 'utf-8')).toMatch(/education rollup/i)
  })

  it('reads gzip-stored reports under gcloud 568 too (bytes as stored)', () => {
    seedAll()
    const r = runScript({ SHIM_DOWNLOAD_DECOMPRESS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(rollupObjects()).toContain(`${PREFIX}2026-2027.json`)
  })

  it('without a ledger history, the ledger years are omitted and the rest still build', () => {
    seedAll()
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger'), {
      recursive: true,
    })
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::warning::.*raw-education-ledger/)
    expect(rollupObjects()).toContain(`${PREFIX}2026-2027.json`)
    expect(rollupObjects()).not.toContain(`${PREFIX}2003-2004.json`)
  })

  it('an empty ledger listing while the previous index names ledger years fails, and the previous copy stands (#2695)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const indexPath = path.join(root, BUCKET, `${PREFIX}index.json`)
    const before = fs.readFileSync(indexPath, 'utf-8')
    expect(before).toContain('ledger-history')
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger'), {
      recursive: true,
    })
    const r = runScript()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/::error::.*raw-education-ledger.*previous/)
    expect(fs.readFileSync(indexPath, 'utf-8')).toBe(before)
  })

  it('a partial ledger listing that drops a ledger year the previous index names fails, naming it, and the previous copy stands (#3313)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const indexPath = path.join(root, BUCKET, `${PREFIX}index.json`)
    const before = fs.readFileSync(indexPath, 'utf-8')
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger/2018-2019'), {
      recursive: true,
    })
    const r = runScript()
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/::error::.*raw-education-ledger.*2018-2019/)
    expect(r.stderr).not.toMatch(/::error::.*2003-2004/)
    expect(fs.readFileSync(indexPath, 'utf-8')).toBe(before)
  })

  it('CONTENT_GATE_RETIRE_EDUCATION_YEARS lets the rollup drop a ledger year on purpose, and says which years it retired (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger/2018-2019'), {
      recursive: true,
    })
    const r = runScript({ CONTENT_GATE_RETIRE_EDUCATION_YEARS: '2018-2019' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(
      /::warning::.*CONTENT_GATE_RETIRE_EDUCATION_YEARS.*2018-2019/
    )
    expect(fs.readFileSync(summary, 'utf-8')).toMatch(
      /retired.*CONTENT_GATE_RETIRE_EDUCATION_YEARS.*2018-2019/i
    )
    const index = EducationRollupIndexSchema.parse(
      readObject(`${PREFIX}index.json`)
    )
    const years = index.programYears.map(p => p.programYear)
    expect(years).not.toContain('2018-2019')
    expect(years).toContain('2003-2004')
  })

  it('in a workflow run, the override writes the retired years to runs/<id>/retired-education-years.json (#3337)', () => {
    seedAll()
    const r = runScript({
      CONTENT_GATE_RETIRE_EDUCATION_YEARS: '2018-2019, 2004-2005',
      GITHUB_RUN_ID: '424242',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(readObject('runs/424242/retired-education-years.json')).toEqual({
      kind: 'retired-education-years',
      runId: '424242',
      programYears: ['2004-2005', '2018-2019'],
    })
    // The run manifest stays one upload per line: its readers would refuse
    // any other kind of line.
    expect(lines(manifest).some(l => l.includes('retired-education'))).toBe(
      false
    )
  })

  it('without the override, a workflow run writes no retired-years record (#3337)', () => {
    seedAll()
    const r = runScript({ GITHUB_RUN_ID: '424242' })
    expect(r.status, r.stderr).toBe(0)
    expect(allObjects().filter(o => o.startsWith('runs/'))).toEqual([])
  })

  it('a retired-years record that cannot be written fails closed with nothing uploaded (#3337)', () => {
    seedAll()
    const r = runScript({
      CONTENT_GATE_RETIRE_EDUCATION_YEARS: '2018-2019',
      GITHUB_RUN_ID: '424242',
      SHIM_FAIL_MATCH: '^cp .*retired-education-years',
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/::error::.*retired-education-years/)
    expect(rollupObjects()).toEqual([])
  })

  it('a CONTENT_GATE_RETIRE_EDUCATION_YEARS value that is not a program year fails closed with nothing uploaded (#3337)', () => {
    seedAll()
    const r = runScript({ CONTENT_GATE_RETIRE_EDUCATION_YEARS: '2018-2020' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(
      /::error::.*CONTENT_GATE_RETIRE_EDUCATION_YEARS.*2018-2020/
    )
    expect(rollupObjects()).toEqual([])
  })

  /** Stage later snapshot dates, as the daily runs after the first build do. */
  function stageLaterDates(...dates: string[]): void {
    for (const d of dates) {
      put(
        `snapshots/${d}/all-districts-rankings.json`,
        'snapshots/2026-10-12/all-districts-rankings.json',
        true
      )
    }
  }

  it('a refusal the run before also met sets refusal_persists=true and says ::error:: (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger/2018-2019'), {
      recursive: true,
    })
    // Two dates staged since the index's asOf (2026-10-12): the run that
    // staged 2026-10-13 did not rebuild either.
    stageLaterDates('2026-10-13', '2026-10-14')
    const out = path.join(tmp, 'github-output')
    const r = runScript({ GITHUB_OUTPUT: out })
    expect(r.status).toBe(1)
    expect(lines(out)).toContain('refusal_persists=true')
    expect(r.stderr).toMatch(/::error::.*more than one run.*2018-2019/)
  })

  it('a first refusal does not set refusal_persists (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger/2018-2019'), {
      recursive: true,
    })
    stageLaterDates('2026-10-13')
    const out = path.join(tmp, 'github-output')
    const r = runScript({ GITHUB_OUTPUT: out })
    expect(r.status).toBe(1)
    expect(lines(out)).not.toContain('refusal_persists=true')
    expect(r.stderr).not.toMatch(/more than one run/)
  })

  it('a refusal whose snapshot listing fails sets refusal_persists=true: it cannot show the refusal is new (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger/2018-2019'), {
      recursive: true,
    })
    stageLaterDates('2026-10-13')
    const out = path.join(tmp, 'github-output')
    const r = runScript({
      GITHUB_OUTPUT: out,
      SHIM_FAIL_MATCH: '^ls .*all-districts-rankings',
    })
    expect(r.status).toBe(1)
    expect(lines(out)).toContain('refusal_persists=true')
  })

  it('a refusal against an index with no asOf sets refusal_persists=true (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const indexPath = path.join(root, BUCKET, `${PREFIX}index.json`)
    const index = JSON.parse(fs.readFileSync(indexPath, 'utf-8'))
    fs.writeFileSync(indexPath, JSON.stringify({ ...index, asOf: null }))
    fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger/2018-2019'), {
      recursive: true,
    })
    const out = path.join(tmp, 'github-output')
    const r = runScript({ GITHUB_OUTPUT: out })
    expect(r.status).toBe(1)
    expect(lines(out)).toContain('refusal_persists=true')
    expect(r.stderr).toMatch(/::error::.*more than one run.*asOf none/)
  })

  it('a failed read of the previous index fails closed with nothing uploaded (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const before = rollupObjects().map(o => [
      o,
      fs.readFileSync(path.join(root, BUCKET, o), 'utf-8'),
    ])
    fs.rmSync(manifest, { force: true })
    const r = runScript({
      SHIM_FAIL_MATCH: '^cp .*education-rollup/index\\.json',
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/::error::.*index\.json/)
    expect(lines(manifest)).toEqual([])
    expect(
      rollupObjects().map(o => [
        o,
        fs.readFileSync(path.join(root, BUCKET, o), 'utf-8'),
      ])
    ).toEqual(before)
  })

  it('downloads the previous index once (#3337)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    fs.rmSync(shimLog, { force: true })
    expect(runScript().status).toBe(0)
    const reads = lines(shimLog).filter(l =>
      /^storage cp gs:\/\/[^ ]+\/derived\/education-rollup\/index\.json /.test(
        l
      )
    )
    expect(reads).toHaveLength(1)
  })

  it('without a region history, every region block is null; districts and world still build', () => {
    seedAll()
    fs.rmSync(path.join(root, BUCKET, 'config/district-region-history.json'))
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::warning::.*district-region-history/)
    const y = EducationRollupProgramYearSchema.parse(
      readObject(`${PREFIX}2026-2027.json`)
    )
    expect(y.regions).toBeNull()
    expect(y.world.totals.awards).toBe(86)
  })

  it('a listing error fails closed (exit 1) with nothing uploaded', () => {
    seedAll()
    const r = runScript({ SHIM_FAIL_MATCH: '^ls .*snapshots' })
    expect(r.status).toBe(1)
    expect(rollupObjects()).toEqual([])
  })

  it('usage: exactly one bucket argument (exit 2)', () => {
    const r = spawnSync('bash', [SCRIPT], { cwd: REPO, encoding: 'utf-8' })
    expect(r.status).toBe(2)
  })
})

// #2591: the education timeline is built beside the rollup, incrementally,
// one object per entity (world, region, district).
describe('build-education-rollup.sh: the education timeline (#2591)', () => {
  const TLP = 'derived/education-timeline'
  const WORLD = `${TLP}/2026-2027/world.json`
  const REGION = `${TLP}/2026-2027/region-01.json`
  const DISTRICT = `${TLP}/2026-2027/district-49.json`
  const d49 = DistrictReportsDatasetSchema.parse(
    JSON.parse(
      fs.readFileSync(
        path.join(FIX, 'snapshots/2026-10-12/district_49_reports.json'),
        'utf-8'
      )
    )
  )
  const history = DistrictRegionHistorySchema.parse(
    JSON.parse(
      fs.readFileSync(
        path.join(FIX, 'config/district-region-history.json'),
        'utf-8'
      )
    )
  )
  /** What an earlier day's run left in the bucket: the PY's entity files. */
  const filesAt = (programYear: string, date: string, records = 30) => {
    const ach = d49.sections.educationAchievements
    const earlier = {
      ...d49,
      programYear,
      sections: {
        ...d49.sections,
        educationAchievements: ach && {
          ...ach,
          records: ach.records.slice(0, records),
        },
      },
    }
    return splitTimeline(
      upsertTimelineDate(
        null,
        programYear,
        date,
        foldReportsDate({
          programYear,
          date,
          reports: [earlier],
          regionHistory: history,
        })
      )
    )
  }
  const putJson = (objectPath: string, value: unknown): void => {
    const dest = path.join(root, BUCKET, objectPath)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, JSON.stringify(value))
    const meta = path.join(root, '.meta', BUCKET, objectPath)
    fs.mkdirSync(path.dirname(meta), { recursive: true })
    fs.writeFileSync(meta, 'content-type=application/json\n')
  }
  const putFiles = (
    programYear: string,
    files: ReadonlyMap<string, unknown>,
    only?: string[]
  ): void => {
    for (const [name, f] of files) {
      if (only && !only.includes(name)) continue
      putJson(`${TLP}/${programYear}/${name}`, f)
    }
  }
  /**
   * 20 more district files with a point at `date` only, which a fold of a
   * later date keeps, so removing one emptied file stays within the 5% a
   * year may lose in one run (#3387).
   */
  const padYear = (programYear: string, date: string): void => {
    const d = filesAt(programYear, date).get('district-49.json')
    if (!d) throw new Error('district-49 file')
    for (let i = 0; i < 20; i++) {
      putJson(`${TLP}/${programYear}/district-P${i}.json`, {
        ...d,
        entity: { kind: 'district', id: `P${i}` },
      })
    }
  }
  const readEntity = (o: string) =>
    EducationTimelineEntitySchema.parse(readObject(o))
  const timelineUploads = () =>
    lines(shimLog).filter(l =>
      /^storage cp .*gs:\/\/\S+\/derived\/education-timeline\/\S+\/$/.test(l)
    )
  const timelineReads = () =>
    lines(shimLog).filter(l =>
      /^storage cp gs:\/\/\S+\/derived\/education-timeline\//.test(l)
    )

  // #2989: tests that need "the state after one run" start from it instead
  // of spawning the script to make it. Here the first run is only setup.
  describe('from the state a priming run left (#2989)', () => {
    describe('after a same-day run (the day before already in the bucket)', () => {
      let primed: string
      beforeAll(() => {
        primed = primeRun(() => {
          seedAll()
          putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
        })
      })
      afterAll(() => fs.rmSync(primed, { recursive: true, force: true }))
      beforeEach(() => restorePrimed(primed))

      it('starts with the timeline files in the bucket and no script run of its own', () => {
        expect(timelineObjects()).toContain(WORLD)
        expect(lines(shimLog)).toEqual([])
      })

      it('re-running the same day writes no timeline file at all', () => {
        const once = timelineObjects().map(o =>
          fs.readFileSync(path.join(root, BUCKET, o), 'utf-8')
        )
        expect(runScript().status).toBe(0)
        expect(timelineUploads()).toEqual([])
        expect(
          timelineObjects().map(o =>
            fs.readFileSync(path.join(root, BUCKET, o), 'utf-8')
          )
        ).toEqual(once)
      })
    })

    describe('after a first run', () => {
      let primed: string
      beforeAll(() => {
        primed = primeRun(seedAll)
      })
      afterAll(() => fs.rmSync(primed, { recursive: true, force: true }))
      beforeEach(() => restorePrimed(primed))

      it('starts with the rollup index in the bucket and no script run of its own', () => {
        expect(rollupObjects()).toContain(`${PREFIX}index.json`)
        expect(lines(shimLog)).toEqual([])
      })

      it('a bad file keeps the previous index row for its PY and says ::error:: (review fix 2)', () => {
        const before = EducationRollupIndexSchema.parse(
          readObject(`${PREFIX}index.json`)
        ).timelines
        expect(before).toHaveLength(1)
        putJson(WORLD, { not: 'a timeline' })
        const r = runScript()
        expect(r.status, r.stderr).toBe(0)
        expect(r.stderr).toMatch(/::error::.*education timeline.*2026-2027/)
        expect(
          EducationRollupIndexSchema.parse(readObject(`${PREFIX}index.json`))
            .timelines
        ).toEqual(before)
        expect(readObject(WORLD)).toEqual({ not: 'a timeline' })
      })
    })
  })

  it('seeds the current PY only: one schema-valid file per entity, last point = the rollup', () => {
    seedAll()
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(timelineObjects()).toEqual([DISTRICT, REGION, WORLD].sort())
    const y = EducationRollupProgramYearSchema.parse(
      readObject(`${PREFIX}2026-2027.json`)
    )
    const w = readEntity(WORLD)
    expect(w.entity).toEqual({ kind: 'world', id: null })
    expect(w.points.map(p => p.date)).toEqual(['2026-10-12'])
    const p = w.points.at(-1)
    expect(p).toBeDefined()
    if (!p) return
    expect(
      p.levels.reduce((a, b) => a + b, 0) + p.dtm + p.legacy + p.other
    ).toBe(y.world.totals.awards)
    expect(readEntity(DISTRICT).entity).toEqual({ kind: 'district', id: '49' })
    expect(readEntity(REGION).entity).toEqual({ kind: 'region', id: '01' })
  })

  it('names the PY prefix in the rollup index (additively)', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const index = EducationRollupIndexSchema.parse(
      readObject(`${PREFIX}index.json`)
    )
    expect(index.timelines).toEqual([
      {
        programYear: '2026-2027',
        prefix: `${TLP}/2026-2027`,
        asOf: '2026-10-12',
        dates: 1,
        priorGrain: null,
      },
    ])
  })

  it('appends today to every entity file and keeps the earlier points', () => {
    seedAll()
    const earlier = filesAt('2026-2027', '2026-10-11')
    putFiles('2026-2027', earlier)
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    for (const [obj, name] of [
      [WORLD, 'world.json'],
      [DISTRICT, 'district-49.json'],
      [REGION, 'region-01.json'],
    ] as const) {
      const e = readEntity(obj)
      expect(
        e.points.map(p => p.date),
        obj
      ).toEqual(['2026-10-11', '2026-10-12'])
      expect(e.points[0]).toEqual(earlier.get(name)?.points[0])
    }
  })

  it('an entity that did not report today is not rewritten', () => {
    seedAll()
    const earlier = filesAt('2026-2027', '2026-10-11')
    putFiles('2026-2027', earlier)
    const d = earlier.get('district-49.json')
    if (!d) throw new Error('district file')
    const D61 = `${TLP}/2026-2027/district-61.json`
    putJson(D61, { ...d, entity: { kind: 'district', id: '61' } })
    const before = fs.readFileSync(path.join(root, BUCKET, D61), 'utf-8')
    expect(runScript().status).toBe(0)
    expect(fs.readFileSync(path.join(root, BUCKET, D61), 'utf-8')).toBe(before)
    expect(timelineUploads().join('\n')).not.toContain('district-61.json')
    expect(timelineUploads().join('\n')).toContain('district-49.json')
  })

  it('reads the current PY once, and only the world.json of any other PY', () => {
    seedAll()
    putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
    putFiles('2025-2026', filesAt('2025-2026', '2025-10-11'))
    expect(runScript().status).toBe(0)
    const reads = timelineReads()
    // The current PY's files, last year's world.json, and (review fix 1) the
    // prior-year files of entities that have no ghost yet, fetched by name.
    expect(reads).toHaveLength(3)
    expect(reads.some(l => l.includes('/2026-2027/*.json'))).toBe(true)
    expect(reads.some(l => l.includes('/2025-2026/world.json'))).toBe(true)
    expect(reads.join('\n')).not.toContain('/2025-2026/*.json')
    expect(reads.join('\n')).not.toContain('/2026-2027/district-')
    const index = EducationRollupIndexSchema.parse(
      readObject(`${PREFIX}index.json`)
    )
    expect(index.timelines?.map(t => t.programYear)).toEqual([
      '2025-2026',
      '2026-2027',
    ])
  })

  it('the first run of a PY takes its ghost from last year’s files', () => {
    seedAll()
    putFiles('2025-2026', filesAt('2025-2026', '2025-10-12'))
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(readEntity(WORLD).prior).toMatchObject({
      programYear: '2025-2026',
      source: 'timeline',
      grain: 'day',
    })
    expect(readEntity(DISTRICT).prior?.points).toHaveLength(1)
    const index = EducationRollupIndexSchema.parse(
      readObject(`${PREFIX}index.json`)
    )
    expect(
      index.timelines?.find(t => t.programYear === '2026-2027')
    ).toMatchObject({
      priorGrain: 'day',
    })
  })

  it('uploads the entity files before the rollup index, recorded in the manifest', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    const ups = lines(shimLog).filter(l =>
      /^storage cp .*gs:\/\/\S+\/derived\//.test(l)
    )
    const tl = ups.findIndex(l => l.includes('derived/education-timeline/'))
    const idx = ups.findIndex(l => /index\.json gs:/.test(l))
    expect(tl).toBeGreaterThanOrEqual(0)
    expect(tl).toBeLessThan(idx)
    const recorded = lines(manifest).map(
      l => (JSON.parse(l) as { path: string }).path
    )
    for (const o of [WORLD, REGION, DISTRICT]) expect(recorded).toContain(o)
  })

  it('an unreadable existing file leaves its PY alone and unnamed; the rollup still builds', () => {
    seedAll()
    putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
    putJson(WORLD, { not: 'a timeline' })
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::error::.*education timeline/)
    expect(readObject(WORLD)).toEqual({ not: 'a timeline' })
    expect(rollupObjects()).toContain(`${PREFIX}2026-2027.json`)
    const index = EducationRollupIndexSchema.parse(
      readObject(`${PREFIX}index.json`)
    )
    expect(index.timelines ?? []).toEqual([])
  })

  it('an entity of the current PY without a ghost takes the prior-year file of the same name (review fix 1)', () => {
    seedAll()
    putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
    putFiles('2025-2026', filesAt('2025-2026', '2025-10-12'))
    const r = runScript()
    expect(r.status, r.stderr).toBe(0)
    expect(readEntity(DISTRICT).prior).toMatchObject({
      programYear: '2025-2026',
      source: 'timeline',
      grain: 'day',
    })
    expect(readEntity(WORLD).prior?.programYear).toBe('2025-2026')
    // Fetched by name, not the whole prior prefix.
    expect(timelineReads().join('\n')).not.toContain('/2025-2026/*.json')
  })

  // #3321: the prior year's June 30 close, staged after the new year began,
  // must reach the prior year's timeline; the new year's files stay as they are.
  describe('a late re-collection of the prior year close (#3321)', () => {
    const PRIOR_PY = '2025-2026'
    const PRIOR_WORLD = `${TLP}/${PRIOR_PY}/world.json`
    const PRIOR_DISTRICT = `${TLP}/${PRIOR_PY}/district-49.json`
    const stageClose = (): void => {
      putJson('snapshots/2026-06-30/district_49_reports.json', {
        ...d49,
        programYear: PRIOR_PY,
      })
      put(
        'snapshots/2026-06-30/all-districts-rankings.json',
        'snapshots/2026-10-12/all-districts-rankings.json',
        true
      )
    }
    // #3367: the new year's ghosts follow a refolded prior year, so a run
    // with the close keeps the rest of each new-year file as it was.
    const currentMinusGhost = () =>
      timelineObjects()
        .filter(o => o.startsWith(`${TLP}/2026-2027/`))
        .map(o => [o, { ...readEntity(o), prior: undefined }])

    it('folds the close into the prior year and names its new asOf in the index', () => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
      putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
      stageClose()
      const r = runScript()
      expect(r.status, r.stderr).toBe(0)
      for (const o of [PRIOR_WORLD, PRIOR_DISTRICT]) {
        expect(
          readEntity(o).points.map(p => p.date),
          o
        ).toEqual(['2026-06-29', '2026-06-30'])
      }
      const index = EducationRollupIndexSchema.parse(
        readObject(`${PREFIX}index.json`)
      )
      expect(
        index.timelines?.find(t => t.programYear === PRIOR_PY)
      ).toMatchObject({ asOf: '2026-06-30', dates: 2 })
      expect(lines(manifest).join('\n')).toContain(PRIOR_DISTRICT)
    })

    it('leaves the new year points as a run without the close leaves them', () => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
      putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
      expect(runScript().status).toBe(0)
      const without = currentMinusGhost()
      fs.rmSync(root, { recursive: true, force: true })
      fs.mkdirSync(path.join(root, BUCKET), { recursive: true })
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
      putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
      stageClose()
      expect(runScript().status).toBe(0)
      expect(currentMinusGhost()).toEqual(without)
    })

    // #3367 changed this: a same-date close with new totals is read in full,
    // so "not read" now needs the stored close to hold the same totals.
    it('does not read the prior year in full when its stored close has the same totals', () => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
      putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-30', Infinity))
      stageClose()
      expect(runScript().status).toBe(0)
      expect(timelineReads().join('\n')).not.toContain(`/${PRIOR_PY}/*.json`)
    })

    describe('the ghost copy and a same-date re-collection (#3367)', () => {
      /** The new year as an earlier run left it: ghosts from 06-29. */
      const putGhosted = (): void => {
        const prior = joinTimeline(
          filesAt(PRIOR_PY, '2026-06-29')
        ) as EducationTimeline
        putFiles(
          '2026-2027',
          splitTimeline(
            withPrior(
              joinTimeline(
                filesAt('2026-2027', '2026-10-11')
              ) as EducationTimeline,
              ghostFromTimeline(prior)
            )
          )
        )
      }

      it('the new year ghost ends at the refolded close', () => {
        seedAll()
        putGhosted()
        putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
        stageClose()
        const r = runScript()
        expect(r.status, r.stderr).toBe(0)
        for (const o of [WORLD, DISTRICT]) {
          const priorLast = readEntity(
            o.replace('/2026-2027/', `/${PRIOR_PY}/`)
          ).points.at(-1)
          expect(readEntity(o).prior?.points.at(-1), o).toMatchObject({
            at: '2026-06-30',
          })
          expect(priorLast?.date, o).toBe('2026-06-30')
        }
      })

      it('an upload that stops after the prior year leaves a ghost the next run refreshes', () => {
        seedAll()
        putGhosted()
        putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
        stageClose()
        // Run 1: 2025-2026/ goes up, then the 2026-2027/ upload fails.
        const first = runScript({
          SHIM_FAIL_MATCH: `^cp .*${TLP}/2026-2027/$`,
        })
        expect(first.status).not.toBe(0)
        expect(readEntity(PRIOR_WORLD).points.at(-1)?.date).toBe('2026-06-30')
        expect(readEntity(WORLD).prior?.points.at(-1)?.at).toBe('2026-06-29')
        // Run 2: the prior year already matches its rollup.
        const r = runScript()
        expect(r.status, r.stderr).toBe(0)
        for (const o of [WORLD, DISTRICT]) {
          expect(readEntity(o).prior?.points.at(-1), o).toMatchObject({
            at: '2026-06-30',
          })
        }
      })

      it('a re-collected close at the stored asOf with new totals is refolded', () => {
        seedAll()
        putGhosted()
        putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-30'))
        stageClose()
        const r = runScript()
        expect(r.status, r.stderr).toBe(0)
        expect(timelineReads().join('\n')).toContain(`/${PRIOR_PY}/*.json`)
        expect(readEntity(PRIOR_WORLD).points).toEqual(
          filesAt(PRIOR_PY, '2026-06-30', Infinity).get('world.json')?.points
        )
        const ghost = readEntity(WORLD).prior?.points
        expect(ghost?.map(p => p.at)).toEqual(['2026-06-30'])
      })

      it('an unreadable prior-year file is named as blocked, and the next run does not read the prior year in full (#3399)', () => {
        seedAll()
        putGhosted()
        putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
        putJson(PRIOR_DISTRICT, { not: 'a timeline' })
        stageClose()
        const r = runScript()
        expect(r.status, r.stderr).toBe(0)
        expect(r.stderr).toMatch(
          /::error::education timeline 2025-2026: .*district-49\.json.*blocked/
        )
        expect(readObject(PRIOR_DISTRICT)).toEqual({ not: 'a timeline' })
        expect(readEntity(PRIOR_WORLD).points.at(-1)?.date).toBe('2026-06-30')
        for (const o of [WORLD, DISTRICT]) {
          expect(readEntity(o).prior?.points.at(-1)?.at, o).toBe('2026-06-30')
        }
        fs.writeFileSync(shimLog, '')
        const again = runScript()
        expect(again.status, again.stderr).toBe(0)
        expect(timelineReads().join('\n')).not.toContain(`/${PRIOR_PY}/*.json`)
      })

      it('without a region history, a prior-year refold is refused with a ::warning:: and its region files keep the close (#3411)', () => {
        seedAll()
        putGhosted()
        // The prior year at 06-29 and 06-30, both folded with region history.
        const at = (date: string) =>
          [...filesAt(PRIOR_PY, date)].map(([n, f]) => [n, f] as const)
        const close = new Map(at('2026-06-30'))
        const twoDays = new Map(
          at('2026-06-29').map(([n, f]) => {
            const c = close.get(n)
            return [
              n,
              c ? { ...c, points: [...f.points, ...c.points] } : f,
            ] as const
          })
        )
        putFiles(PRIOR_PY, twoDays)
        const regions = [...twoDays.keys()].filter(n => n.startsWith('region-'))
        expect(regions.length).toBeGreaterThan(0)
        stageClose()
        fs.rmSync(
          path.join(root, BUCKET, 'config/district-region-history.json')
        )
        const r = runScript()
        expect(r.status, r.stderr).toBe(0)
        expect(r.stderr).toMatch(
          /::warning::education timeline 2025-2026 not updated: .*region history/
        )
        for (const name of regions) {
          expect(
            readEntity(`${TLP}/${PRIOR_PY}/${name}`).points.map(p => p.date),
            name
          ).toEqual(['2026-06-29', '2026-06-30'])
        }
      })
    })

    // #3387: a same-date refold that drops a district empties its prior-year
    // file. Left in place, the next full read brings the stale point back.
    const removalEnv = () => ({
      GCS_BUCKET: BUCKET,
      RUN_REMOVALS_FILE: path.join(tmp, 'removed.jsonl'),
      GITHUB_RUN_ID: '',
      GITHUB_RUN_ATTEMPT: '',
    })
    /** The prior year's close, plus a file for `id` whose only point is it. */
    const seedDropped = (id: string): string => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
      const prior = filesAt(PRIOR_PY, '2026-06-30')
      putFiles(PRIOR_PY, prior)
      const file = `${TLP}/${PRIOR_PY}/district-${id}.json`
      putJson(file, {
        ...prior.get('district-49.json'),
        entity: { kind: 'district', id },
      })
      stageClose()
      return file
    }

    it('removes a prior-year file the refold empties, from staging (#3387)', () => {
      const gone = seedDropped('99')
      padYear(PRIOR_PY, '2026-06-29')
      const r = runScript(removalEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(timelineObjects()).not.toContain(gone)
      expect(lines(shimLog).filter(l => l.startsWith('storage rm '))).toEqual([
        `storage rm gs://${BUCKET}/${gone}`,
      ])
      expect(readEntity(PRIOR_DISTRICT).points.map(p => p.date)).toEqual([
        '2026-06-30',
      ])
    })

    // Review of #3427: the rankings still name D61; only its reports file
    // is missing at the close. A partial re-collection is not a drop.
    it('keeps the file of a district the rankings still name (#3387)', () => {
      const kept = seedDropped('61')
      padYear(PRIOR_PY, '2026-06-29')
      const r = runScript(removalEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(timelineObjects()).toContain(kept)
      expect(lines(shimLog).filter(l => l.startsWith('storage rm '))).toEqual(
        []
      )
    })

    // Review of #3427: staging gets the ceiling prod has (#3350), and acts
    // as prod does: over it, the removals are held back and the run goes
    // on, so one small year cannot stop the daily data. #3433: as an
    // ::error::, so it is seen. 1 of a handful of files is over 5%.
    it('holds back removals over 5% of a year with an error, and still uploads (#3387, #3433)', () => {
      const gone = seedDropped('99')
      const r = runScript(removalEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(
        /::error::.*held back.*1 of the \d+ timeline files of 2025-2026, more than 5%/
      )
      expect(lines(shimLog).filter(l => l.startsWith('storage rm '))).toEqual(
        []
      )
      expect(rollupObjects()).toContain(`${PREFIX}index.json`)
      expect(timelineObjects()).toContain(gone)
      expect(readEntity(PRIOR_WORLD).points.at(-1)?.date).toBe('2026-06-30')
    })

    // #3433: the hold is decided before the ghosts are, so the new-year
    // file of a held-back district keeps the ghost it copied from it.
    it('a held-back removal keeps its district ghost in the new year (#3433)', () => {
      const gone = seedDropped('99')
      // The new year as an earlier run left it: every file, district 99's
      // too, with the ghost it copied from the prior year before the close.
      const priorFiles = new Map(filesAt(PRIOR_PY, '2026-06-30'))
      priorFiles.set('district-99.json', readEntity(gone))
      const before = joinTimeline(priorFiles) as EducationTimeline
      const now = joinTimeline(
        filesAt('2026-2027', '2026-10-11')
      ) as EducationTimeline
      const d49Points = now.districts['49']
      if (!d49Points) throw new Error('district-49 points')
      const ghosted = splitTimeline(
        withPrior(
          { ...now, districts: { ...now.districts, '99': d49Points } },
          ghostFromTimeline(before)
        )
      )
      putFiles('2026-2027', ghosted)
      const current = `${TLP}/2026-2027/district-99.json`
      const ghost = ghosted.get('district-99.json')?.prior
      expect(ghost).not.toBeNull()
      const r = runScript(removalEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(/held back/)
      expect(timelineObjects()).toContain(gone)
      expect(readEntity(current).prior).toEqual(ghost)
    })

    // #3433: held back in the builder, a removal no longer reaches the
    // shell's #3350 refusal. Without region history, a held one must still
    // stop the run. The current year here has region files and no
    // world.json, so the fold empties its region file.
    it('without a region history, a run that holds back a removal refuses, with nothing uploaded (#3350, #3433)', () => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-12'), [
        'region-01.json',
        'district-49.json',
      ])
      fs.rmSync(path.join(root, BUCKET, 'config/district-region-history.json'))
      const r = runScript(removalEnv())
      expect(r.stderr).toMatch(/held back/)
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(
        /::error::build-education-rollup: no config\/district-region-history\.json/
      )
      expect(rollupObjects()).toEqual([])
      expect(lines(shimLog).filter(l => l.startsWith('storage rm '))).toEqual(
        []
      )
      expect(timelineObjects()).toContain(REGION)
    })

    const stageLate = (): void => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
      putFiles(PRIOR_PY, filesAt(PRIOR_PY, '2026-06-29'))
      stageClose()
    }
    const stub = (name: string, body: string): string => {
      const dir = path.join(tmp, 'stubs')
      fs.mkdirSync(dir, { recursive: true })
      const p = path.join(dir, name)
      writeStubExecutable(p, body, '#!/usr/bin/env bash')
      return p
    }

    it('a full read that lands short of the listing fails closed with nothing uploaded', () => {
      stageLate()
      const before = fs.readFileSync(path.join(root, BUCKET, PRIOR_DISTRICT))
      // A list/copy race: the prefix read in full lands one object short.
      const gcloud = stub(
        'gcloud',
        [
          `"${SHIM}" "$@" || exit $?`,
          'if [ "$1 $2" = "storage cp" ]; then',
          '  case "$3" in',
          `    *"/${TLP}/${PRIOR_PY}/*.json") rm -f "$4/district-49.json" ;;`,
          '  esac',
          'fi',
        ].join('\n')
      )
      const r = runScript({ GCLOUD: gcloud })
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(/::error::.*2025-2026/)
      expect(rollupObjects()).toEqual([])
      expect(timelineUploads()).toEqual([])
      expect(fs.readFileSync(path.join(root, BUCKET, PRIOR_DISTRICT))).toEqual(
        before
      )
    })

    it('a failed full read says ::error:: and uploads nothing (review fix 2)', () => {
      stageLate()
      const r = runScript({
        SHIM_FAIL_MATCH: `^cp .*${PRIOR_PY}/\\*\\.json`,
      })
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(/::error::.*could not read .*2025-2026/)
      expect(rollupObjects()).toEqual([])
      expect(timelineUploads()).toEqual([])
    })

    for (const [why, name] of [
      ['not a program year', 'not-a-year'],
      ['not before the current year', '2027-2028'],
      ['not in the timeline listing', '2024-2025'],
    ] as const) {
      it(`a needs-full name that is ${why} is refused, nothing uploaded`, () => {
        stageLate()
        const tsx = stub(
          'tsx',
          [
            `"${REPO}/node_modules/.bin/tsx" "$@" || exit $?`,
            'if [ "$2" = build ]; then',
            '  out="" prev=""',
            '  for a in "$@"; do [ "$prev" = --out ] && out="$a"; prev="$a"; done',
            `  printf '%s\\n' '${name}' >>"$out/needs-full.txt"`,
            'fi',
          ].join('\n')
        )
        const r = runScript({ TSX: tsx })
        expect(r.status).toBe(1)
        expect(r.stderr).toContain(`::error::build-education-rollup: '${name}'`)
        expect(rollupObjects()).toEqual([])
        expect(timelineUploads()).toEqual([])
      })
    }
  })

  it('a transfer error on another PY world.json fails closed with nothing uploaded (review fix 2)', () => {
    seedAll()
    putFiles('2026-2027', filesAt('2026-2027', '2026-10-11'))
    putFiles('2025-2026', filesAt('2025-2026', '2025-10-11'), ['world.json'])
    const r = runScript({ SHIM_FAIL_MATCH: '^cp .*2025-2026/world\\.json' })
    expect(r.status).toBe(1)
    expect(rollupObjects()).toEqual([])
    expect(timelineUploads()).toEqual([])
  })

  it('a listing error on the timeline prefix fails closed with nothing uploaded', () => {
    seedAll()
    const r = runScript({ SHIM_FAIL_MATCH: '^ls .*education-timeline' })
    expect(r.status).toBe(1)
    expect(rollupObjects()).toEqual([])
    expect(timelineObjects()).toEqual([])
  })

  // #3320: a same-day re-fold that leaves an entity no point must remove its
  // file, or the next run reads the stale point back.
  describe('an entity file the re-fold empties (#3320)', () => {
    const STALE = `${TLP}/2026-2027/district-99.json`
    const removals = () => path.join(tmp, 'removed.jsonl')
    const removeEnv = (extra: Record<string, string> = {}) => ({
      GCS_BUCKET: BUCKET,
      RUN_REMOVALS_FILE: removals(),
      // CI sets them; only the daily-record tests want one.
      GITHUB_RUN_ID: '',
      GITHUB_RUN_ATTEMPT: '',
      ...extra,
    })
    /** Today's files, plus district 99, whose only point is today's. */
    const seedStale = (): void => {
      seedAll()
      const today = filesAt('2026-2027', '2026-10-12')
      putFiles('2026-2027', today)
      padYear('2026-2027', '2026-10-11')
      const d = today.get('district-49.json')
      if (!d) throw new Error('district-49 file')
      putJson(STALE, { ...d, entity: { kind: 'district', id: '99' } })
    }
    const rms = () => lines(shimLog).filter(l => l.startsWith('storage rm '))

    it('removes the emptied file from staging, logged, and a second run does not bring it back', () => {
      seedStale()
      const r = runScript(removeEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(timelineObjects()).not.toContain(STALE)
      expect(rms()).toEqual([`storage rm gs://${BUCKET}/${STALE}`])
      expect(r.stderr).toContain(`gs://${BUCKET}/${STALE}`)
      expect(lines(removals()).map(l => JSON.parse(l).path)).toEqual([STALE])
      // Removed after the index, which stays the last upload.
      const log = lines(shimLog)
      const index = log.findIndex(l =>
        /^storage cp .*index\.json gs:\/\/\S+\/derived\/education-rollup\/$/.test(
          l
        )
      )
      expect(index).toBeGreaterThan(-1)
      expect(log.findIndex(l => l.startsWith('storage rm '))).toBeGreaterThan(
        index
      )

      fs.rmSync(shimLog)
      const again = runScript(removeEnv())
      expect(again.status, again.stderr).toBe(0)
      expect(timelineObjects()).not.toContain(STALE)
      expect(rms()).toEqual([])
      expect(readEntity(DISTRICT).points.map(p => p.date)).toEqual([
        '2026-10-12',
      ])
    })

    // #3431: the 2026-10-12 rankings name D61, but it has no reports file
    // that date. A partial collection is not a drop, so its file stays.
    it('keeps the file of a district the rankings still name but whose reports file is missing (#3431)', () => {
      seedAll()
      const today = filesAt('2026-2027', '2026-10-12')
      putFiles('2026-2027', today)
      padYear('2026-2027', '2026-10-11')
      const kept = `${TLP}/2026-2027/district-61.json`
      putJson(kept, {
        ...today.get('district-49.json'),
        entity: { kind: 'district', id: '61' },
      })
      const r = runScript(removeEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(rms()).toEqual([])
      expect(timelineObjects()).toContain(kept)
    })

    it('on its own runner (daily), adds its removals to the run record the pipeline job published', () => {
      seedStale()
      const RUN = '777'
      const record = `runs/${RUN}/removed-a1.jsonl`
      const earlier = JSON.stringify({
        path: 'snapshots/2026-10-12/district_U.json',
        date: '2026-10-12',
        stage: 'process-dates:daily',
      })
      const dest = path.join(root, BUCKET, record)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, `${earlier}\n`)
      // This runner has no record of its own yet.
      const r = runScript(
        removeEnv({ GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '1' })
      )
      expect(r.status, r.stderr).toBe(0)
      expect(timelineObjects()).not.toContain(STALE)
      const published = fs
        .readFileSync(dest, 'utf-8')
        .split('\n')
        .filter(Boolean)
      expect(published[0]).toBe(earlier)
      expect(published.slice(1).map(l => JSON.parse(l).path)).toEqual([STALE])
    })

    it('with nothing to remove, leaves the run record alone', () => {
      seedAll()
      putFiles('2026-2027', filesAt('2026-2027', '2026-10-12'))
      const r = runScript(
        removeEnv({ GITHUB_RUN_ID: '777', GITHUB_RUN_ATTEMPT: '1' })
      )
      expect(r.status, r.stderr).toBe(0)
      expect(
        lines(shimLog).filter(l => l.includes('runs/777/removed'))
      ).toEqual([])
    })

    it('a run record it cannot read stops the removals, so the record is never overwritten', () => {
      seedStale()
      const r = runScript(
        removeEnv({
          GITHUB_RUN_ID: '777',
          GITHUB_RUN_ATTEMPT: '1',
          SHIM_FAIL_MATCH: '^cp gs://[^ ]+/runs/777/removed-a1\\.jsonl',
        })
      )
      expect(r.status).toBe(1)
      expect(timelineObjects()).toContain(STALE)
      expect(rms()).toEqual([])
      expect(rollupObjects()).toContain(`${PREFIX}index.json`)
    })

    /** The real builder, then `extra` appended to its removal list. */
    const tsxAppending = (extra: string): string => {
      const stub = path.join(tmp, 'tsx-appends')
      const real = path.join(REPO, 'node_modules/.bin/tsx')
      writeStubExecutable(
        stub,
        [
          `"${real}" "$@" || exit $?`,
          'out=""',
          'prev=""',
          'for a in "$@"; do',
          '  [ "${prev}" = --out ] && out="${a}"',
          '  prev="${a}"',
          'done',
          `[ -n "\${out}" ] && printf '%s\\n' '${extra}' >>"\${out}/timeline-removed.txt"`,
          'exit 0',
        ].join('\n'),
        '#!/usr/bin/env bash'
      )
      return stub
    }

    it.each([
      ['world.json of the current PY', '2026-2027/world.json'],
      ['a file of another PY', '2025-2026/district-99.json'],
      ['a prefix', '2026-2027/'],
      ['a glob', '2026-2027/district-*.json'],
    ])('refuses a removal list naming %s, before any upload', (_what, rel) => {
      seedStale()
      const r = runScript(removeEnv({ TSX: tsxAppending(rel) }))
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(/::error::.*refusing to remove/)
      expect(rollupObjects()).toEqual([])
      expect(rms()).toEqual([])
      expect(timelineObjects()).toContain(STALE)
    })

    it('skips a listed-for-removal name the bucket listing does not hold', () => {
      seedStale()
      const r = runScript(
        removeEnv({ TSX: tsxAppending('2026-2027/district-77.json') })
      )
      expect(r.status, r.stderr).toBe(0)
      expect(rms()).toEqual([`storage rm gs://${BUCKET}/${STALE}`])
    })

    it('never removes a file of another program year', () => {
      seedStale()
      const other = `${TLP}/2025-2026/district-99.json`
      putJson(other, {
        ...readEntity(STALE),
        programYear: '2025-2026',
      })
      const r = runScript(removeEnv())
      expect(r.status, r.stderr).toBe(0)
      expect(timelineObjects()).toContain(other)
      expect(rms()).toEqual([`storage rm gs://${BUCKET}/${STALE}`])
    })

    // #3350, COO condition 1: without region history every region file the
    // fold empties looks emptied, so the run refuses instead of warning.
    // Since #3387 the builder refuses that fold itself, so the removal is
    // named by the stub: this pins the script's own backstop.
    it('without a region history, a run that would remove a file refuses, with nothing uploaded (#3350)', () => {
      seedStale()
      fs.rmSync(path.join(root, BUCKET, 'config/district-region-history.json'))
      const r = runScript(
        removeEnv({ TSX: tsxAppending('2026-2027/district-99.json') })
      )
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(
        /::error::build-education-rollup: no config\/district-region-history\.json/
      )
      expect(rollupObjects()).toEqual([])
      expect(rms()).toEqual([])
      expect(timelineObjects()).toContain(STALE)
    })

    it('counts only the files it removed in the summary, not names the listing lacks (#3350)', () => {
      seedStale()
      // The builder counts every name it lists, district-77 included (it is
      // not in the bucket listing, so it is never removed).
      const stub = path.join(tmp, 'tsx-overcounts')
      const real = tsxAppending('2026-2027/district-77.json')
      writeStubExecutable(
        stub,
        [
          'if [ "$2" = build ]; then',
          `  "${real}" "$@" | jq -c '.timelinesRemoved += 1'`,
          '  exit "${PIPESTATUS[0]}"',
          'fi',
          `exec "${real}" "$@"`,
        ].join('\n'),
        '#!/usr/bin/env bash'
      )
      const r = runScript(removeEnv({ TSX: stub }))
      expect(r.status, r.stderr).toBe(0)
      const out = JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '{}')
      expect(out.timelinesRemoved).toBe(1)
      expect(fs.readFileSync(summary, 'utf-8')).toMatch(/1 removed \(#3320\)/)
    })

    // #3350: "Re-run all jobs" runs the pipeline job again, which republishes
    // its own record; one object per attempt keeps attempt 1's lines.
    it('names the run record per attempt, so a re-run never overwrites an earlier attempt (#3350)', () => {
      seedStale()
      const RUN = '777'
      const first = path.join(root, BUCKET, `runs/${RUN}/removed-a1.jsonl`)
      fs.mkdirSync(path.dirname(first), { recursive: true })
      fs.writeFileSync(first, '{"path":"a","date":null,"stage":"x"}\n')
      const r = runScript(
        removeEnv({ GITHUB_RUN_ID: RUN, GITHUB_RUN_ATTEMPT: '2' })
      )
      expect(r.status, r.stderr).toBe(0)
      expect(fs.readFileSync(first, 'utf-8')).toBe(
        '{"path":"a","date":null,"stage":"x"}\n'
      )
      const second = path.join(root, BUCKET, `runs/${RUN}/removed-a2.jsonl`)
      expect(lines(second).map(l => JSON.parse(l).path)).toEqual([STALE])
      expect(
        fs.existsSync(path.join(root, BUCKET, `runs/${RUN}/removed.jsonl`))
      ).toBe(false)
    })

    it('a failed removal fails the run after the uploads, and the record keeps it', () => {
      seedStale()
      const stub = path.join(tmp, 'gcloud-rm-fails')
      writeStubExecutable(
        stub,
        [
          'if [ "$1" = storage ] && [ "$2" = rm ]; then',
          '  echo "ERROR: (gcloud.storage.rm) 503 Service Unavailable" >&2',
          '  exit 1',
          'fi',
          `exec "${SHIM}" "$@"`,
        ].join('\n'),
        '#!/usr/bin/env bash'
      )
      const r = runScript(removeEnv({ GCLOUD: stub }))
      expect(r.status).toBe(1)
      expect(timelineObjects()).toContain(STALE)
      expect(rollupObjects()).toContain(`${PREFIX}index.json`)
      expect(lines(removals()).map(l => JSON.parse(l).path)).toEqual([STALE])
    })
  })
})

// #2102: the ledger history (~1,480 objects, ~180 MB) is the same every
// run, and it was downloaded whole by every daily and every rebuild. The
// workflow now restores it from the Actions cache into EDUCATION_LEDGER_DIR;
// the script treats that directory as a seed only, so the bucket stays the
// source of truth.
describe('build-education-rollup.sh: a seeded ledger (EDUCATION_LEDGER_DIR, #2102)', () => {
  const LEDGER = 'raw-education-ledger/'
  let seed: string
  let dl: string
  beforeEach(() => {
    seed = path.join(tmp, 'seed')
    dl = path.join(tmp, 'downloads.log')
  })
  const ledgerDownloads = () =>
    lines(dl)
      .filter(l => l.startsWith(LEDGER))
      .sort()
  const outputs = () =>
    Object.fromEntries(
      rollupObjects().map(o => [
        o,
        fs.readFileSync(path.join(root, BUCKET, o), 'utf-8'),
      ])
    )
  const seedFile = (rel: string) => path.join(seed, rel)

  it('an empty seed directory downloads the whole ledger, as before', () => {
    seedAll()
    const r = runScript({ EDUCATION_LEDGER_DIR: seed, SHIM_DOWNLOAD_LOG: dl })
    expect(r.status, r.stderr).toBe(0)
    expect(ledgerDownloads()).toEqual([
      `${LEDGER}2003-2004/district_17.json`,
      `${LEDGER}2003-2004/district_85.json`,
      `${LEDGER}2018-2019/district_111.json`,
    ])
  })

  // #2989: these tests need "a seed and a rollup from an earlier run". Each
  // used to spawn the script twice to get there (cold tsx starts plus the
  // build: ~1.5 s a run idle, 5 to 11 s a test under the full scripts
  // project, past the 10 s limit once). One run now makes that state in
  // beforeAll; each test starts from a copy of it and spawns once.
  describe('from a primed seed (#2989)', () => {
    let primed: string
    beforeAll(() => {
      primed = primeRun(seedAll, dir => ({
        EDUCATION_LEDGER_DIR: path.join(dir, 'seed'),
      }))
    })
    afterAll(() => fs.rmSync(primed, { recursive: true, force: true }))
    beforeEach(() => restorePrimed(primed))

    it('starts from the seed and rollup the priming run built, with no script run of its own', () => {
      expect(fs.existsSync(seedFile('2018-2019/district_111.json'))).toBe(true)
      expect(rollupObjects()).toContain(`${PREFIX}2026-2027.json`)
      expect(lines(shimLog)).toEqual([])
    })

    it('a seed that matches the bucket is reused: nothing is downloaded again, same rollup', () => {
      const before = outputs()
      const r = runScript({ EDUCATION_LEDGER_DIR: seed, SHIM_DOWNLOAD_LOG: dl })
      expect(r.status, r.stderr).toBe(0)
      expect(ledgerDownloads()).toEqual([])
      expect(outputs()).toEqual(before)
    })

    it('a seed file that differs from its object is downloaded again', () => {
      const before = outputs()
      fs.writeFileSync(seedFile('2018-2019/district_111.json'), '{}')
      const r = runScript({ EDUCATION_LEDGER_DIR: seed, SHIM_DOWNLOAD_LOG: dl })
      expect(r.status, r.stderr).toBe(0)
      expect(ledgerDownloads()).toEqual([
        `${LEDGER}2018-2019/district_111.json`,
      ])
      expect(outputs()).toEqual(before)
    })

    it('a seed file the bucket does not hold is removed before the build', () => {
      const before = outputs()
      // 85 has no 2018-19 ledger object; a stale seed file must not add it.
      fs.copyFileSync(
        seedFile('2018-2019/district_111.json'),
        seedFile('2018-2019/district_85.json')
      )
      const r = runScript({ EDUCATION_LEDGER_DIR: seed })
      expect(r.status, r.stderr).toBe(0)
      expect(fs.existsSync(seedFile('2018-2019/district_85.json'))).toBe(false)
      expect(outputs()).toEqual(before)
    })

    it('with no ledger in the bucket, a seed is not used', () => {
      fs.rmSync(path.join(root, BUCKET, 'raw-education-ledger'), {
        recursive: true,
      })
      // The priming run's objects stay in derived/; judge this run alone.
      fs.rmSync(path.join(root, BUCKET, PREFIX), { recursive: true })
      const r = runScript({ EDUCATION_LEDGER_DIR: seed })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(/::warning::.*raw-education-ledger/)
      expect(rollupObjects()).not.toContain(`${PREFIX}2003-2004.json`)
    })

    it('a ledger listing error fails closed with nothing uploaded', () => {
      fs.rmSync(path.join(root, BUCKET, PREFIX), { recursive: true })
      const r = runScript({
        EDUCATION_LEDGER_DIR: seed,
        SHIM_FAIL_MATCH: '^ls .*raw-education-ledger',
      })
      expect(r.status).toBe(1)
      expect(rollupObjects()).toEqual([])
    })
  })
})

describe("the build writes staging only; prod is the mirror script's (#1810)", () => {
  it('is not under any promoted prefix', () => {
    expect(PROMOTED_PREFIXES.some(p => PREFIX.startsWith(p))).toBe(false)
  })

  it('the script makes no prod write (the #1755 prod-write guard)', () => {
    const text = fs.readFileSync(SCRIPT, 'utf-8')
    expect(prodWriteReasons(text)).toEqual([])
    expect(text).not.toMatch(/GCS_BUCKET_PRODUCTION|toast-stats-data-ca/)
  })
})

describe('process-dates.sh builds the rollup in every mode (ADR-015 P1)', () => {
  function runProcessDates(mode: string, env: Record<string, string> = {}) {
    return spawnSync('bash', [PROCESS_DATES, BUCKET, mode], {
      cwd: REPO,
      encoding: 'utf-8',
      env: shimEnv({
        COLLECTOR_CLI: path.join(STUBS, 'collector-cli'),
        GUARD_SNAPSHOT_UPLOAD: path.join(STUBS, 'guard-snapshot-upload'),
        RESOLVE_REBUILD_SOURCE: path.join(STUBS, 'resolve-rebuild-source'),
        VALIDATE_SNAPSHOTS: path.join(STUBS, 'validate-snapshots'),
        BUILD_IDENTITY_HISTORY: path.join(STUBS, 'build-identity-history'),
        BUILD_EDUCATION_ROLLUP: path.join(STUBS, 'build-education-rollup'),
        STUB_LOG: stubLog,
        DISTRICTS: '61',
        ...env,
      }),
    })
  }

  for (const mode of ['rebuild', 'rescrape', 'rescrape-historical']) {
    it(`${mode}: invokes it exactly once, with the bucket, after identity`, () => {
      const r = runProcessDates(mode)
      expect(r.status, r.stderr).toBe(0)
      const stubs = lines(stubLog)
      expect(stubs.filter(l => l.startsWith('education-rollup '))).toEqual([
        `education-rollup ${BUCKET}`,
      ])
      expect(stubs.indexOf(`education-rollup ${BUCKET}`)).toBeGreaterThan(
        stubs.indexOf(`identity ${BUCKET}`)
      )
    })
  }

  it('a failed build is reported but does not fail the run or its counts', () => {
    const r = runProcessDates('rebuild', { STUB_EDUCATION_ROLLUP_FAIL: '1' })
    expect(r.status).toBe(0)
    expect(JSON.parse(r.stdout)).toEqual({
      succeeded: 0,
      refused: 0,
      failed: 0,
    })
    expect(r.stderr).toMatch(/::warning::.*education rollup/i)
    expect(fs.readFileSync(summary, 'utf-8')).toMatch(
      /education rollup.*FAILED/i
    )
  })
})

describe('daily builds the rollup with the same script, after the reports land (#2028)', () => {
  // The rollup reads the newest snapshot date that has
  // district_*_reports.json. Those are written by `place-reports`, which
  // waits for the ~22-minute `daily-reports` fetch; the `pipeline` job's
  // upload step finishes long before. Run there, the rollup read the day
  // before's reports (run 38539146918: the rollup read 2026-10-12 at 09:08Z,
  // and the 2026-10-13 reports were placed at 09:22Z). So daily builds it in
  // its own job, ordered after `place-reports`.
  interface JobStep {
    name?: string
    id?: string
    if?: string
    run?: string
    uses?: string
    with?: Record<string, string>
    env?: Record<string, string>
  }
  interface Job {
    needs?: string | string[]
    if?: string
    steps?: JobStep[]
  }
  const wf = parse(
    fs.readFileSync(
      path.join(REPO, '.github/workflows/data-pipeline.yml'),
      'utf-8'
    )
  ) as { jobs: Record<string, Job> }
  const CALL = 'bash scripts/pipeline/build-education-rollup.sh "${GCS_BUCKET}"'
  const MANIFEST = '"gs://${GCS_BUCKET}/runs/${GITHUB_RUN_ID}/written.jsonl"'
  const LOCAL = '"${RUN_MANIFEST_FILE}"'
  const job = wf.jobs['education-rollup']
  const steps = job?.steps ?? []
  const needs = ([] as string[]).concat(job?.needs ?? [])
  const flat = (s: JobStep) => (s.run ?? '').replace(/\\\r?\n\s*/g, ' ')
  const at = (pred: (s: JobStep) => boolean) => steps.findIndex(pred)
  const rollup = at(s => (s.run ?? '').includes(CALL))

  it('the pipeline job no longer builds it before the reports are placed', () => {
    const calls = (wf.jobs.pipeline?.steps ?? []).filter(s =>
      (s.run ?? '').includes('build-education-rollup.sh')
    )
    expect(calls.map(s => s.name)).toEqual([])
  })

  it('its own job runs after place-reports, whatever the reports outcome', () => {
    expect(job, 'no education-rollup job').toBeDefined()
    expect(needs).toEqual(expect.arrayContaining(['pipeline', 'place-reports']))
    // always(): a skipped or failed placement must not skip the rollup; the
    // newest reports already in staging are still a valid input.
    expect(job?.if).toMatch(/always\(\)/)
    expect(job?.if).toContain("needs.pipeline.result == 'success'")
    expect(job?.if).toContain("needs.pipeline.outputs.snapshot_date != ''")
  })

  it('calls the same script non-fatally', () => {
    expect(rollup, 'job does not call the script').toBeGreaterThanOrEqual(0)
    const run = steps[rollup]?.run ?? ''
    expect(run.slice(run.indexOf(CALL))).toMatch(/\|\|\s*echo "::warning::/)
  })

  it('installs deps, builds shared-contracts and pins gcloud 588 first', () => {
    const before = steps.slice(0, Math.max(rollup, 0))
    expect(before.some(s => s.uses?.startsWith('actions/checkout@'))).toBe(true)
    expect(before.some(s => (s.run ?? '').includes('npm ci'))).toBe(true)
    expect(
      before.some(s =>
        (s.run ?? '').includes(
          'npm run build --workspace=@taverns-red/shared-contracts'
        )
      )
    ).toBe(true)
    expect(
      before.find(s =>
        s.uses?.startsWith('google-github-actions/setup-gcloud@')
      )?.with?.version
    ).toBe('588.0.0')
  })

  it('appends to the run manifest the pipeline job published, then republishes it', () => {
    const seed = at(s => flat(s).includes(`${MANIFEST} ${LOCAL}`))
    const publish = at(s => flat(s).includes(`${LOCAL} ${MANIFEST}`))
    expect(seed, 'no manifest seed step').toBeGreaterThanOrEqual(0)
    expect(seed).toBeLessThan(rollup)
    expect(publish).toBeGreaterThan(rollup)
    expect(steps[publish]?.if).toContain('!cancelled()')
  })

  it('fails the job, after the manifest is republished, when a refusal outlasted a run (#3337)', () => {
    const publish = at(s => flat(s).includes(`${LOCAL} ${MANIFEST}`))
    const fail = at(s =>
      (s.if ?? '').includes(
        "steps.education.outputs.refusal_persists == 'true'"
      )
    )
    expect(steps[rollup]?.id).toBe('education')
    expect(fail, 'no step fails the job').toBeGreaterThan(publish)
    expect(steps[fail]?.if).toContain('!cancelled()')
    expect(steps[fail]?.run).toMatch(/::error[^\n]*\n[\s\S]*exit 1/)
  })

  it('passes the retire_education_years input to the build and the rollup content gate, and nowhere else (#3337)', () => {
    const raw = fs.readFileSync(
      path.join(REPO, '.github/workflows/data-pipeline.yml'),
      'utf-8'
    )
    const doc = parse(raw) as {
      on: { workflow_dispatch: { inputs: Record<string, { type?: string }> } }
    }
    expect(doc.on.workflow_dispatch.inputs.retire_education_years?.type).toBe(
      'string'
    )
    const VALUE = '${{ inputs.retire_education_years }}'
    expect(steps[rollup]?.env?.CONTENT_GATE_RETIRE_EDUCATION_YEARS).toBe(VALUE)
    const gate = (wf.jobs['promote-reports']?.steps ?? []).find(
      s => s.id === 'rollupgate'
    )
    expect(gate?.env?.CONTENT_GATE_RETIRE_EDUCATION_YEARS).toBe(VALUE)
    expect(raw.split('inputs.retire_education_years').length - 1).toBe(2)
  })
})

describe('sample output for consumers (#1793, #1807, #1810, #1811)', () => {
  // fixtures/education-rollup-output/ is what this script builds from the
  // recorded inputs: consumers build against it until #1763 promotes the
  // real artifact. Regenerate with UPDATE_EDUCATION_ROLLUP_SAMPLE=1.
  const SAMPLE = path.join(
    REPO,
    'scripts/lib/__tests__/fixtures/education-rollup-output'
  )
  it('the built objects equal the committed sample', () => {
    seedAll()
    expect(runScript().status).toBe(0)
    for (const obj of rollupObjects()) {
      const built = readObject(obj)
      const file = path.join(SAMPLE, path.basename(obj))
      if (process.env['UPDATE_EDUCATION_ROLLUP_SAMPLE'] === '1') {
        fs.mkdirSync(SAMPLE, { recursive: true })
        fs.writeFileSync(file, `${JSON.stringify(built, null, 2)}\n`)
      }
      expect(built, obj).toEqual(JSON.parse(fs.readFileSync(file, 'utf-8')))
    }
    // The timeline sample sits in its own directory: same file names (#2591).
    for (const obj of timelineObjects()) {
      const built = readObject(obj)
      const file = path.join(
        SAMPLE,
        'timeline',
        obj.slice('derived/education-timeline/'.length)
      )
      if (process.env['UPDATE_EDUCATION_ROLLUP_SAMPLE'] === '1') {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, `${JSON.stringify(built, null, 2)}\n`)
      }
      expect(built, obj).toEqual(JSON.parse(fs.readFileSync(file, 'utf-8')))
    }
  })
})

// #2102: every job that builds the rollup restores the ledger seed from the
// Actions cache first. The key fingerprints the ledger listing, so a new
// cache entry is saved only when the ledger changes; the script verifies
// every seeded file either way, so a stale or partial seed costs bytes,
// never correctness.
describe('the ledger seed is restored before every rollup build (#2102)', () => {
  interface Step {
    name?: string
    id?: string
    if?: string
    run?: string
    uses?: string
    with?: Record<string, string>
  }
  const wf = parse(
    fs.readFileSync(
      path.join(REPO, '.github/workflows/data-pipeline.yml'),
      'utf-8'
    )
  ) as {
    env?: Record<string, string>
    jobs: Record<string, { steps?: Step[] }>
  }
  const DIR = '${{ env.EDUCATION_LEDGER_DIR }}'
  const LISTING = '"gs://${RAW_SOURCE_BUCKET}/raw-education-ledger/**"'

  it('the seed directory is one workflow-level path', () => {
    expect(wf.env?.EDUCATION_LEDGER_DIR).toBe('/tmp/education-ledger')
  })

  it('raw sources come from the private raw-source bucket, not staging (#2695)', () => {
    expect(wf.env?.RAW_SOURCE_BUCKET).toBe('toast-stats-raw-private')
  })

  const cases: Array<[string, RegExp]> = [
    ['education-rollup', /scripts\/pipeline\/build-education-rollup\.sh\b/],
    // The runner builds the rollup after its loop in these modes; its daily
    // mode never does (the education-rollup job does, #2028, #1765).
    [
      'pipeline',
      /scripts\/pipeline\/process-dates\.sh "\$\{GCS_BUCKET\}" (rebuild|rescrape|rescrape-historical) /,
    ],
  ]
  for (const [jobName, builder] of cases) {
    const steps = wf.jobs[jobName]?.steps ?? []
    const first = steps.findIndex(s => builder.test(s.run ?? ''))
    const cache = steps.findIndex(s => s.uses?.startsWith('actions/cache@'))
    const key = steps.findIndex(s => (s.run ?? '').includes(LISTING))

    it(`${jobName}: fingerprints the ledger, then restores the seed, before the first build`, () => {
      expect(first, `${jobName} never builds the rollup`).toBeGreaterThan(0)
      expect(key, 'no ledger fingerprint step').toBeGreaterThanOrEqual(0)
      expect(cache, 'no cache step').toBeGreaterThan(key)
      expect(cache).toBeLessThan(first)
    })

    it(`${jobName}: the cache holds the seed directory under the fingerprint key`, () => {
      const c = steps[cache]
      const id = steps[key]?.id
      expect(id).toBeTruthy()
      expect(c?.with?.path).toBe(DIR)
      expect(c?.with?.key).toBe(`\${{ steps.${id}.outputs.key }}`)
      expect(c?.with?.['restore-keys']).toBe('education-ledger-v1-')
      expect(steps[key]?.run).toMatch(/education-ledger-v1-/)
    })

    it(`${jobName}: the seed steps run exactly when the build can`, () => {
      expect(steps[key]?.if).toBe(steps[cache]?.if)
      if (jobName === 'pipeline') {
        for (const mode of ['rebuild', 'rescrape', 'rescrape-historical']) {
          expect(steps[cache]?.if).toContain(
            `steps.mode.outputs.mode == '${mode}'`
          )
        }
      } else {
        expect(steps[cache]?.if).toBeUndefined()
      }
    })
  }
})
