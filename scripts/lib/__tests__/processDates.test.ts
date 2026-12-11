/**
 * scripts/pipeline/process-dates.sh — the per-date loop shared by rebuild,
 * rescrape and rescrape-historical (#1742, plan P3-1).
 *
 * Runs the REAL script against the gcloud shim (a temp directory standing in
 * for the bucket, D10) with stand-ins for collector-cli and the two tsx
 * helpers (fixtures/process-dates/), which reproduce only their documented
 * argv, exit-code and on-disk contracts. Each describe block is one stage of
 * the loop: resolve → fetch raw → prev-year → transform → date remap →
 * closing guard → enrich (persisted FAC) → compute → validate → upload →
 * cleanup → counters. The daily mode (#1765, ADR-015 step 7) has its own
 * blocks at the end: scrape → guard → fetch FAC → persist → merge →
 * compute → validate → upload.
 *
 * The S1-3 contract (#1708) the loop must keep: a failed date is counted and
 * the loop goes on (per-date uploads are intended; the partial-failure gate
 * runs after the store push); a guard exit 3 is REFUSED, not FAILED.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import * as zlib from 'node:zlib'

const REPO = process.cwd()
const SCRIPT = path.join(REPO, 'scripts/pipeline/process-dates.sh')
const SHIM = path.join(
  REPO,
  'scripts/lib/__tests__/fixtures/gcloud-shim/gcloud'
)
const STUBS = path.join(REPO, 'scripts/lib/__tests__/fixtures/process-dates')
const BUCKET = 'test-bucket'
/** Prod, read-only: only the 9c final stamp reads it (#2475). */
const PROD_BUCKET = 'test-prod-bucket'
const CACHE_CONTROL = 'public, max-age=3600, must-revalidate'

let tmp: string
let root: string
let cache: string
let shimLog: string
let stubLog: string
let summary: string
let manifest: string
let removals: string
let uploadLog: string

interface Result {
  status: number | null
  stdout: string
  stderr: string
  counts?: { succeeded: number; refused: number; failed: number }
}

function run(
  mode: string,
  dates: string[],
  env: Record<string, string> = {}
): Result {
  const r = spawnSync('bash', [SCRIPT, BUCKET, mode, ...dates], {
    cwd: REPO,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GCLOUD: SHIM,
      SHIM_ROOT: root,
      RAW_SOURCE_BUCKET: BUCKET,
      SHIM_LOG: shimLog,
      SHIM_DOWNLOAD_DECOMPRESS: '1',
      CACHE_DIR: cache,
      GITHUB_STEP_SUMMARY: summary,
      COLLECTOR_CLI: path.join(STUBS, 'collector-cli'),
      GUARD_SNAPSHOT_UPLOAD: path.join(STUBS, 'guard-snapshot-upload'),
      RESOLVE_REBUILD_SOURCE: path.join(STUBS, 'resolve-rebuild-source'),
      VALIDATE_SNAPSHOTS: path.join(STUBS, 'validate-snapshots'),
      BUILD_IDENTITY_HISTORY: path.join(STUBS, 'build-identity-history'),
      BUILD_REPORTS_ROLLUPS: path.join(STUBS, 'build-reports-rollups'),
      STUB_LOG: stubLog,
      RUN_MANIFEST_FILE: manifest,
      RUN_REMOVALS_FILE: removals,
      SHIM_UPLOAD_LOG: uploadLog,
      GCS_BUCKET_PRODUCTION: PROD_BUCKET,
      // The offsite raw-csv copy (#3478) is off unless a test turns it on.
      OFFSITE_RAW_CSV_BUCKET: '',
      ...env,
    },
  })
  let counts: Result['counts']
  try {
    counts = JSON.parse(r.stdout)
  } catch {
    counts = undefined
  }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, counts }
}

function putObject(
  objectPath: string,
  content: string,
  gzip = false,
  bucket = BUCKET
): void {
  const obj = path.join(root, bucket, objectPath)
  fs.mkdirSync(path.dirname(obj), { recursive: true })
  fs.writeFileSync(obj, gzip ? zlib.gzipSync(content) : content)
  const meta = path.join(root, '.meta', bucket, objectPath)
  fs.mkdirSync(path.dirname(meta), { recursive: true })
  fs.writeFileSync(meta, gzip ? 'content-encoding=gzip\n' : '')
}

function putRaw(date: string): void {
  putObject(`raw-csv/${date}/district-61/club-performance.csv`, 'Club,Goals\n')
}

function objectExists(objectPath: string): boolean {
  return fs.existsSync(path.join(root, BUCKET, objectPath))
}

function objectsUnder(prefix: string, bucket = BUCKET): string[] {
  const dir = path.join(root, bucket, prefix)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort()
}

function readMeta(objectPath: string): string {
  return fs.readFileSync(path.join(root, '.meta', BUCKET, objectPath), 'utf-8')
}

function lines(file: string): string[] {
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean)
    : []
}

function summaryText(): string {
  return fs.existsSync(summary) ? fs.readFileSync(summary, 'utf-8') : ''
}

function localDateDirs(sub: string): string[] {
  const dir = path.join(cache, sub)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n))
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'process-dates-'))
  root = path.join(tmp, 'gcs')
  cache = path.join(tmp, 'cache')
  shimLog = path.join(tmp, 'gcloud.log')
  stubLog = path.join(tmp, 'stubs.log')
  summary = path.join(tmp, 'summary.md')
  manifest = path.join(tmp, 'run', 'written.jsonl')
  removals = path.join(tmp, 'run', 'removed.jsonl')
  uploadLog = path.join(tmp, 'uploads.log')
  fs.mkdirSync(path.join(root, BUCKET), { recursive: true })
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('process-dates.sh: usage', () => {
  it('rejects an unknown mode with exit 2', () => {
    expect(run('bogus', ['2026-09-10']).status).toBe(2)
  })

  it('rejects a malformed date before touching the bucket', () => {
    const r = run('rebuild', ['2026-9-10'])
    expect(r.status).toBe(2)
    expect(lines(shimLog)).toEqual([])
  })

  it('finishes with zero counts when there are no dates', () => {
    const r = run('rebuild', [])
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 0 })
  })
})

describe('process-dates.sh rebuild: a clean date end to end', () => {
  it('publishes the snapshot and its analytics with the CDN headers, gzip', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(objectsUnder('snapshots/2026-09-10')).toEqual([
      'analytics/district_61_analytics.json',
      'district_61.json',
      'metadata.json',
    ])
    for (const obj of [
      'snapshots/2026-09-10/district_61.json',
      'snapshots/2026-09-10/analytics/district_61_analytics.json',
    ]) {
      const meta = readMeta(obj)
      expect(meta).toContain('content-encoding=gzip')
      expect(meta).toContain('content-type=application/json')
      expect(meta).toContain(`cache-control=${CACHE_CONTROL}`)
      const body = zlib.gunzipSync(
        fs.readFileSync(path.join(root, BUCKET, obj))
      )
      expect(() => JSON.parse(body.toString('utf-8'))).not.toThrow()
    }
  })

  it('publishes the per-region club shards under clubs-by-region/, gzip, in the run manifest (#1800)', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'], { STUB_CLUBS_BY_REGION: '1' })
    expect(r.status, r.stderr).toBe(0)
    expect(objectsUnder('snapshots/2026-09-10/clubs-by-region')).toEqual([
      '05.json',
      'world.json',
    ])
    for (const obj of [
      'snapshots/2026-09-10/clubs-by-region/05.json',
      'snapshots/2026-09-10/clubs-by-region/world.json',
    ]) {
      const meta = readMeta(obj)
      expect(meta).toContain('content-encoding=gzip')
      expect(meta).toContain(`cache-control=${CACHE_CONTROL}`)
      const body = zlib.gunzipSync(
        fs.readFileSync(path.join(root, BUCKET, obj))
      )
      expect(() => JSON.parse(body.toString('utf-8'))).not.toThrow()
    }
    const written = lines(manifest).map(l => JSON.parse(l).path as string)
    expect(written).toContain('snapshots/2026-09-10/clubs-by-region/05.json')
    expect(written).toContain('snapshots/2026-09-10/clubs-by-region/world.json')
  })

  it('prints ONLY the counts JSON on stdout; tool output goes to stderr (R4)', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'])
    expect(r.stdout.trim().split('\n')).toHaveLength(1)
    expect(r.counts).toBeDefined()
    expect(r.stderr).toContain('[INFO] transform 2026-09-10')
  })
})

describe('process-dates.sh rebuild: resolve stage (#1608)', () => {
  it('fetches and transforms the resolved closing raw, publishing under the month-end', () => {
    putRaw('2026-07-03')
    const r = run('rebuild', ['2026-06-30'], {
      STUB_RESOLVE: '2026-06-30=2026-07-03',
      STUB_REMAP: '2026-07-03=2026-06-30',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    const stubs = lines(stubLog)
    expect(stubs).toContain(
      'collector-cli transform --date 2026-07-03 --force --verbose'
    )
    expect(stubs.some(l => /transform --date 2026-06-30\b/.test(l))).toBe(false)
    expect(
      lines(shimLog).some(l =>
        l.startsWith(`storage rsync -r gs://${BUCKET}/raw-csv/2026-07-03/`)
      )
    ).toBe(true)
    expect(objectExists('snapshots/2026-06-30/district_61.json')).toBe(true)
  })

  it('fails the date closed when the source cannot be resolved, then goes on', () => {
    putRaw('2026-06-30')
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-06-30', '2026-09-10'], {
      STUB_RESOLVE_FAIL: '^2026-06-30$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(lines(stubLog)).not.toContain(
      'collector-cli transform --date 2026-06-30 --force --verbose'
    )
    expect(objectsUnder('snapshots/2026-06-30')).toEqual([])
    expect(objectExists('snapshots/2026-09-10/district_61.json')).toBe(true)
  })
})

describe('process-dates.sh rebuild: raw fetch stage', () => {
  it('fails the date on a transport error instead of transforming a partial raw', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'], {
      SHIM_FAIL_MATCH: '^rsync .*raw-csv/',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(lines(stubLog).some(l => l.includes(' transform '))).toBe(false)
    expect(objectsUnder('snapshots')).toEqual([])
  })

  it('fails a date that has no raw in the bucket', () => {
    const r = run('rebuild', ['2026-09-10'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
  })
})

describe('process-dates.sh rebuild: previous-year stage (YoY)', () => {
  it('pulls the prior-year district snapshots before the transform', () => {
    putRaw('2026-09-10')
    putObject('snapshots/2025-09-10/district_61.json', '{"d":61}', true)
    putObject('snapshots/2025-09-10/all-districts-rankings.json', '{}', true)
    const r = run('rebuild', ['2026-09-10'])
    expect(r.status, r.stderr).toBe(0)
    const calls = lines(shimLog)
    const prev = calls.findIndex(l =>
      l.startsWith(
        `storage cp gs://${BUCKET}/snapshots/2025-09-10/district_*.json`
      )
    )
    expect(prev, calls.join('\n')).toBeGreaterThanOrEqual(0)
    // Only district files, and plain JSON on disk was what compute read.
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
  })

  it('is best effort: a missing prior year is not a failure', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'])
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
  })
})

describe('process-dates.sh rebuild: transform stage', () => {
  it('counts a failed transform, publishes nothing for it, and goes on', () => {
    putRaw('2026-09-09')
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-09', '2026-09-10'], {
      STUB_TRANSFORM_FAIL: '^2026-09-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots/2026-09-09')).toEqual([])
    expect(lines(stubLog)).not.toContain(
      'collector-cli compute-analytics --date 2026-09-09 --force-analytics --verbose'
    )
  })
})

describe('process-dates.sh rebuild: date remap (#193)', () => {
  it('guards, computes and uploads the date the transform actually wrote', () => {
    putRaw('2026-08-02')
    const r = run('rebuild', ['2026-08-02'], {
      STUB_REMAP: '2026-08-02=2026-07-31',
    })
    expect(r.status, r.stderr).toBe(0)
    const stubs = lines(stubLog)
    expect(stubs).toContain('guard 2026-07-31')
    expect(stubs).toContain(
      'collector-cli compute-analytics --date 2026-07-31 --force-analytics --verbose'
    )
    expect(objectExists('snapshots/2026-07-31/district_61.json')).toBe(true)
    expect(objectsUnder('snapshots/2026-08-02')).toEqual([])
  })
})

describe('process-dates.sh rebuild: closing upload guard (#1621, #1708)', () => {
  it('counts exit 3 as REFUSED, not FAILED, and publishes nothing for the date', () => {
    putRaw('2026-06-30')
    const r = run('rebuild', ['2026-06-30'], {
      STUB_GUARD_REFUSE: '^2026-06-30$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 1, failed: 0 })
    expect(objectsUnder('snapshots')).toEqual([])
    expect(lines(stubLog).some(l => l.includes('compute-analytics'))).toBe(
      false
    )
  })

  it('counts any other guard exit (unreadable GCS) as FAILED', () => {
    putRaw('2026-06-30')
    const r = run('rebuild', ['2026-06-30'], {
      STUB_GUARD_ERROR: '^2026-06-30$',
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots')).toEqual([])
  })

  it('runs the guard after the transform and before compute', () => {
    putRaw('2026-09-10')
    run('rebuild', ['2026-09-10'])
    const stubs = lines(stubLog)
    const transform = stubs.findIndex(l => l.includes(' transform '))
    const guard = stubs.indexOf('guard 2026-09-10')
    const compute = stubs.findIndex(l => l.includes(' compute-analytics '))
    expect(transform).toBeGreaterThanOrEqual(0)
    expect(guard).toBeGreaterThan(transform)
    expect(compute).toBeGreaterThan(guard)
  })
})

describe('process-dates.sh rebuild: compute stage (#1708)', () => {
  it('counts a failed compute but still uploads the date’s snapshots', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'], {
      STUB_COMPUTE_FAIL: '^2026-09-10$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(objectExists('snapshots/2026-09-10/district_61.json')).toBe(true)
  })
})

describe('process-dates.sh rebuild: upload stage', () => {
  it('aborts the loop on a failed snapshot upload (never a silent gap)', () => {
    putRaw('2026-09-09')
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-09', '2026-09-10'], {
      // The upload (a local source to gs://), not the #2237 read of the
      // staged snapshot (gs:// to local), which fails the date instead.
      SHIM_FAIL_MATCH:
        '^cp --content-type.*gs://test-bucket/snapshots/2026-09-09/',
    })
    expect(r.status).not.toBe(0)
    expect(lines(stubLog)).not.toContain(
      'collector-cli transform --date 2026-09-10 --force --verbose'
    )
  })
})

describe('process-dates.sh rebuild: cleanup stage (#295)', () => {
  it('leaves no date directories behind and keeps the stores', () => {
    putRaw('2026-09-09')
    putRaw('2026-09-10')
    putObject('snapshots/2025-09-10/district_61.json', '{"d":61}', true)
    fs.mkdirSync(path.join(cache, 'time-series/2026-2027'), { recursive: true })
    fs.writeFileSync(
      path.join(cache, 'time-series/2026-2027/district_61.json'),
      '{}'
    )
    const r = run('rebuild', ['2026-09-09', '2026-09-10'], {
      STUB_TRANSFORM_FAIL: '^2026-09-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(localDateDirs('snapshots')).toEqual([])
    expect(localDateDirs('raw-csv')).toEqual([])
    expect(
      fs.existsSync(path.join(cache, 'time-series/2026-2027/district_61.json'))
    ).toBe(true)
  })
})

describe('process-dates.sh: counters in the step summary (#1708)', () => {
  it('writes the date counts and the summed store counters', () => {
    putRaw('2026-09-09')
    putRaw('2026-09-10')
    putRaw('2026-06-30')
    const r = run('rebuild', ['2026-06-30', '2026-09-09', '2026-09-10'], {
      STUB_GUARD_REFUSE: '^2026-06-30$',
      STUB_COMPUTE_FAIL: '^2026-09-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 2, refused: 1, failed: 1 })
    const md = summaryText()
    expect(md).toContain('- **Dates to process**: 3')
    expect(md).toContain('- **Dates succeeded**: 2')
    expect(md).toContain('- **Refused by the upload guard**: 1')
    expect(md).toContain('- **Dates failed**: 1')
    // Both computes printed counters, the failed one included.
    expect(md).toContain('- **Time-series points**: 2 written, 0 failed')
    expect(md).toContain('- **Club-trends stores**: 4 written, 0 failed')
  })
})

describe('process-dates.sh: run manifest (#1762, ADR-015 P5)', () => {
  interface Entry {
    path: string
    sha256: string
    date: string | null
    stage: string
  }
  const entries = (): Entry[] =>
    lines(manifest).map(l => JSON.parse(l) as Entry)
  // What the shim really wrote vs what the manifest says was written.
  const uploaded = () =>
    lines(uploadLog)
      .map(l => l.replaceAll('\t', ' '))
      .sort()
  const recorded = () =>
    entries()
      .map(e => `${e.path} ${e.sha256}`)
      .sort()

  it('rebuild: every object the shim wrote is in the manifest with its sha256, and nothing else', () => {
    putRaw('2026-08-02')
    putRaw('2026-09-09')
    putRaw('2026-06-30')
    const r = run(
      'rebuild',
      ['2026-06-30', '2026-08-02', '2026-09-09', '2026-09-10'],
      {
        STUB_REMAP: '2026-08-02=2026-07-31',
        STUB_GUARD_REFUSE: '^2026-06-30$',
        STUB_COMPUTE_FAIL: '^2026-09-09$',
      }
    )
    expect(r.status, r.stderr).toBe(0)
    expect(uploaded().length).toBeGreaterThan(0)
    expect(recorded()).toEqual(uploaded())
    // Dated by the object's own (post-remap) date; refused/failed dates
    // wrote nothing, so they are not in it.
    expect([...new Set(entries().map(e => e.date))].sort()).toEqual([
      '2026-07-31',
      '2026-09-09',
    ])
    expect(new Set(entries().map(e => e.stage))).toEqual(
      new Set(['process-dates:rebuild'])
    )
  })

  // #2566: a rebuild of a date staging already holds, byte for byte, sends
  // nothing (class-A writes), yet the manifest lists every object, so the
  // gates and the scoped promotion see the date exactly as before.
  it('rebuild twice: the second run uploads no snapshot object, and the manifest still lists them all', () => {
    putRaw('2026-09-10')
    const env = { SHIM_GENERATIONS: '1' }
    expect(run('rebuild', ['2026-09-10'], env).status).toBe(0)
    const first = recorded()
    const firstPaths = entries()
      .map(e => e.path)
      .sort()
    expect(first.length).toBeGreaterThan(0)
    fs.rmSync(uploadLog, { force: true })
    fs.rmSync(manifest, { force: true })
    const r = run('rebuild', ['2026-09-10'], env)
    expect(r.status, r.stderr).toBe(0)
    expect(uploaded().filter(l => l.startsWith('snapshots/'))).toEqual([])
    expect(
      entries()
        .map(e => e.path)
        .sort()
    ).toEqual(firstPaths)
    expect(recorded()).toEqual(first)
  })

  it('rescrape: the re-collected raw and the re-derived snapshots are recorded; hydrated files left unchanged are not', () => {
    const DATE = '2026-10-10'
    putObject(`raw-csv/${DATE}/all-districts.csv`, 'REGION,DISTRICT\n')
    for (const id of ['61', '62']) {
      putObject(
        `snapshots/${DATE}/district_${id}.json`,
        `{"districtId":"${id}"}`,
        true
      )
    }
    const r = run('rescrape', [DATE], { DISTRICTS: '61' })
    expect(r.status, r.stderr).toBe(0)
    expect(uploaded().length).toBeGreaterThan(0)
    expect(recorded()).toEqual(uploaded())
    const paths = entries().map(e => e.path)
    expect(paths).not.toContain(`snapshots/${DATE}/district_62.json`)
    expect(paths.some(p => p.startsWith(`raw-csv/${DATE}/`))).toBe(true)
  })

  it('rescrape-historical: the snapshots it publishes are recorded (its raw goes up in a later step)', () => {
    putLocalRaw('2024-07-03')
    const r = run('rescrape-historical', ['2024-07-03'], {
      STUB_REMAP: '2024-07-03=2024-06-30',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(uploaded().length).toBeGreaterThan(0)
    expect(recorded()).toEqual(uploaded())
  })
})

describe('process-dates.sh rescrape: scrape + transform stage', () => {
  const env = { DISTRICTS: '61,62' }

  it('requires DISTRICTS (usage, exit 2)', () => {
    expect(run('rescrape', ['2026-09-10']).status).toBe(2)
  })

  it('scrapes the date with the district list and publishes it with its raw', () => {
    const r = run('rescrape', ['2026-09-10'], env)
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(lines(stubLog)).toContain(
      'collector-cli scrape --date 2026-09-10 --transform --force --verbose --districts 61,62'
    )
    expect(objectExists('snapshots/2026-09-10/district_61.json')).toBe(true)
    expect(objectsUnder('raw-csv/2026-09-10')).toEqual([
      'district-61/club-performance.csv',
    ])
    // The raw goes up after the snapshot, never before it.
    const calls = lines(shimLog)
    // Uploads only: the hydration download (#1756) reads raw-csv first.
    const snap = calls.findIndex(l =>
      l.endsWith(`gs://${BUCKET}/snapshots/2026-09-10/`)
    )
    const raw = calls.findIndex(l =>
      l.endsWith(`gs://${BUCKET}/raw-csv/2026-09-10/`)
    )
    expect(snap).toBeGreaterThanOrEqual(0)
    expect(raw).toBeGreaterThan(snap)
  })

  it('counts a failed scrape, drops what it left, uploads nothing, and goes on (#1669)', () => {
    const r = run('rescrape', ['2026-09-09', '2026-09-10'], {
      ...env,
      STUB_SCRAPE_FAIL: '^2026-09-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots/2026-09-09')).toEqual([])
    expect(objectsUnder('raw-csv/2026-09-09')).toEqual([])
    expect(localDateDirs('snapshots')).toEqual([])
    expect(localDateDirs('raw-csv')).toEqual([])
  })

  it('publishes a remapped scrape under the date it wrote', () => {
    const r = run('rescrape', ['2026-07-02'], {
      ...env,
      STUB_REMAP: '2026-07-02=2026-06-30',
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(objectExists('snapshots/2026-06-30/district_61.json')).toBe(true)
    expect(objectsUnder('raw-csv/2026-07-02')).toHaveLength(1)
  })
})

describe('process-dates.sh rescrape: DISTRICTS=discover reads each date’s own set (#1766, D-7)', () => {
  // The step used to discover once, from the first date, and pass that list
  // to every date. With `discover` each scrape takes its district set from
  // the districtsummary it resolved for that date (#1669 as-of), so two dates
  // across a consolidation each scrape their own set.
  it('scrapes every date with --discover-districts and no shared list', () => {
    const r = run('rescrape', ['2026-06-30', '2026-07-31'], {
      DISTRICTS: 'discover',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 2, refused: 0, failed: 0 })
    const scrapes = lines(stubLog).filter(l =>
      l.startsWith('collector-cli scrape ')
    )
    expect(scrapes).toEqual([
      'collector-cli scrape --date 2026-06-30 --transform --force --verbose --discover-districts',
      'collector-cli scrape --date 2026-07-31 --transform --force --verbose --discover-districts',
    ])
  })

  it('still rejects an empty DISTRICTS: discovery is asked for, never implied (R17)', () => {
    expect(run('rescrape', ['2026-09-10'], { DISTRICTS: '' }).status).toBe(2)
  })
})

describe('process-dates.sh: prior-year snapshot for YoY in every mode (#1769, D-8)', () => {
  // compute-analytics reads snapshots/<year - 1 of the date it computes>/
  // for YoY (findPreviousProgramYearDate). The runner used to pull it in
  // rebuild and rescrape-historical only, so a rescraped month-end was
  // computed from a single snapshot: different YoY from a rebuild of the
  // same date (I-1).
  let diskLog: string

  beforeEach(() => {
    diskLog = path.join(tmp, 'disk.log')
  })

  function seenByCompute(): string[] {
    return lines(diskLog)
      .filter(l => l.startsWith('compute-analytics: '))
      .map(l => l.slice('compute-analytics: '.length))
  }

  it('rescrape: a month-end pulls its prior-year month-end before compute', () => {
    putObject('snapshots/2025-09-30/district_61.json', '{"d":61}', true)
    const r = run('rescrape', ['2026-09-30'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(seenByCompute()).toContain('snapshots/2025-09-30/district_61.json')
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('rescrape and rebuild of the same date give compute the same prior year (I-1)', () => {
    putObject('snapshots/2025-09-30/district_61.json', '{"d":61}', true)
    putRaw('2026-09-30')
    run('rebuild', ['2026-09-30'], { STUB_DISK_LOG: diskLog })
    const rebuilt = seenByCompute().filter(f => f.startsWith('snapshots/2025'))
    fs.rmSync(diskLog, { force: true })
    run('rescrape', ['2026-09-30'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    const rescraped = seenByCompute().filter(f =>
      f.startsWith('snapshots/2025')
    )
    expect(rebuilt).toEqual(['snapshots/2025-09-30/district_61.json'])
    expect(rescraped).toEqual(rebuilt)
  })

  it('keys the prior year on the date the transform wrote, not the one asked for', () => {
    // A close collected 2026-07-02 lands on 2026-06-30 (#193); compute
    // reads 2025-06-30, so that is the one to pull.
    putObject('snapshots/2025-06-30/district_61.json', '{"d":61}', true)
    const r = run('rescrape', ['2026-07-02'], {
      DISTRICTS: '61',
      STUB_REMAP: '2026-07-02=2026-06-30',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(seenByCompute()).toContain('snapshots/2025-06-30/district_61.json')
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('a date with no prior-year snapshot still publishes and is counted in the summary', () => {
    putObject('snapshots/2025-09-30/district_61.json', '{"d":61}', true)
    const r = run('rescrape', ['2026-08-31', '2026-09-30'], {
      DISTRICTS: '61',
    })
    expect(r.counts).toEqual({ succeeded: 2, refused: 0, failed: 0 })
    const md = summaryText()
    expect(md).toContain('- **Dates with a prior-year snapshot (YoY)**: 1')
    expect(md).toContain('- **Dates without one (no YoY)**: 1')
  })
})

describe('process-dates.sh: the previous program year’s June 30 suspended list (#3007)', () => {
  // compute-analytics reads snapshots/<PY start>-06-30/suspended-clubs.json
  // for reinstatable-clubs.json: a club suspended on Mar 31 drops off the
  // date's own list on Jul 1 but stays suspended until Oct 1. The program
  // year is the snapshot's logical date's (CLAUDE.md tripwire, #1284).
  let diskLog: string

  beforeEach(() => {
    diskLog = path.join(tmp, 'disk.log')
  })

  function seenByCompute(): string[] {
    return lines(diskLog)
      .filter(l => l.startsWith('compute-analytics: '))
      .map(l => l.slice('compute-analytics: '.length))
  }

  it('pulls only that one file before compute, and removes it afterwards', () => {
    putObject('snapshots/2026-06-30/suspended-clubs.json', '{"s":1}', true)
    putObject('snapshots/2026-06-30/district_61.json', '{"d":61}', true)
    const r = run('rescrape', ['2026-08-31'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    const seen = seenByCompute().filter(f => f.startsWith('snapshots/2026-06'))
    expect(seen).toEqual(['snapshots/2026-06-30/suspended-clubs.json'])
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('keys the program year on the date the transform wrote', () => {
    // A close collected 2026-07-02 lands on 2026-06-30, in 2025-2026: the
    // previous year's list is 2025-06-30, which is also its YoY date.
    putObject('snapshots/2025-06-30/suspended-clubs.json', '{"s":1}', true)
    putObject('snapshots/2025-06-30/district_61.json', '{"d":61}', true)
    putObject('snapshots/2026-06-30/suspended-clubs.json', '{"s":2}', true)
    const r = run('rescrape', ['2026-07-02'], {
      DISTRICTS: '61',
      STUB_REMAP: '2026-07-02=2026-06-30',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(seenByCompute()).toEqual(
      expect.arrayContaining([
        'snapshots/2025-06-30/suspended-clubs.json',
        'snapshots/2025-06-30/district_61.json',
      ])
    )
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('is best effort: no list in the bucket still publishes the date', () => {
    const r = run('rescrape', ['2026-08-31'], { DISTRICTS: '61' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stdout + r.stderr).toMatch(
      /No snapshots\/2026-06-30\/suspended-clubs\.json/
    )
    expect(summaryText()).toContain(
      '- **Earlier suspended lists and June 30 rankings that failed to download (#3007, #3134)**: 0'
    )
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('also pulls the two program years before that, and removes them afterwards (#3064 review F2)', () => {
    // A Mar 31 suspension closes on Oct 1 and stays inside the four-period
    // window for two more years; from Jul 1 of the second year its suspend
    // date is only in the June 30 list three program years back.
    putObject('snapshots/2026-06-30/suspended-clubs.json', '{"s":3}', true)
    putObject('snapshots/2025-06-30/suspended-clubs.json', '{"s":2}', true)
    putObject('snapshots/2024-06-30/suspended-clubs.json', '{"s":1}', true)
    const r = run('rescrape', ['2026-08-31'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(seenByCompute()).toEqual(
      expect.arrayContaining([
        'snapshots/2026-06-30/suspended-clubs.json',
        'snapshots/2025-06-30/suspended-clubs.json',
        'snapshots/2024-06-30/suspended-clubs.json',
      ])
    )
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('also pulls the June 30 rankings of those three program years, and removes them afterwards (#3134)', () => {
    // Their district sets date a retired district that left no closure or
    // suspended-list row in its final program year.
    putObject('snapshots/2026-06-30/all-districts-rankings.json', '{}', true)
    putObject('snapshots/2025-06-30/all-districts-rankings.json', '{}', true)
    putObject('snapshots/2024-06-30/all-districts-rankings.json', '{}', true)
    const r = run('rescrape', ['2026-08-31'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(seenByCompute()).toEqual(
      expect.arrayContaining([
        'snapshots/2026-06-30/all-districts-rankings.json',
        'snapshots/2025-06-30/all-districts-rankings.json',
        'snapshots/2024-06-30/all-districts-rankings.json',
      ])
    )
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('a June 30 rankings download error is a warning, counted in the summary (#3134)', () => {
    putObject('snapshots/2026-06-30/all-districts-rankings.json', '{}', true)
    const r = run('rescrape', ['2026-08-31'], {
      DISTRICTS: '61',
      SHIM_FAIL_MATCH:
        '^cp gs://test-bucket/snapshots/2026-06-30/all-districts-rankings',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stdout + r.stderr).toMatch(
      /::warning::Could not download snapshots\/2026-06-30\/all-districts-rankings\.json/
    )
    expect(summaryText()).toMatch(/failed to download \(#3007[^)]*\)\*\*: 1$/m)
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('also pulls the March 31 lists of the date’s program year and the one before (#3103)', () => {
    // A Sept 30 suspension closes in April, so only a March 31 list still has
    // its TI date; it stays eligible for five renewal periods.
    putObject('snapshots/2026-03-31/suspended-clubs.json', '{"m":2}', true)
    putObject('snapshots/2025-03-31/suspended-clubs.json', '{"m":1}', true)
    putObject('snapshots/2027-03-31/suspended-clubs.json', '{"m":3}', true)
    const r = run('rescrape', ['2026-11-19'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.status, r.stderr).toBe(0)
    const seen = seenByCompute()
    expect(seen).toEqual(
      expect.arrayContaining([
        'snapshots/2026-03-31/suspended-clubs.json',
        'snapshots/2025-03-31/suspended-clubs.json',
      ])
    )
    // Dated after the snapshot: a rebuild must not read the future.
    expect(seen).not.toContain('snapshots/2027-03-31/suspended-clubs.json')
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('from April the current year’s March 31 list is pulled too (#3103)', () => {
    putObject('snapshots/2027-03-31/suspended-clubs.json', '{"m":3}', true)
    const r = run('rescrape', ['2027-05-10'], {
      DISTRICTS: '61',
      STUB_DISK_LOG: diskLog,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(seenByCompute()).toContain(
      'snapshots/2027-03-31/suspended-clubs.json'
    )
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('a download error is not "missing": it is logged and counted in the summary (#3064 review N1)', () => {
    putObject('snapshots/2026-06-30/suspended-clubs.json', '{"s":1}', true)
    const r = run('rescrape', ['2026-08-31'], {
      DISTRICTS: '61',
      SHIM_FAIL_MATCH: '^cp gs://test-bucket/snapshots/2026-06-30/suspended',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(/HTTPError 503/)
    expect(r.stdout + r.stderr).toMatch(
      /::warning::Could not download snapshots\/2026-06-30\/suspended-clubs\.json/
    )
    expect(summaryText()).toContain(
      '- **Earlier suspended lists and June 30 rankings that failed to download (#3007, #3134)**: 1'
    )
    expect(localDateDirs('snapshots')).toEqual([])
  })
})

describe('process-dates.sh rescrape: guard, compute and upload', () => {
  const env = { DISTRICTS: '61' }

  it('counts guard exit 3 as REFUSED and uploads neither snapshot nor raw', () => {
    const r = run('rescrape', ['2026-06-30'], {
      ...env,
      STUB_GUARD_REFUSE: '^2026-06-30$',
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 1, failed: 0 })
    expect(objectsUnder('snapshots')).toEqual([])
    expect(objectsUnder('raw-csv')).toEqual([])
    expect(localDateDirs('raw-csv')).toEqual([])
  })

  it('counts any other guard exit as FAILED', () => {
    const r = run('rescrape', ['2026-06-30'], {
      ...env,
      STUB_GUARD_ERROR: '^2026-06-30$',
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
  })

  it('still uploads snapshot and raw on a failed compute, counting it failed', () => {
    const r = run('rescrape', ['2026-09-10'], {
      ...env,
      STUB_COMPUTE_FAIL: '^2026-09-10$',
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(objectExists('snapshots/2026-09-10/district_61.json')).toBe(true)
    expect(objectsUnder('raw-csv/2026-09-10')).toHaveLength(1)
  })

  it('aborts on a failed raw upload (rescrape)', () => {
    const r = run('rescrape', ['2026-09-10'], {
      ...env,
      SHIM_FAIL_MATCH: '^rsync .*gs://test-bucket/raw-csv/',
    })
    expect(r.status).not.toBe(0)
  })
})

describe('process-dates.sh rescrape: hydrate the date from staging (#1756)', () => {
  // A `districts=` subset re-derives its own districts, but the date-level
  // artifacts (rankings, manifest, metadata, awards, global totals, club
  // race, raw metadata) describe every district of the date. The runner
  // pulls the date's other districts from staging first, so the CLI computes
  // them from a complete set; the CLI refuses them when it still cannot.
  const DATE = '2026-10-10'
  const env = { DISTRICTS: '61' }
  let diskLog: string

  beforeEach(() => {
    diskLog = path.join(tmp, 'disk.log')
  })

  function stageDate(date: string): void {
    putObject(`raw-csv/${date}/all-districts.csv`, 'REGION,DISTRICT\n')
    putObject(`raw-csv/${date}/metadata.json`, '{"date":"x"}')
    for (const id of ['61', '62', '63']) {
      putObject(
        `raw-csv/${date}/district-${id}/club-performance.csv`,
        'Club,Goals\n'
      )
      putObject(
        `snapshots/${date}/district_${id}.json`,
        `{"districtId":"${id}"}`,
        true
      )
    }
    putObject(`snapshots/${date}/all-districts-rankings.json`, '{}', true)
    putObject(
      `snapshots/${date}/analytics/district_62_analytics.json`,
      '{"districtId":"62"}',
      true
    )
  }

  function seenBy(command: string): string[] {
    return lines(diskLog)
      .filter(l => l.startsWith(`${command}: `))
      .map(l => l.slice(command.length + 2))
  }

  it("pulls the other districts' raw, snapshots and analytics before the scrape", () => {
    stageDate(DATE)
    const r = run('rescrape', [DATE], { ...env, STUB_DISK_LOG: diskLog })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })

    const atScrape = seenBy('scrape')
    for (const file of [
      `raw-csv/${DATE}/district-62/club-performance.csv`,
      `raw-csv/${DATE}/district-63/club-performance.csv`,
      `snapshots/${DATE}/district_62.json`,
      `snapshots/${DATE}/district_63.json`,
      `snapshots/${DATE}/analytics/district_62_analytics.json`,
    ]) {
      expect(atScrape, file).toContain(file)
    }
    // ...and they are still there when compute rolls the date up.
    expect(seenBy('compute-analytics')).toContain(
      `snapshots/${DATE}/district_63.json`
    )
  })

  it('hydrates plain JSON under gcloud 588 (rsync inflates the -Z objects)', () => {
    stageDate(DATE)
    const copy = path.join(tmp, 'hydrated.json')
    run('rescrape', [DATE], {
      ...env,
      STUB_COPY_ON_COMPUTE: `snapshots/${DATE}/district_62.json=${copy}`,
    })
    expect(JSON.parse(fs.readFileSync(copy, 'utf-8'))).toEqual({
      districtId: '62',
    })
  })

  it("never rewrites the other districts' staged objects (I-2)", () => {
    stageDate(DATE)
    const staged = path.join(root, BUCKET, `snapshots/${DATE}/district_62.json`)
    const before = fs.readFileSync(staged)
    run('rescrape', [DATE], env)
    const uploads = lines(shimLog)
      .filter(l => l.startsWith('storage cp') && l.includes(`/${DATE}/`))
      .join('\n')
    expect(uploads).toContain('district_61.json')
    expect(uploads).not.toContain('district_62.json')
    expect(uploads).not.toContain('district_62_analytics.json')
    expect(fs.readFileSync(staged)).toEqual(before)
  })

  it('re-uploads a hydrated club shard only when compute changed it (#1800)', () => {
    stageDate(DATE)
    putObject(
      `snapshots/${DATE}/clubs-by-region/05.json`,
      `{"date":"${DATE}"}\n`,
      true
    )
    putObject(
      `snapshots/${DATE}/clubs-by-region/world.json`,
      '{"stale":true}\n',
      true
    )
    run('rescrape', [DATE], { ...env, STUB_CLUBS_BY_REGION: '1' })
    const uploads = lines(shimLog)
      .filter(l => l.startsWith('storage cp') && l.includes(`/${DATE}/`))
      .join('\n')
    expect(uploads).toContain('clubs-by-region/world.json')
    expect(uploads).not.toContain('clubs-by-region/05.json')
  })

  it('still runs a date staging has never seen: the CLI refuses what it cannot cover', () => {
    const r = run('rescrape', [DATE], env)
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toContain('Could not hydrate')
    expect(objectExists(`snapshots/${DATE}/district_61.json`)).toBe(true)
  })

  it('leaves no hydrated directory behind, even when the scrape remaps the date', () => {
    stageDate('2026-07-02')
    const r = run('rescrape', ['2026-07-02'], {
      ...env,
      STUB_REMAP: '2026-07-02=2026-06-30',
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(objectExists('snapshots/2026-06-30/district_61.json')).toBe(true)
    expect(localDateDirs('snapshots')).toEqual([])
    expect(localDateDirs('raw-csv')).toEqual([])
  })

  it('leaves no hydrated directory behind when the scrape fails', () => {
    stageDate(DATE)
    const r = run('rescrape', [DATE], {
      ...env,
      STUB_SCRAPE_FAIL: `^${DATE}$`,
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(localDateDirs('snapshots')).toEqual([])
    expect(localDateDirs('raw-csv')).toEqual([])
  })

  it('does not hydrate in rebuild: it pulls the whole raw and transforms it all', () => {
    putRaw('2026-09-10')
    run('rebuild', ['2026-09-10'])
    expect(
      lines(shimLog).some(l =>
        l.startsWith(`storage rsync -r gs://${BUCKET}/snapshots/`)
      )
    ).toBe(false)
  })
})

/** rescrape-historical: the raw was downloaded locally by the step before. */
function putLocalRaw(date: string): void {
  const dir = path.join(cache, 'raw-csv', date, 'district-61')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'club-performance.csv'), 'Club,Goals\n')
}

describe('process-dates.sh rescrape-historical: local raw → transform', () => {
  it('transforms the local raw without fetching it, and publishes the snapshot', () => {
    putLocalRaw('2024-07-03')
    const r = run('rescrape-historical', ['2024-07-03'], {
      STUB_REMAP: '2024-07-03=2024-06-30',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(lines(stubLog)).toContain(
      'collector-cli transform --date 2024-07-03 --force --verbose'
    )
    expect(lines(stubLog).some(l => l.startsWith('resolve '))).toBe(false)
    expect(lines(shimLog).some(l => l.includes('raw-csv'))).toBe(false)
    expect(objectExists('snapshots/2024-06-30/district_61.json')).toBe(true)
  })

  it('keeps the local raw for the step that uploads it, and no snapshot dirs', () => {
    putLocalRaw('2024-07-03')
    putLocalRaw('2024-08-02')
    const r = run('rescrape-historical', ['2024-07-03', '2024-08-02'], {
      STUB_TRANSFORM_FAIL: '^2024-08-02$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(localDateDirs('raw-csv').sort()).toEqual([
      '2024-07-03',
      '2024-08-02',
    ])
    expect(localDateDirs('snapshots')).toEqual([])
  })

  it('pulls the prior-year district snapshots for YoY', () => {
    putLocalRaw('2024-07-03')
    putObject('snapshots/2023-07-03/district_61.json', '{"d":61}', true)
    run('rescrape-historical', ['2024-07-03'])
    expect(
      lines(shimLog).some(l =>
        l.startsWith(
          `storage cp gs://${BUCKET}/snapshots/2023-07-03/district_*.json`
        )
      )
    ).toBe(true)
  })

  it('counts a failed transform and goes on', () => {
    putLocalRaw('2024-07-03')
    putLocalRaw('2024-08-02')
    const r = run('rescrape-historical', ['2024-07-03', '2024-08-02'], {
      STUB_TRANSFORM_FAIL: '^2024-07-03$',
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
  })
})

describe('process-dates.sh rescrape-historical: closing guard (#1621, #1708)', () => {
  it('counts exit 3 as REFUSED and publishes nothing for the date', () => {
    putLocalRaw('2024-06-30')
    const r = run('rescrape-historical', ['2024-06-30'], {
      STUB_GUARD_REFUSE: '^2024-06-30$',
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 1, failed: 0 })
    expect(objectsUnder('snapshots')).toEqual([])
  })

  it('counts an unreadable GCS (exit 1) as FAILED, as the other modes do', () => {
    // The inline loop counted every non-zero guard exit as refused, so an
    // unreadable bucket let the run promote; it now fails the gate (#1742).
    putLocalRaw('2024-06-30')
    const r = run('rescrape-historical', ['2024-06-30'], {
      STUB_GUARD_ERROR: '^2024-06-30$',
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
  })
})

/**
 * The persisted Find-A-Club fetch (ADR-015 P2, #1758). The fixture is a real
 * `fetch-find-a-club --districts 61` output (2026-10-11), trimmed to two
 * clubs: the runner and the stub only rely on its file name and its
 * top-level `Clubs` array.
 */
const FAC_FIXTURE = fs.readFileSync(
  path.join(STUBS, 'raw-fac/district_61.json'),
  'utf-8'
)

function putRawFac(date: string): void {
  putObject(`raw-fac/${date}/district_61.json`, FAC_FIXTURE)
}

function uploadedSnapshot(date: string): Record<string, unknown> {
  const obj = path.join(root, BUCKET, `snapshots/${date}/district_61.json`)
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(obj)).toString('utf-8'))
}

describe('process-dates.sh: enrich stage, persisted FAC (#1758, D-1)', () => {
  it('the fixture is the recorded fetch-find-a-club shape', () => {
    const fac = JSON.parse(FAC_FIXTURE) as Record<string, unknown>
    expect(fac.district).toBe('61')
    expect(Array.isArray(fac.Clubs)).toBe(true)
    expect(Object.keys((fac.Clubs as object[])[0]!)).toEqual(
      expect.arrayContaining(['Address', 'Identification', 'MeetingDay'])
    )
  })

  it('merges raw-fac/<date>/ after the guard and before compute', () => {
    putRaw('2026-09-10')
    putRawFac('2026-09-10')
    const r = run('rebuild', ['2026-09-10'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    const stubs = lines(stubLog)
    const guard = stubs.indexOf('guard 2026-09-10')
    const merge = stubs.findIndex(l =>
      /^collector-cli merge-find-a-club --fac-dir \S+ --snapshot-dir \S+\/snapshots\/2026-09-10 --verbose$/.test(
        l
      )
    )
    const compute = stubs.findIndex(l => l.includes(' compute-analytics '))
    expect(merge, stubs.join('\n')).toBeGreaterThan(guard)
    expect(compute).toBeGreaterThan(merge)
    // What was published is the merged snapshot.
    expect(uploadedSnapshot('2026-09-10').facMergedClubs).toBe(2)
    expect(summaryText()).toContain('- **Dates enriched from raw-fac**: 1')
    expect(summaryText()).toContain('- **Dates unenriched (no raw-fac)**: 0')
  })

  it('keys the persisted FAC by the date the transform wrote (remap)', () => {
    putRawFac('2026-06-30')
    const r = run('rescrape', ['2026-07-02'], {
      DISTRICTS: '61',
      STUB_REMAP: '2026-07-02=2026-06-30',
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(uploadedSnapshot('2026-06-30').facMergedClubs).toBe(2)
  })

  it('with no raw-fac for the date: no merge, published, counted unenriched', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(lines(stubLog).some(l => l.includes('merge-find-a-club'))).toBe(
      false
    )
    expect(uploadedSnapshot('2026-09-10').facMergedClubs).toBeUndefined()
    expect(summaryText()).toContain('- **Dates unenriched (no raw-fac)**: 1')
    expect(summaryText()).toContain('- **Dates enriched from raw-fac**: 0')
  })

  it('fails the date, uploading nothing, when raw-fac cannot be read', () => {
    // A transport error is not "no FAC": publishing unenriched over an
    // enriched date is the D-1 strip this stage exists to stop.
    putRaw('2026-09-10')
    putRawFac('2026-09-10')
    const r = run('rebuild', ['2026-09-10'], {
      SHIM_FAIL_MATCH: 'raw-fac/',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots')).toEqual([])
  })

  it('fails the date, uploading nothing, when the merge fails', () => {
    putRaw('2026-09-09')
    putRaw('2026-09-10')
    putRawFac('2026-09-09')
    putRawFac('2026-09-10')
    const r = run('rebuild', ['2026-09-09', '2026-09-10'], {
      STUB_MERGE_FAIL: '^2026-09-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots/2026-09-09')).toEqual([])
    expect(uploadedSnapshot('2026-09-10').facMergedClubs).toBe(2)
  })

  it('leaves no FAC directory behind in the cache', () => {
    putRaw('2026-09-10')
    putRawFac('2026-09-10')
    run('rebuild', ['2026-09-10'])
    expect(localDateDirs('find-a-club')).toEqual([])
    expect(localDateDirs('raw-fac')).toEqual([])
  })
})

/**
 * #2237 — a date with no raw-fac/ that its daily enriched (2026-05-15 ..
 * 2026-10-10: raw-fac persistence began 2026-10-11) keeps its Find-A-Club
 * fields: they are carried forward from the date's existing staging snapshot
 * (collector-cli carry-forward-find-a-club). If they cannot be, the date
 * fails closed. A date staging never enriched still rebuilds unenriched.
 *
 * The staged district files are gzip objects (uploaded `-Z`), read through
 * gcloud 588's decompressing download (SHIM_DOWNLOAD_DECOMPRESS=1). Their
 * enrichment mark is the merge's `data.prospectiveClubs` array.
 */
function putStagedSnapshot(date: string, enriched: boolean): void {
  const club: Record<string, unknown> = {
    clubId: '3045',
    clubName: 'Limestone Toastmasters',
  }
  const data: Record<string, unknown> = { clubs: [club] }
  if (enriched) {
    club.meetingDay = 'Tuesday'
    data.prospectiveClubs = []
  }
  putObject(
    `snapshots/${date}/district_61.json`,
    JSON.stringify({ districtId: '61', data }),
    true
  )
}

const isCarry = (l: string) => l.includes(' carry-forward-find-a-club ')

describe('process-dates.sh: no raw-fac on an enriched date carries FAC forward (#2237)', () => {
  it('raw-fac present: merges it and never carries forward', () => {
    putRaw('2026-10-12')
    putRawFac('2026-10-12')
    putStagedSnapshot('2026-10-12', true)
    const r = run('rebuild', ['2026-10-12'])
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(lines(stubLog).some(isCarry)).toBe(false)
    expect(uploadedSnapshot('2026-10-12').facMergedClubs).toBe(2)
    expect(uploadedSnapshot('2026-10-12').facCarriedForward).toBeUndefined()
  })

  it('no raw-fac, staged snapshot enriched: carries its FAC fields onto the rebuild, after the guard and before compute', () => {
    putRaw('2026-10-09')
    putStagedSnapshot('2026-10-09', true)
    const seen = path.join(tmp, 'computed.json')
    const r = run('rebuild', ['2026-10-09'], {
      STUB_COPY_ON_COMPUTE: `snapshots/2026-10-09/district_61.json=${seen}`,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    const stubs = lines(stubLog)
    const guard = stubs.indexOf('guard 2026-10-09')
    const carry = stubs.findIndex(l =>
      /^collector-cli carry-forward-find-a-club --from-dir \S+ --snapshot-dir \S+\/snapshots\/2026-10-09 --verbose$/.test(
        l
      )
    )
    const compute = stubs.findIndex(l => l.includes(' compute-analytics '))
    expect(carry, stubs.join('\n')).toBeGreaterThan(guard)
    expect(compute).toBeGreaterThan(carry)
    expect(stubs.some(l => l.includes('merge-find-a-club'))).toBe(false)
    // compute (global-totals, region-rollups, clubs-by-region,
    // meeting-times) reads the carried snapshot, and it is what uploads.
    expect(JSON.parse(fs.readFileSync(seen, 'utf-8')).facCarriedForward).toBe(
      true
    )
    expect(uploadedSnapshot('2026-10-09').facCarriedForward).toBe(true)
    expect(summaryText()).toContain(
      '- **Dates carried forward from their staged snapshot (no raw-fac)**: 1'
    )
    expect(summaryText()).toContain('- **Dates unenriched (no raw-fac)**: 0')
  })

  it('no raw-fac, staged snapshot enriched, carry-forward fails: the date fails, nothing uploaded', () => {
    putRaw('2026-10-09')
    putRaw('2026-10-10')
    putStagedSnapshot('2026-10-09', true)
    putStagedSnapshot('2026-10-10', true)
    const r = run('rebuild', ['2026-10-09', '2026-10-10'], {
      STUB_CARRY_FAIL: '^2026-10-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    // Only the staged copy put above remains for the failed date.
    expect(objectsUnder('snapshots/2026-10-09')).toEqual(['district_61.json'])
    expect(uploadedSnapshot('2026-10-10').facCarriedForward).toBe(true)
  })

  it('no raw-fac, staged snapshot enriched, nothing carried: the date fails, not counted carried', () => {
    // Review of #2238: an enriched staging copy that put FAC on no
    // district is the strip in disguise, never "carried".
    putRaw('2026-10-09')
    putStagedSnapshot('2026-10-09', true)
    const r = run('rebuild', ['2026-10-09'], { STUB_CARRY_ALREADY: '1' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots/2026-10-09')).toEqual(['district_61.json'])
    expect(summaryText()).toContain(
      '- **Dates carried forward from their staged snapshot (no raw-fac)**: 0'
    )
  })

  it('no raw-fac, staged snapshot unreadable: fails closed, nothing uploaded', () => {
    putRaw('2026-10-09')
    putStagedSnapshot('2026-10-09', true)
    const r = run('rebuild', ['2026-10-09'], {
      SHIM_FAIL_MATCH: '^cp gs://test-bucket/snapshots/2026-10-09/',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(lines(stubLog).some(isCarry)).toBe(false)
    expect(objectsUnder('snapshots/2026-10-09')).toEqual(['district_61.json'])
    expect(readMeta('snapshots/2026-10-09/district_61.json')).toBe(
      'content-encoding=gzip\n'
    )
  })

  it('no raw-fac, staged snapshot never enriched: rebuilds unenriched, as before', () => {
    putRaw('2026-04-10')
    putStagedSnapshot('2026-04-10', false)
    const r = run('rebuild', ['2026-04-10'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(uploadedSnapshot('2026-04-10').facCarriedForward).toBeUndefined()
    expect(uploadedSnapshot('2026-04-10').facMergedClubs).toBeUndefined()
    expect(summaryText()).toContain('- **Dates unenriched (no raw-fac)**: 1')
    expect(summaryText()).toContain(
      '- **Dates carried forward from their staged snapshot (no raw-fac)**: 0'
    )
  })

  it('no raw-fac and no staged snapshot (a date staging never held): rebuilds unenriched', () => {
    putRaw('2026-04-10')
    const r = run('rebuild', ['2026-04-10'])
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(lines(stubLog).some(isCarry)).toBe(false)
    expect(uploadedSnapshot('2026-04-10').facCarriedForward).toBeUndefined()
    expect(summaryText()).toContain('- **Dates unenriched (no raw-fac)**: 1')
  })

  it('keys the staged snapshot by the date the transform wrote (remap)', () => {
    putStagedSnapshot('2026-06-30', true)
    const r = run('rescrape', ['2026-07-02'], {
      DISTRICTS: '61',
      STUB_REMAP: '2026-07-02=2026-06-30',
    })
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(uploadedSnapshot('2026-06-30').facCarriedForward).toBe(true)
  })
})

/**
 * #2962 — the `fac_prior_root` input is retired (it was the #2239 recovery
 * bucket's read path). The pipeline moves to its own identity (#2960) and
 * cannot read that bucket, so a rebuild must never name it: a FAC_PRIOR_ROOT
 * left in the environment is ignored and the carry-forward reads the live
 * staging snapshot, as it does when the variable is unset.
 */
const RECOVERY_BUCKET = 'toast-stats-fac-recovery-2239'
const PRIOR_ROOT = `gs://${RECOVERY_BUCKET}/fac-2239`

describe('process-dates.sh: the retired FAC_PRIOR_ROOT is ignored (#2962)', () => {
  it('carries from the live staging copy and never reads the recovery bucket', () => {
    putRaw('2026-06-15')
    putStagedSnapshot('2026-06-15', true)
    const r = run('rebuild', ['2026-06-15'], { FAC_PRIOR_ROOT: PRIOR_ROOT })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    const calls = lines(shimLog)
    expect(calls.some(l => l.includes(RECOVERY_BUCKET))).toBe(false)
    expect(
      calls.some(l =>
        l.startsWith(`storage cp gs://${BUCKET}/snapshots/2026-06-15/district_`)
      )
    ).toBe(true)
    expect(uploadedSnapshot('2026-06-15').facCarriedForward).toBe(true)
    expect(summaryText()).not.toContain('FAC prior root')
  })

  it('does not fail a mode other than rebuild for carrying the variable', () => {
    const r = run('rescrape', ['2026-06-15'], {
      DISTRICTS: '61',
      FAC_PRIOR_ROOT: PRIOR_ROOT,
    })
    expect(r.status).not.toBe(2)
  })
})

describe('process-dates.sh: snapshot schema gate before upload (#1758, D-9)', () => {
  it('validates the date after compute and before the snapshot upload', () => {
    putRaw('2026-09-10')
    putRawFac('2026-09-10')
    // One log for the stubs and the shim, so the order is comparable.
    const r = run('rebuild', ['2026-09-10'], { STUB_LOG: shimLog })
    expect(r.status, r.stderr).toBe(0)
    const calls = lines(shimLog)
    const compute = calls.findIndex(l => l.includes(' compute-analytics '))
    const validate = calls.findIndex(l =>
      /^validate \S+\/snapshots\/2026-09-10$/.test(l)
    )
    const upload = calls.findIndex(l =>
      l.includes(`gs://${BUCKET}/snapshots/2026-09-10/`)
    )
    expect(validate, calls.join('\n')).toBeGreaterThan(compute)
    expect(upload).toBeGreaterThan(validate)
  })

  it('fails a date that violates the contracts, uploads nothing, goes on', () => {
    putRaw('2026-09-09')
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-09', '2026-09-10'], {
      STUB_VALIDATE_FAIL: '^2026-09-09$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots/2026-09-09')).toEqual([])
    expect(objectExists('snapshots/2026-09-10/district_61.json')).toBe(true)
  })

  it('also gates rescrape (it uploaded unvalidated before)', () => {
    const r = run('rescrape', ['2026-09-10'], {
      DISTRICTS: '61',
      STUB_VALIDATE_FAIL: '^2026-09-10$',
    })
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    expect(objectsUnder('snapshots')).toEqual([])
    expect(objectsUnder('raw-csv')).toEqual([])
  })
})

describe('process-dates.sh: force (#1771, ADR-015 P7)', () => {
  // `force` means one thing: re-fetch and re-derive even if cached. Every
  // mode this runner takes IS a re-derivation, so all three are forced
  // whatever the input says; the runner takes the input anyway, validates
  // it, and says which way it went, so the meaning is checked in one place.
  const MODES: [string, () => void, Record<string, string>, RegExp][] = [
    [
      'rebuild',
      () => putRaw('2026-09-10'),
      {},
      /^collector-cli transform --date 2026-09-10 --force --verbose$/,
    ],
    [
      'rescrape',
      () => {},
      { DISTRICTS: '61' },
      /^collector-cli scrape --date 2026-09-10 --transform --force --verbose --districts 61$/,
    ],
    [
      'rescrape-historical',
      () => putLocalRaw('2026-09-10'),
      {},
      /^collector-cli transform --date 2026-09-10 --force --verbose$/,
    ],
  ]

  for (const [mode, seed, env, fetchCall] of MODES) {
    for (const force of ['true', 'false', '']) {
      it(`${mode}: forced with FORCE='${force}'`, () => {
        seed()
        const r = run(mode, ['2026-09-10'], { ...env, FORCE: force })
        expect(r.status, r.stderr).toBe(0)
        const stubs = lines(stubLog)
        expect(
          stubs.some(l => fetchCall.test(l)),
          stubs.join('\n')
        ).toBe(true)
        expect(stubs).toContain(
          'collector-cli compute-analytics --date 2026-09-10 --force-analytics --verbose'
        )
        expect(r.stderr).toContain(
          `process-dates: force=always for ${mode} (FORCE='${force}')`
        )
      })
    }
  }

  it('rejects a FORCE that is not a boolean input value (exit 2), before touching the bucket', () => {
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-09-10'], { FORCE: 'yes' })
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/::error::process-dates: FORCE must be/)
    expect(lines(shimLog)).toEqual([])
  })
})

/**
 * #2232: a rebuild that records a district as a #1671 gap (TI's HTML error
 * page as the club report) writes nothing for it, but uploads only add,
 * so the district's per-date objects from an earlier build survived in
 * staging: a 0-member district_U_analytics.json on a date whose
 * metadata.json says U failed. The staging step runs the real planner
 * (scripts/plan-gap-removals.ts, scripts/lib/gapRemoval.ts) against the
 * shim; prod is converged by scoped promotion from the same state.
 */
describe('process-dates.sh rebuild: a #1671 gap district leaves no per-date object (#2232)', () => {
  const DATE = '2018-06-30'
  const JUNK = '{"districtId":"U","data":{"clubs":[]}}'
  const STALE = [
    'analytics/district_U_analytics.json',
    'analytics/district_U_membership.json',
    'district_U.json',
  ]
  const KEPT = [
    // The gap district's reports sidecar: real TI data rebuild never writes.
    'district_U_reports.json',
    'district_61_reports.json',
    // A district the date's metadata does not record as a gap.
    'district_99.json',
    // A date-level object.
    'reports-rollups.json',
  ]

  function seed(districtU = JUNK): void {
    putRaw(DATE)
    putObject(`snapshots/${DATE}/district_U.json`, districtU, true)
    for (const rel of [
      ...STALE.filter(r => r !== 'district_U.json'),
      ...KEPT,
    ]) {
      putObject(`snapshots/${DATE}/${rel}`, '{"earlier":"build"}', true)
    }
  }

  it("removes the gap district's transform objects from staging and keeps everything else", () => {
    seed()
    const r = run('rebuild', [DATE], { STUB_FAILED_DISTRICTS: 'U' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(objectsUnder(`snapshots/${DATE}`)).toEqual([
      'analytics/district_61_analytics.json',
      'district_61.json',
      'district_61_reports.json',
      'district_99.json',
      'district_U_reports.json',
      'metadata.json',
      'reports-rollups.json',
    ])
  })

  it('records each removal in the removals file (an audit log, not the source of prod removals)', () => {
    seed()
    const r = run('rebuild', [DATE], { STUB_FAILED_DISTRICTS: 'U' })
    expect(r.status, r.stderr).toBe(0)
    expect(lines(removals).map(l => JSON.parse(l))).toEqual(
      STALE.map(rel => ({
        path: `snapshots/${DATE}/${rel}`,
        date: DATE,
        stage: 'process-dates:rebuild',
      }))
    )
    const written = lines(manifest).map(l => JSON.parse(l).path as string)
    for (const rel of STALE) {
      expect(written).not.toContain(`snapshots/${DATE}/${rel}`)
    }
  })

  it('removes the analytics before the district file, so a failed run can still prove the junk', () => {
    seed()
    expect(run('rebuild', [DATE], { STUB_FAILED_DISTRICTS: 'U' }).status).toBe(
      0
    )
    const rms = lines(shimLog).filter(l => l.startsWith('storage rm '))
    expect(rms).toEqual([
      `storage rm gs://${BUCKET}/snapshots/${DATE}/${STALE[0]} gs://${BUCKET}/snapshots/${DATE}/${STALE[1]}`,
      `storage rm gs://${BUCKET}/snapshots/${DATE}/${STALE[2]}`,
    ])
  })

  it('keeps everything when the district file has real clubs', () => {
    seed('{"districtId":"U","data":{"clubs":[{"id":1}]}}')
    const r = run('rebuild', [DATE], { STUB_FAILED_DISTRICTS: 'U' })
    expect(r.status, r.stderr).toBe(0)
    for (const rel of STALE) {
      expect(objectExists(`snapshots/${DATE}/${rel}`)).toBe(true)
    }
    expect(lines(removals)).toEqual([])
  })

  it('removes nothing for a failed district without the #1671 gap reason', () => {
    seed()
    const r = run('rebuild', [DATE], { STUB_FAILED_NONGAP: 'U' })
    expect(r.status, r.stderr).toBe(0)
    for (const rel of STALE) {
      expect(objectExists(`snapshots/${DATE}/${rel}`)).toBe(true)
    }
    expect(lines(shimLog).some(l => l.startsWith('storage rm'))).toBe(false)
  })

  it('removes one id exactly: district_U never matches district_UX', () => {
    seed()
    putObject(`snapshots/${DATE}/district_UX.json`, '{"other":1}', true)
    const r = run('rebuild', [DATE], { STUB_FAILED_DISTRICTS: 'U' })
    expect(r.status, r.stderr).toBe(0)
    expect(objectExists(`snapshots/${DATE}/district_UX.json`)).toBe(true)
  })

  it('removes nothing when no district failed', () => {
    seed()
    const r = run('rebuild', [DATE])
    expect(r.status, r.stderr).toBe(0)
    for (const rel of STALE) {
      expect(objectExists(`snapshots/${DATE}/${rel}`)).toBe(true)
    }
    expect(lines(removals)).toEqual([])
    expect(lines(shimLog).some(l => l.startsWith('storage rm'))).toBe(false)
  })

  it('removes nothing for a date it does not publish', () => {
    seed()
    const r = run('rebuild', [DATE], {
      STUB_FAILED_DISTRICTS: 'U',
      STUB_TRANSFORM_FAIL: DATE,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
    for (const rel of STALE) {
      expect(objectExists(`snapshots/${DATE}/${rel}`)).toBe(true)
    }
  })

  it('a failed removal fails the run, and its intent is still recorded (M1)', () => {
    seed()
    const r = run('rebuild', [DATE], {
      STUB_FAILED_DISTRICTS: 'U',
      SHIM_FAIL_MATCH: '^rm ',
    })
    expect(r.status).toBe(1)
    expect(lines(removals).map(l => JSON.parse(l).path)).toEqual(
      STALE.slice(0, 2).map(rel => `snapshots/${DATE}/${rel}`)
    )
  })
})

describe('gcs-remove.sh (#2232)', () => {
  const REMOVE = path.join(REPO, 'scripts/pipeline/gcs-remove.sh')
  const remove = (args: string[], env: Record<string, string> = {}) =>
    spawnSync('bash', [REMOVE, 'test-stage', ...args], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        GCLOUD: SHIM,
        SHIM_ROOT: root,
        RAW_SOURCE_BUCKET: BUCKET,
        GCS_BUCKET: BUCKET,
        RUN_REMOVALS_FILE: removals,
        ...env,
      },
    })

  it('removes only from the run bucket: any other bucket is refused (allowlist)', () => {
    fs.mkdirSync(path.join(root, 'other-bucket'), { recursive: true })
    putObject('snapshots/2018-06-30/district_U.json', '{}')
    const r = remove(['gs://other-bucket/snapshots/2018-06-30/district_U.json'])
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/not the run bucket/)
    expect(lines(removals)).toEqual([])
  })

  it.each([
    ['a wildcard', `gs://${BUCKET}/snapshots/2018-06-30/district_*.json`],
    ['a prefix', `gs://${BUCKET}/snapshots/2018-06-30/`],
  ])('refuses %s', (_label, url) => {
    expect(remove([url]).status).toBe(2)
  })

  it('refuses without a removals file', () => {
    expect(
      remove([`gs://${BUCKET}/x.json`], { RUN_REMOVALS_FILE: '' }).status
    ).toBe(2)
  })
})

describe('process-dates.sh rebuild: reports rollups per published date (#2202, #2012)', () => {
  const rollupCalls = () =>
    lines(stubLog).filter(l => l.startsWith('reports-rollups '))

  it('builds one per published (post-remap) date, after the identity histories; refused and invalid dates get none', () => {
    for (const d of ['2026-06-30', '2026-08-02', '2026-09-09', '2026-09-10'])
      putRaw(d)
    putRaw('2026-09-11')
    const r = run(
      'rebuild',
      ['2026-06-30', '2026-08-02', '2026-09-09', '2026-09-10', '2026-09-11'],
      {
        STUB_REMAP: '2026-08-02=2026-07-31',
        STUB_GUARD_REFUSE: '^2026-06-30$',
        // compute failed, but the snapshots uploaded: it is a published date
        STUB_COMPUTE_FAIL: '^2026-09-09$',
        STUB_VALIDATE_FAIL: '^2026-09-11$',
      }
    )
    expect(r.status, r.stderr).toBe(0)
    expect(rollupCalls()).toEqual([
      `reports-rollups ${BUCKET} 2026-07-31`,
      `reports-rollups ${BUCKET} 2026-09-09`,
      `reports-rollups ${BUCKET} 2026-09-10`,
    ])
    const log = lines(stubLog)
    expect(log.indexOf(`identity ${BUCKET}`)).toBeGreaterThanOrEqual(0)
    expect(log.indexOf(`identity ${BUCKET}`)).toBeLessThan(
      log.indexOf(rollupCalls()[0]!)
    )
    expect(summaryText()).toContain(
      '- **Reports rollups** (#2012): 3 built, 0 skipped (no sidecars), 0 failed'
    )
  })

  it('a date with no sidecars is skipped quietly and counted; the run and its counts are unchanged', () => {
    putRaw('2026-08-01')
    putRaw('2026-09-10')
    const r = run('rebuild', ['2026-08-01', '2026-09-10'], {
      STUB_ROLLUPS_NO_SIDECARS: '^2026-08-01$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 2, refused: 0, failed: 0 })
    expect(r.stderr).not.toMatch(/::(warning|error)::.*[Rr]eports rollup/)
    expect(r.stderr).toContain(
      'Reports rollups: 1 date(s) without report sidecars, skipped'
    )
    expect(summaryText()).toContain(
      '- **Reports rollups** (#2012): 1 built, 1 skipped (no sidecars), 0 failed'
    )
  })

  it('a builder failure is a warning and a count; later dates still build and the run passes', () => {
    putRaw('2026-09-10')
    putRaw('2026-09-12')
    const r = run('rebuild', ['2026-09-10', '2026-09-12'], {
      STUB_ROLLUPS_FAIL: '^2026-09-10$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 2, refused: 0, failed: 0 })
    expect(rollupCalls()).toHaveLength(2)
    expect(r.stderr).toMatch(
      /::warning::Reports rollups were not built for 2026-09-10/
    )
    expect(summaryText()).toContain(
      '- **Reports rollups** (#2012): 1 built, 0 skipped (no sidecars), 1 failed'
    )
  })

  it('rescrape and rescrape-historical do not build them', () => {
    const DATE = '2026-10-10'
    putObject(`raw-csv/${DATE}/all-districts.csv`, 'REGION,DISTRICT\n')
    expect(run('rescrape', [DATE], { DISTRICTS: '61' }).status).toBe(0)
    putLocalRaw('2024-07-03')
    expect(run('rescrape-historical', ['2024-07-03']).status).toBe(0)
    expect(rollupCalls()).toEqual([])
    expect(summaryText()).not.toContain('**Reports rollups**')
  })
})

describe('process-dates.sh rebuild: the real build-reports-rollups.sh against the shim (#2202)', () => {
  const FIX = path.join(REPO, 'scripts/lib/__tests__/fixtures/reports-rollups')
  const DATE = '2026-10-15'
  const BARE = '2026-08-20'
  const seed = (objectPath: string, gzip: boolean) =>
    putObject(
      objectPath,
      fs.readFileSync(path.join(FIX, objectPath), 'utf-8'),
      gzip
    )

  it('writes the rollup beside the sidecars, -Z, in the run manifest; a date without sidecars writes none', () => {
    seed(`snapshots/${DATE}/district_61_reports.json`, true)
    seed(`snapshots/${DATE}/all-districts-rankings.json`, true)
    seed('config/district-region-history.json', false)
    putRaw(DATE)
    putRaw(BARE)
    const r = run('rebuild', [BARE, DATE], { BUILD_REPORTS_ROLLUPS: '' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 2, refused: 0, failed: 0 })

    const OBJ = `snapshots/${DATE}/reports-rollups.json`
    expect(objectExists(OBJ)).toBe(true)
    expect(readMeta(OBJ)).toContain('content-encoding=gzip')
    expect(readMeta(OBJ)).toContain(`cache-control=${CACHE_CONTROL}`)
    const body = JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(root, BUCKET, OBJ)))
        .toString('utf-8')
    ) as { snapshotDate: string }
    expect(body.snapshotDate).toBe(DATE)
    expect(objectExists(`snapshots/${BARE}/reports-rollups.json`)).toBe(false)

    const entries = lines(manifest).map(
      l => JSON.parse(l) as { path: string; stage: string }
    )
    expect(
      entries.filter(e => e.path.endsWith('reports-rollups.json'))
    ).toEqual([
      expect.objectContaining({ path: OBJ, stage: 'reports-rollups' }),
    ])
    expect(summaryText()).toContain(
      '- **Reports rollups** (#2012): 1 built, 1 skipped (no sidecars), 0 failed'
    )
  })
})

/**
 * The daily mode (#1765, ADR-015 step 7, P1): the daily's inline steps,
 * moved into the runner so the daily gets the stages every other mode has
 * (the upload guard, D-20; one date, D-23) and keeps the ones it alone had:
 * the raw-csv pre-sync that `force` bypasses, the live Find-A-Club fetch,
 * its persistence to raw-fac/ and the fail-closed merge with the persisted
 * fallback (scripts/pipeline/daily-fac-fetch.sh and daily-fac-merge.sh,
 * the real scripts here, against the shim). Stage order:
 * scrape → guard → fetch FAC → persist → merge → compute → validate →
 * upload.
 */
describe('process-dates.sh daily (#1765)', () => {
  const DATE = '2026-10-23'
  const env = {
    DISTRICTS: '61',
    BUILD_EDUCATION_ROLLUP: path.join(STUBS, 'build-education-rollup'),
  }
  let results: string
  beforeEach(() => {
    results = path.join(tmp, 'date-results.jsonl')
  })
  const daily = (extra: Record<string, string> = {}, dates = [DATE]) =>
    run('daily', dates, { ...env, DATE_RESULTS_FILE: results, ...extra })

  describe('usage', () => {
    it('needs DISTRICTS as an id list: the workflow resolves it once (#1284)', () => {
      expect(run('daily', [DATE]).status).toBe(2)
      expect(run('daily', [DATE], { DISTRICTS: '' }).status).toBe(2)
      const r = run('daily', [DATE], { DISTRICTS: 'discover' })
      expect(r.status).toBe(2)
      expect(r.stderr).toMatch(/::error::process-dates: daily needs DISTRICTS/)
      expect(lines(shimLog)).toEqual([])
    })
  })

  describe('a clean date end to end', () => {
    it('publishes the enriched snapshot, its analytics and its raw', () => {
      const r = daily()
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([
        'analytics/district_61_analytics.json',
        'district_61.json',
        'metadata.json',
      ])
      for (const obj of [
        `snapshots/${DATE}/district_61.json`,
        `snapshots/${DATE}/analytics/district_61_analytics.json`,
      ]) {
        const meta = readMeta(obj)
        expect(meta).toContain('content-encoding=gzip')
        expect(meta).toContain('content-type=application/json')
        expect(meta).toContain(`cache-control=${CACHE_CONTROL}`)
      }
      expect(uploadedSnapshot(DATE).facMergedClubs).toBe(2)
      expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([
        'district-61/club-performance.csv',
      ])
    })

    it('scrapes with the district list and no --force; computes those districts', () => {
      daily()
      const stubs = lines(stubLog)
      expect(stubs).toContain(
        `collector-cli scrape --date ${DATE} --transform --verbose --districts 61`
      )
      expect(stubs).toContain(
        `collector-cli compute-analytics --date ${DATE} --verbose --districts 61`
      )
    })

    it('runs the stages in order: scrape → guard → fetch FAC → persist → merge → compute → validate → upload', () => {
      // One log for the stubs and the shim, so the order is across both.
      const r = daily({ SHIM_LOG: stubLog })
      expect(r.status, r.stderr).toBe(0)
      const log = lines(stubLog)
      const at = (re: RegExp) => {
        const i = log.findIndex(l => re.test(l))
        expect(i, `${re} not in\n${log.join('\n')}`).toBeGreaterThanOrEqual(0)
        return i
      }
      const order = [
        at(/^collector-cli scrape /),
        at(new RegExp(`^guard ${DATE}$`)),
        at(
          new RegExp(
            `^collector-cli fetch-find-a-club --districts 61 --include-undistricted --verbose --date ${DATE} --compare-snapshot-dir \\S+/snapshots/${DATE}$`
          )
        ),
        at(
          new RegExp(
            `^storage rsync -r \\S+/find-a-club/${DATE}/ gs://${BUCKET}/raw-fac/${DATE}/$`
          )
        ),
        at(/^collector-cli merge-find-a-club /),
        at(/^collector-cli compute-analytics /),
        at(/^validate /),
        at(new RegExp(` gs://${BUCKET}/snapshots/${DATE}/$`)),
      ]
      expect(order).toEqual([...order].sort((a, b) => a - b))
    })

    it('persists the fetched FAC under raw-fac/<date>/, plain JSON, in the run manifest (#1758)', () => {
      daily()
      expect(objectsUnder(`raw-fac/${DATE}`)).toEqual(['district_61.json'])
      expect(readMeta(`raw-fac/${DATE}/district_61.json`)).not.toContain(
        'content-encoding=gzip'
      )
      const paths = lines(manifest).map(
        l => (JSON.parse(l) as { path: string }).path
      )
      expect(paths).toEqual(
        expect.arrayContaining([
          `raw-fac/${DATE}/district_61.json`,
          `raw-csv/${DATE}/district-61/club-performance.csv`,
          `snapshots/${DATE}/district_61.json`,
          `snapshots/${DATE}/analytics/district_61_analytics.json`,
        ])
      )
      expect(summaryText()).toContain('Find-A-Club Enrichment (#430)')
      expect(summaryText()).toContain('- **Raw FAC persisted**: 1 files')
    })

    it('publishes the per-region club shards under clubs-by-region/, gzip, in the run manifest (#1800)', () => {
      const r = daily({ STUB_CLUBS_BY_REGION: '1' })
      expect(r.status, r.stderr).toBe(0)
      for (const f of ['05.json', 'world.json']) {
        const obj = `snapshots/${DATE}/clubs-by-region/${f}`
        expect(readMeta(obj)).toContain('content-encoding=gzip')
        expect(readMeta(obj)).toContain(`cache-control=${CACHE_CONTROL}`)
      }
      const paths = lines(manifest).map(
        l => (JSON.parse(l) as { path: string }).path
      )
      expect(paths).toContain(`snapshots/${DATE}/clubs-by-region/world.json`)
    })

    it('records the raw and snapshot date for the caller (DATE_RESULTS_FILE)', () => {
      daily()
      expect(lines(results).map(l => JSON.parse(l))).toEqual([
        { date: DATE, actual: DATE, outcome: 'published' },
      ])
    })

    it('writes the scrape results to the step summary', () => {
      daily()
      expect(summaryText()).toContain('## 📥 Scrape Results')
      expect(summaryText()).toContain('- **Districts succeeded**: 1')
    })
  })

  describe('raw-csv pre-sync and force (#1771, ADR-015 P7)', () => {
    it('pulls raw-csv/<date>/ from staging before the scrape, so a re-run reuses it', () => {
      putRaw(DATE)
      const r = daily({ SHIM_LOG: stubLog })
      expect(r.status, r.stderr).toBe(0)
      const log = lines(stubLog)
      const pull = log.findIndex(
        l =>
          l ===
          `storage rsync -r gs://${BUCKET}/raw-csv/${DATE}/ ${cache}/raw-csv/${DATE}/`
      )
      const scrape = log.findIndex(l => l.startsWith('collector-cli scrape '))
      expect(pull, log.join('\n')).toBeGreaterThanOrEqual(0)
      expect(scrape).toBeGreaterThan(pull)
    })

    it('a date staging has no raw for is scraped fresh (first run)', () => {
      const r = daily()
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    })

    it("FORCE='true' re-fetches and re-derives: scrape --force, compute --force-analytics", () => {
      const r = daily({ FORCE: 'true' })
      expect(r.status, r.stderr).toBe(0)
      const stubs = lines(stubLog)
      expect(stubs).toContain(
        `collector-cli scrape --date ${DATE} --transform --force --verbose --districts 61`
      )
      expect(stubs).toContain(
        `collector-cli compute-analytics --date ${DATE} --force-analytics --verbose --districts 61`
      )
      expect(r.stderr).toContain(
        "process-dates: force=true for daily (FORCE='true')"
      )
    })

    for (const force of ['false', '']) {
      it(`FORCE='${force}' reuses the cache: no --force anywhere`, () => {
        const r = daily({ FORCE: force })
        expect(r.status, r.stderr).toBe(0)
        expect(lines(stubLog).filter(l => /--force/.test(l))).toEqual([])
        expect(r.stderr).toContain(
          `process-dates: force=false for daily (FORCE='${force}')`
        )
      })
    }
  })

  describe('the upload guard runs in daily (D-20)', () => {
    it('guards the date after the scrape: exit 3 is REFUSED and nothing goes up', () => {
      const r = daily({ STUB_GUARD_REFUSE: `^${DATE}$` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 0, refused: 1, failed: 0 })
      expect(lines(stubLog)).toContain(`guard ${DATE}`)
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([])
      expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([])
      expect(objectsUnder(`raw-fac/${DATE}`)).toEqual([])
      expect(lines(stubLog).some(l => / fetch-find-a-club /.test(l))).toBe(
        false
      )
      expect(lines(results).map(l => JSON.parse(l))).toEqual([
        { date: DATE, actual: DATE, outcome: 'refused' },
      ])
    })

    it('any other guard exit (unreadable GCS) FAILS the date', () => {
      const r = daily({ STUB_GUARD_ERROR: `^${DATE}$` })
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([])
    })

    it('guards the remapped date of a closing collection, and publishes there', () => {
      const r = daily({ STUB_REMAP: '2026-11-02=2026-10-31' }, ['2026-11-02'])
      expect(r.status, r.stderr).toBe(0)
      expect(lines(stubLog)).toContain('guard 2026-10-31')
      expect(objectExists('snapshots/2026-10-31/district_61.json')).toBe(true)
      expect(objectsUnder('raw-csv/2026-11-02')).toHaveLength(1)
      // The FAC is fetched, persisted and merged under the snapshot date.
      expect(lines(stubLog)).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^collector-cli fetch-find-a-club .* --date 2026-10-31 --compare-snapshot-dir \S+\/snapshots\/2026-10-31$/
          ),
        ])
      )
      expect(objectsUnder('raw-fac/2026-10-31')).toEqual(['district_61.json'])
      expect(lines(results).map(l => JSON.parse(l))).toEqual([
        { date: '2026-11-02', actual: '2026-10-31', outcome: 'published' },
      ])
    })
  })

  describe('scrape outcomes', () => {
    it('a partial scrape (exit 1) still publishes what it wrote, as the daily always has', () => {
      const r = daily({ STUB_SCRAPE_FAIL: `^${DATE}$` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(r.stderr).toMatch(/::warning::.*scrape exited 1/)
      expect(objectExists(`snapshots/${DATE}/district_61.json`)).toBe(true)
    })

    it('a scrape that wrote no snapshot FAILS the date and uploads nothing', () => {
      const r = daily({ STUB_SCRAPE_EMPTY: `^${DATE}$` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(lines(uploadLog)).toEqual([])
      expect(objectsUnder('snapshots')).toEqual([])
      expect(lines(results).map(l => JSON.parse(l))).toEqual([
        { date: DATE, actual: null, outcome: 'failed' },
      ])
    })
  })

  describe('Find-A-Club (#1770, D-10)', () => {
    it('a failed fetch falls back to the last persisted raw-fac/ before the date; nothing is persisted for the date', () => {
      putRawFac('2026-10-20')
      const r = daily({ STUB_FAC_FETCH_FAIL: `^${DATE}$` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(uploadedSnapshot(DATE).facMergedClubs).toBe(2)
      expect(objectsUnder(`raw-fac/${DATE}`)).toEqual([])
      expect(summaryText()).toContain(
        '- **Fallback FAC (persisted raw-fac/2026-10-20/)**: 1'
      )
    })

    it('a fetch that dies before creating its output folder still reports, persists nothing and falls back (#2274 N1)', () => {
      putRawFac('2026-10-20')
      const r = daily({ STUB_FAC_FETCH_CRASH: `^${DATE}$` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(r.stderr).not.toMatch(/The Find-A-Club fetch for .* did not run/)
      expect(r.stderr).toMatch(
        /::warning::The Find-A-Club fetch created no output folder for 2026-10-23/
      )
      expect(summaryText()).toContain(
        '- **Raw FAC persisted**: 0 files (the fetch wrote none)'
      )
      expect(objectsUnder(`raw-fac/${DATE}`)).toEqual([])
      expect(uploadedSnapshot(DATE).facMergedClubs).toBe(2)
    })

    it('daily-fac-fetch.sh prints its result line when the output folder is missing (#2274 N1)', () => {
      const r = spawnSync(
        'bash',
        [
          path.join(REPO, 'scripts/pipeline/daily-fac-fetch.sh'),
          BUCKET,
          DATE,
          '61',
        ],
        {
          cwd: REPO,
          encoding: 'utf-8',
          env: {
            ...process.env,
            GCLOUD: SHIM,
            SHIM_ROOT: root,
            RAW_SOURCE_BUCKET: BUCKET,
            SHIM_LOG: shimLog,
            CACHE_DIR: cache,
            GITHUB_STEP_SUMMARY: summary,
            COLLECTOR_CLI: path.join(STUBS, 'collector-cli'),
            RUN_MANIFEST_FILE: manifest,
            STUB_FAC_FETCH_CRASH: `^${DATE}$`,
          },
        }
      )
      expect(r.status, r.stderr).toBe(0)
      expect(JSON.parse(r.stdout)).toEqual({ fetched: 0, persisted: 0 })
      expect(lines(shimLog)).toEqual([])
    })

    it('a partial fetch persists exactly what it fetched (#1770)', () => {
      const r = daily({ DISTRICTS: '61,62', STUB_FAC_FETCH_MISS: '62' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(objectsUnder(`raw-fac/${DATE}`)).toEqual(['district_61.json'])
      expect(r.stderr).toMatch(/::warning::fetch-find-a-club exited 1/)
      expect(uploadedSnapshot(DATE).facMergedClubs).toBe(2)
    })

    it('no FAC anywhere: published unenriched, counted and flagged', () => {
      const r = daily({ STUB_FAC_FETCH_FAIL: `^${DATE}$` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(uploadedSnapshot(DATE).facMergedClubs).toBeUndefined()
      expect(r.stderr).toMatch(
        /::warning::1 district\(s\) of 2026-10-23 have no Find-A-Club/
      )
    })

    it('a failed persist is a warning, never a failed date', () => {
      const r = daily({ SHIM_FAIL_MATCH: `raw-fac/${DATE}/` })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(r.stderr).toMatch(
        /::warning::Could not persist raw-fac\/2026-10-23\//
      )
    })

    it('a failed merge FAILS the date, no snapshot uploaded (D7); its raw still goes up (#3480)', () => {
      const r = daily({ STUB_MERGE_FAIL: `^${DATE}$` })
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([])
      expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([
        'district-61/club-performance.csv',
      ])
    })

    it('a raw-fac/ listing error FAILS the date when the fetch missed a district', () => {
      const r = daily({
        STUB_FAC_FETCH_FAIL: `^${DATE}$`,
        SHIM_FAIL_MATCH: '^ls gs://test-bucket/raw-fac/$',
      })
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([])
    })
  })

  describe('compute, validate, prior year', () => {
    it('a failed compute FAILS the date and uploads no snapshot; its raw still goes up (#3480)', () => {
      const r = daily({ STUB_COMPUTE_FAIL: `^${DATE}$` })
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([])
      expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([
        'district-61/club-performance.csv',
      ])
    })

    it('a schema violation FAILS the date and uploads nothing (#1125)', () => {
      const r = daily({ STUB_VALIDATE_FAIL: `^${DATE}$` })
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(objectsUnder(`snapshots/${DATE}`)).toEqual([])
    })

    it('pulls the prior year keyed on the snapshot date, not the raw date (#1769, D-8)', () => {
      putObject('snapshots/2025-10-31/district_61.json', '{"districtId":"61"}')
      putObject('snapshots/2025-11-02/district_61.json', '{"districtId":"61"}')
      daily({ STUB_REMAP: '2026-11-02=2026-10-31' }, ['2026-11-02'])
      // The YoY pulls only: the June 30 suspended lists are pulled too (#3007).
      const pulls = lines(shimLog).filter(l =>
        /snapshots\/2025-.*district_/.test(l)
      )
      expect(pulls).toEqual([
        `storage cp gs://${BUCKET}/snapshots/2025-10-31/district_*.json ${cache}/snapshots/2025-10-31/`,
      ])
      expect(summaryText()).toContain(
        '- **Dates with a prior-year snapshot (YoY)**: 1'
      )
    })
  })

  describe('after the date', () => {
    it('keeps the published snapshot and raw on disk for the post-loop steps (CDN manifests read the local latest), drops the prior year', () => {
      putObject('snapshots/2025-10-23/district_61.json', '{"districtId":"61"}')
      // The previous program year's June 30 suspended list (#3007) goes too.
      putObject('snapshots/2026-06-30/suspended-clubs.json', '{"s":1}')
      daily()
      expect(lines(shimLog)).toContain(
        `storage cp gs://${BUCKET}/snapshots/2026-06-30/suspended-clubs.json ${cache}/snapshots/2026-06-30/`
      )
      expect(localDateDirs('snapshots')).toEqual([DATE])
      expect(localDateDirs('raw-csv')).toEqual([DATE])
    })

    it('leaves nothing behind for a date it did not publish', () => {
      daily({ STUB_GUARD_REFUSE: `^${DATE}$` })
      expect(localDateDirs('snapshots')).toEqual([])
      expect(localDateDirs('raw-csv')).toEqual([])
    })

    it('builds the identity histories once, and never the education or reports rollups (the education-rollup job does, #2028)', () => {
      const r = daily()
      expect(r.status, r.stderr).toBe(0)
      const stubs = lines(stubLog)
      expect(stubs.filter(l => l.startsWith('identity '))).toEqual([
        `identity ${BUCKET}`,
      ])
      expect(stubs.some(l => l.startsWith('education-rollup '))).toBe(false)
      expect(stubs.some(l => l.startsWith('reports-rollups '))).toBe(false)
      expect(summaryText()).toMatch(/- \*\*Education rollup\*\*: skipped/)
    })

    it('builds no identity history when the date did not publish', () => {
      daily({ STUB_MERGE_FAIL: `^${DATE}$` })
      expect(lines(stubLog).some(l => l.startsWith('identity '))).toBe(false)
    })
  })
})

describe('process-dates.sh daily: reconciliation revisions (#2475)', () => {
  const MONTH_END = '2026-10-31'
  const AS_OF = '2026-11-02'
  const REV = `snapshots/${MONTH_END}/revisions`
  const env = {
    DISTRICTS: '61',
    BUILD_EDUCATION_ROLLUP: path.join(STUBS, 'build-education-rollup'),
    STUB_REMAP: `${AS_OF}=${MONTH_END}`,
    DISTRICTS_SOURCE: 'discovered',
  }
  const closingDaily = (extra: Record<string, string> = {}) =>
    run('daily', [AS_OF], { ...env, ...extra })
  const gunzipped = (obj: string) =>
    zlib.gunzipSync(fs.readFileSync(path.join(root, BUCKET, obj))).toString()
  const index = () =>
    JSON.parse(gunzipped(`${REV}/index.json`)) as {
      revisions: Array<{ asOf: string; closing: boolean }>
    }
  const recordCalls = () =>
    lines(stubLog).filter(l => l.startsWith('collector-cli record-revision'))
  /** Staging's month end as it stood before the first close (in-month). */
  const putInMonthMonthEnd = () => {
    putObject(
      `snapshots/${MONTH_END}/metadata.json`,
      JSON.stringify({ snapshotId: MONTH_END, successfulDistricts: ['61'] }),
      true
    )
    putObject(
      `snapshots/${MONTH_END}/district_61.json`,
      '{"districtId":"61","view":"in-month"}\n',
      true
    )
  }

  it('records the published month end as revisions/<asOf>/ and uploads it with the index last', () => {
    const r = closingDaily()
    expect(r.status, r.stderr).toBe(0)
    expect(recordCalls()).toEqual([
      `collector-cli record-revision --date ${MONTH_END} --as-of ${AS_OF}`,
    ])
    expect(objectsUnder(REV)).toEqual([
      `${AS_OF}/district_61.json`,
      'index.json',
    ])
    // Byte-identical to the month end it published: after the FAC merge.
    expect(gunzipped(`${REV}/${AS_OF}/district_61.json`)).toBe(
      gunzipped(`snapshots/${MONTH_END}/district_61.json`)
    )
    expect(
      JSON.parse(gunzipped(`${REV}/${AS_OF}/district_61.json`)).facMergedClubs
    ).toBe(2)
    for (const obj of [
      `${REV}/${AS_OF}/district_61.json`,
      `${REV}/index.json`,
    ]) {
      expect(readMeta(obj)).toContain('content-encoding=gzip')
      expect(readMeta(obj)).toContain('content-type=application/json')
      expect(readMeta(obj)).toContain(`cache-control=${CACHE_CONTROL}`)
    }
    const paths = lines(manifest).map(
      l => (JSON.parse(l) as { path: string }).path
    )
    const at = (p: string) => paths.indexOf(p)
    expect(at(`${REV}/${AS_OF}/district_61.json`)).toBeGreaterThan(
      at(`snapshots/${MONTH_END}/district_61.json`)
    )
    expect(at(`${REV}/index.json`)).toBeGreaterThan(
      at(`${REV}/${AS_OF}/district_61.json`)
    )
  })

  it('records after validate and before the upload', () => {
    closingDaily({ SHIM_LOG: stubLog })
    const log = lines(stubLog)
    const validate = log.findIndex(l => /^validate /.test(l))
    const record = log.findIndex(l => /^collector-cli record-revision /.test(l))
    const upload = log.findIndex(l =>
      l.endsWith(` gs://${BUCKET}/snapshots/${MONTH_END}/`)
    )
    expect(validate).toBeGreaterThanOrEqual(0)
    expect(record).toBeGreaterThan(validate)
    expect(upload).toBeGreaterThan(record)
  })

  it('takes revision 0 from staging’s in-month month end before the close overwrites it', () => {
    putInMonthMonthEnd()
    const r = closingDaily()
    expect(r.status, r.stderr).toBe(0)
    expect(recordCalls()).toEqual([
      expect.stringMatching(
        new RegExp(
          `^collector-cli record-revision --date ${MONTH_END} --as-of ${AS_OF} --prior-snapshot \\S+$`
        )
      ),
    ])
    expect(gunzipped(`${REV}/${MONTH_END}/district_61.json`)).toBe(
      '{"districtId":"61","view":"in-month"}\n'
    )
    expect(index().revisions.map(x => [x.asOf, x.closing])).toEqual([
      [MONTH_END, false],
      [AS_OF, true],
    ])
  })

  // #2475 phase 3: revision 0 keeps the in-month rankings file too.
  it('hydrates staging’s in-month rankings for revision 0', () => {
    putInMonthMonthEnd()
    const rankings = '{"metadata":{"view":"in-month"},"rankings":[]}\n'
    putObject(
      `snapshots/${MONTH_END}/all-districts-rankings.json`,
      rankings,
      true
    )
    const r = closingDaily()
    expect(r.status, r.stderr).toBe(0)
    expect(gunzipped(`${REV}/${MONTH_END}/all-districts-rankings.json`)).toBe(
      rankings
    )
  })

  it('takes revision 0 without rankings, quietly, when staging has none', () => {
    putInMonthMonthEnd()
    const r = closingDaily()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).not.toMatch(/::warning::.*rankings/)
    expect(objectsUnder(`${REV}/${MONTH_END}`)).toEqual(['district_61.json'])
  })

  it('passes no prior copy once staging’s month end is already a close', () => {
    putObject(
      `snapshots/${MONTH_END}/metadata.json`,
      JSON.stringify({
        isClosingPeriodData: true,
        collectionDate: '2026-11-01',
      }),
      true
    )
    closingDaily()
    expect(recordCalls()).toEqual([
      `collector-cli record-revision --date ${MONTH_END} --as-of ${AS_OF}`,
    ])
  })

  it('upserts staging’s index: earlier revisions stay listed (R2, R9)', () => {
    putObject(
      `${REV}/index.json`,
      JSON.stringify({
        schemaVersion: 1,
        monthEnd: MONTH_END,
        dataMonth: '2026-10',
        revisions: [
          {
            asOf: '2026-11-01',
            collectedAt: '2026-11-01T13:00:00.000Z',
            closing: true,
            successfulDistricts: ['61'],
          },
        ],
        final: null,
      }),
      true
    )
    const r = closingDaily()
    expect(r.status, r.stderr).toBe(0)
    expect(index().revisions.map(x => x.asOf)).toEqual(['2026-11-01', AS_OF])
  })

  it('records nothing when staging’s index cannot be read, and still publishes the month end', () => {
    const r = closingDaily({ SHIM_FAIL_MATCH: 'revisions/index\\.json' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(/::warning::.*revisions\/index\.json.*#2475/)
    expect(recordCalls()).toEqual([])
    expect(objectsUnder(REV)).toEqual([])
    expect(objectExists(`snapshots/${MONTH_END}/district_61.json`)).toBe(true)
  })

  it('a failed record-revision uploads no revision, and still publishes the month end', () => {
    const r = closingDaily({ STUB_RECORD_REVISION_FAIL: '.' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(/::warning::.*revision.*#2475/)
    expect(objectsUnder(REV)).toEqual([])
    expect(objectExists(`snapshots/${MONTH_END}/district_61.json`)).toBe(true)
  })

  it('a refused (already recorded) revision uploads nothing under revisions/', () => {
    const r = closingDaily({ STUB_RECORD_REVISION_REFUSE: '.' })
    expect(r.status, r.stderr).toBe(0)
    expect(objectsUnder(REV)).toEqual([])
  })

  describe('a revision upload error only warns (PR #2483 review, fix 1)', () => {
    it('a failed revision-file upload: warns, uploads no index, and the daily still finishes', () => {
      const r = closingDaily({
        SHIM_FAIL_MATCH: `^cp .* gs://${BUCKET}/${REV}/${AS_OF}/$`,
      })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(r.stderr).toMatch(/::warning::.*upload.*revision.*#2475/i)
      expect(objectsUnder(REV)).toEqual([])
      expect(objectExists(`snapshots/${MONTH_END}/district_61.json`)).toBe(true)
      // The steps after the snapshot upload still ran.
      expect(objectsUnder(`raw-csv/${AS_OF}`)).toEqual([
        'district-61/club-performance.csv',
      ])
    })

    it('a failed index upload: warns, and the daily still finishes', () => {
      const r = closingDaily({
        SHIM_FAIL_MATCH: `^cp .*revisions/index\\.json gs://${BUCKET}/${REV}/$`,
      })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(r.stderr).toMatch(/::warning::.*index.*#2475/i)
      expect(objectExists(`${REV}/index.json`)).toBe(false)
      expect(objectsUnder(`raw-csv/${AS_OF}`)).toHaveLength(1)
    })
  })

  describe('unreadable prior metadata is never read as a close (PR #2483 review, fix 3)', () => {
    for (const [name, bytes, extra] of [
      ['truncated JSON', '{"snapshotId":"2026-10-31","succ', {}],
      [
        'gzip bytes (an old gcloud that does not inflate, #1702)',
        zlib.gzipSync('{"snapshotId":"2026-10-31"}').toString('latin1'),
        { SHIM_DOWNLOAD_DECOMPRESS: '0' },
      ],
    ] as const) {
      it(`${name}: warns that revision 0 is lost, still records the closing revision`, () => {
        const obj = path.join(
          root,
          BUCKET,
          `snapshots/${MONTH_END}/metadata.json`
        )
        fs.mkdirSync(path.dirname(obj), { recursive: true })
        fs.writeFileSync(obj, Buffer.from(bytes, 'latin1'))
        const r = closingDaily(extra)
        expect(r.status, r.stderr).toBe(0)
        expect(r.stderr).toMatch(
          /::warning::.*metadata\.json.*not.*JSON.*revision 0.*#2475/i
        )
        expect(recordCalls()).toEqual([
          `collector-cli record-revision --date ${MONTH_END} --as-of ${AS_OF}`,
        ])
        expect(objectsUnder(REV)).toEqual([
          `${AS_OF}/district_61.json`,
          'index.json',
        ])
      })
    }

    it('a revision 0 the CLI could not take is a warning, not silence', () => {
      const r = closingDaily({ STUB_RECORD_REVISION_ZERO_FAIL: '.' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(/::warning::.*revision 0.*#2475/i)
      expect(objectsUnder(REV)).toEqual([
        `${AS_OF}/district_61.json`,
        'index.json',
      ])
    })
  })

  describe('a manual district subset records revision 0 only (PR #2483 review, fix 4)', () => {
    for (const [name, source] of [
      ['DISTRICTS_SOURCE=manual', 'manual'],
      ['DISTRICTS_SOURCE unset (fails safe)', ''],
      ['DISTRICTS_SOURCE unknown (fails safe)', 'typo'],
    ] as const) {
      it(`${name}: passes --revision-zero-only, uploads no closing revision`, () => {
        putInMonthMonthEnd()
        const r = closingDaily({ DISTRICTS_SOURCE: source })
        expect(r.status, r.stderr).toBe(0)
        expect(recordCalls()).toEqual([
          expect.stringMatching(
            new RegExp(
              `^collector-cli record-revision --date ${MONTH_END} --as-of ${AS_OF} --prior-snapshot \\S+ --revision-zero-only$`
            )
          ),
        ])
        expect(objectsUnder(REV)).toEqual([
          `${MONTH_END}/district_61.json`,
          'index.json',
        ])
        expect(index().revisions.map(x => x.asOf)).toEqual([MONTH_END])
        if (source !== 'manual') {
          expect(r.stderr).toMatch(/::warning::.*DISTRICTS_SOURCE.*#2475/)
        }
      })
    }

    it('DISTRICTS_SOURCE=discovered records the closing revision', () => {
      closingDaily()
      expect(recordCalls()).toEqual([
        `collector-cli record-revision --date ${MONTH_END} --as-of ${AS_OF}`,
      ])
    })
  })

  describe('write-once holds in staging, not only on local disk (PR #2483 review, fix 6)', () => {
    it('a revision staging already holds (but its index does not list) is never overwritten', () => {
      putObject(`${REV}/${AS_OF}/district_61.json`, '{"earlier":true}\n', true)
      const r = closingDaily()
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
      expect(r.stderr).toMatch(
        /::warning::.*revisions\/2026-11-02.*already.*write-once.*#2475/
      )
      expect(gunzipped(`${REV}/${AS_OF}/district_61.json`)).toBe(
        '{"earlier":true}\n'
      )
      expect(objectExists(`${REV}/index.json`)).toBe(false)
      expect(objectExists(`snapshots/${MONTH_END}/district_61.json`)).toBe(true)
    })

    it('an unreadable staging listing uploads no revision', () => {
      const r = closingDaily({
        SHIM_FAIL_MATCH: `^ls gs://${BUCKET}/${REV}/${AS_OF}/$`,
      })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(/::warning::.*revisions\/2026-11-02.*#2475/)
      expect(objectsUnder(REV)).toEqual([])
    })

    it('uploads revision files with --no-clobber, never the index', () => {
      closingDaily({ SHIM_LOG: shimLog })
      const cps = lines(shimLog).filter(l => /^storage cp /.test(l))
      const fileCp = cps.find(l =>
        l.endsWith(` gs://${BUCKET}/${REV}/${AS_OF}/`)
      )
      const indexCp = cps.find(l => l.endsWith(` gs://${BUCKET}/${REV}/`))
      expect(fileCp).toContain(' --no-clobber ')
      expect(indexCp).not.toContain('--no-clobber')
    })
  })

  describe('a refused closing revision is a ::warning:: (PR #2483 re-review)', () => {
    it('failed districts (a partial close): warns, naming them', () => {
      const r = closingDaily({ STUB_RECORD_REVISION_PARTIAL: 'F' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(
        /::warning::.*2026-11-02.*not recorded.*partial close: failed districts F.*#2475/
      )
      expect(objectsUnder(REV)).toEqual([])
    })

    it('a manual district subset: warns', () => {
      const r = closingDaily({ DISTRICTS_SOURCE: 'manual' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).toMatch(
        /::warning::.*2026-11-02.*not recorded.*manual district subset.*#2475/
      )
    })

    it('an already-recorded rerun stays a notice, not a warning', () => {
      const r = closingDaily({ STUB_RECORD_REVISION_REFUSE: '.' })
      expect(r.status, r.stderr).toBe(0)
      expect(r.stderr).not.toMatch(/::warning::.*not recorded/)
    })
  })

  it('leaves no local revisions/ behind for the steps after the loop', () => {
    closingDaily()
    expect(
      fs.existsSync(path.join(cache, 'snapshots', MONTH_END, 'revisions'))
    ).toBe(false)
  })

  it('a non-closing daily records no revision', () => {
    const r = run('daily', ['2026-10-23'], {
      DISTRICTS: '61',
      BUILD_EDUCATION_ROLLUP: env.BUILD_EDUCATION_ROLLUP,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(recordCalls()).toEqual([])
  })

  it('a rebuild of a closing date records no revision (phase 1 is daily only)', () => {
    putRaw('2026-08-02')
    const r = run('rebuild', ['2026-08-02'], {
      STUB_REMAP: '2026-08-02=2026-07-31',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(recordCalls()).toEqual([])
    expect(objectsUnder('snapshots/2026-07-31/revisions')).toEqual([])
  })
})

// #2475 phase 3: the first non-closing daily after a close stamps the
// previous month end's revision index `final`.
describe('process-dates.sh daily: the reconciliation final stamp (#2475)', () => {
  const MONTH_END = '2026-10-31'
  const DAILY = '2026-11-05'
  const INDEX = `snapshots/${MONTH_END}/revisions/index.json`
  const env = {
    DISTRICTS: '61',
    BUILD_EDUCATION_ROLLUP: path.join(STUBS, 'build-education-rollup'),
    DISTRICTS_SOURCE: 'discovered',
  }
  const daily = (extra: Record<string, string> = {}, date = DAILY) =>
    run('daily', [date], { ...env, ...extra })
  const revision = (asOf: string, closing = true) => ({
    asOf,
    collectedAt: `${asOf}T13:00:00.000Z`,
    closing,
    successfulDistricts: ['61'],
  })
  const indexBody = (
    final: string | null,
    revisions = [
      revision(MONTH_END, false),
      revision('2026-11-01'),
      revision('2026-11-03'),
    ]
  ) =>
    JSON.stringify({
      schemaVersion: 1,
      monthEnd: MONTH_END,
      dataMonth: '2026-10',
      revisions,
      final,
    })
  /** Prod's index (read-only): the closing dailies promoted, the stamp not. */
  const putProdIndex = (
    final: string | null = null,
    revisions?: ReturnType<typeof revision>[]
  ) => putObject(INDEX, indexBody(final, revisions), true, PROD_BUCKET)
  /** Staging's index; prod mirrors it, not final, unless already put. */
  const putIndex = (final: string | null = null) => {
    putObject(INDEX, indexBody(final), true)
    if (!fs.existsSync(path.join(root, PROD_BUCKET, INDEX))) putProdIndex()
  }
  const stagedIndex = () =>
    JSON.parse(
      zlib
        .gunzipSync(fs.readFileSync(path.join(root, BUCKET, INDEX)))
        .toString()
    ) as { final: string | null }
  const stampCalls = () =>
    lines(stubLog).filter(l => l.startsWith('collector-cli stamp-final'))
  const manifestPaths = () =>
    lines(manifest).map(l => (JSON.parse(l) as { path: string }).path)

  it('stamps final with the last closing revision and uploads the index', () => {
    putIndex()
    const r = daily()
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(stampCalls()).toEqual([
      expect.stringMatching(
        new RegExp(
          `^collector-cli stamp-final --date ${DAILY} --index \\S+ --prod-index \\S+$`
        )
      ),
    ])
    expect(stagedIndex().final).toBe('2026-11-03')
    expect(readMeta(INDEX)).toContain('content-encoding=gzip')
    expect(readMeta(INDEX)).toContain(`cache-control=${CACHE_CONTROL}`)
    expect(manifestPaths()).toContain(INDEX)
    expect(summaryText()).toMatch(
      /Reconciliation final.*2026-10-31.*2026-11-03/
    )
  })

  it('uploads nothing when final is already set in prod (forward only)', () => {
    putProdIndex('2026-11-01')
    putIndex('2026-11-01')
    const r = daily()
    expect(r.status, r.stderr).toBe(0)
    expect(stagedIndex().final).toBe('2026-11-01')
    expect(manifestPaths()).not.toContain(INDEX)
  })

  it('does nothing, quietly, when the month end has no revision index', () => {
    const r = daily()
    expect(r.status, r.stderr).toBe(0)
    expect(stampCalls()).toEqual([])
    expect(r.stderr).not.toMatch(/::warning::.*final/)
  })

  it('an unreadable index only warns, and the daily still publishes', () => {
    putIndex()
    const r = daily({ SHIM_FAIL_MATCH: `${MONTH_END}/revisions/index\\.json` })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(
      /::warning::.*revisions\/index\.json.*final.*#2475/
    )
    expect(stampCalls()).toEqual([])
  })

  // Review of PR #3070: staging alone would read already-final forever
  // after the stamping daily's promotion was held.
  it('sends staging’s final again while prod’s index is not final', () => {
    putIndex('2026-11-03')
    const r = daily()
    expect(r.status, r.stderr).toBe(0)
    expect(stagedIndex().final).toBe('2026-11-03')
    expect(manifestPaths()).toContain(INDEX)
  })

  it('waits, warning, while prod lacks a revision the index names', () => {
    putProdIndex(null, [revision(MONTH_END, false), revision('2026-11-01')])
    putIndex()
    const r = daily()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::warning::.*2026-10-31.*prod.*#2475/)
    expect(stagedIndex().final).toBeNull()
    expect(manifestPaths()).not.toContain(INDEX)
  })

  // #3491: the promotion-held alert reads the month end from this file.
  it('records a prod-behind month end in PROD_BEHIND_FILE', () => {
    const behindFile = path.join(root, 'prod-behind.txt')
    putProdIndex(null, [revision(MONTH_END, false), revision('2026-11-01')])
    putIndex()
    const r = daily({ PROD_BEHIND_FILE: behindFile })
    expect(r.status, r.stderr).toBe(0)
    expect(lines(behindFile)).toEqual([MONTH_END])
  })

  it('records nothing in PROD_BEHIND_FILE when prod holds every revision', () => {
    const behindFile = path.join(root, 'prod-behind.txt')
    putIndex()
    const r = daily({ PROD_BEHIND_FILE: behindFile })
    expect(r.status, r.stderr).toBe(0)
    expect(fs.existsSync(behindFile)).toBe(false)
  })

  it('an unreadable prod index only warns and stamps nothing', () => {
    putIndex()
    const r = daily({
      SHIM_FAIL_MATCH: `${PROD_BUCKET}/snapshots/${MONTH_END}/revisions/index\\.json`,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(/::warning::.*prod.*revisions\/index\.json.*#2475/)
    expect(stampCalls()).toEqual([])
    expect(manifestPaths()).not.toContain(INDEX)
  })

  it('stamps nothing, warning, when the prod bucket is not named', () => {
    putIndex()
    const r = daily({ GCS_BUCKET_PRODUCTION: '' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::warning::.*GCS_BUCKET_PRODUCTION.*#2475/)
    expect(stampCalls()).toEqual([])
    expect(manifestPaths()).not.toContain(INDEX)
  })

  it('a failed stamp-final only warns and uploads nothing', () => {
    putIndex()
    const r = daily({ STUB_STAMP_FINAL_FAIL: '.' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(/::warning::stamp-final failed.*#2475/)
    expect(stagedIndex().final).toBeNull()
    expect(manifestPaths()).not.toContain(INDEX)
  })

  it('takes the previous month end across a year end', () => {
    const december = JSON.stringify({
      schemaVersion: 1,
      monthEnd: '2026-12-31',
      dataMonth: '2026-12',
      revisions: [revision('2027-01-02')],
      final: null,
    })
    const decemberIndex = 'snapshots/2026-12-31/revisions/index.json'
    putObject(decemberIndex, december, true)
    putObject(decemberIndex, december, true, PROD_BUCKET)
    const r = daily({}, '2027-01-04')
    expect(r.status, r.stderr).toBe(0)
    expect(manifestPaths()).toContain(
      'snapshots/2026-12-31/revisions/index.json'
    )
  })

  it('a closing daily stamps nothing (the close is not over)', () => {
    putIndex()
    const r = daily({ STUB_REMAP: `2026-11-04=${MONTH_END}` }, '2026-11-04')
    expect(r.status, r.stderr).toBe(0)
    expect(stampCalls()).toEqual([])
    expect(stagedIndex().final).toBeNull()
  })

  it('a rebuild stamps nothing (daily only)', () => {
    putIndex()
    putRaw(DAILY)
    const r = run('rebuild', [DAILY])
    expect(r.status, r.stderr).toBe(0)
    expect(stampCalls()).toEqual([])
    expect(stagedIndex().final).toBeNull()
  })
})

/**
 * The offsite raw-csv copy (#3478): after the daily uploads raw-csv/<date>/
 * to staging, the date is copied to OFFSITE_RAW_CSV_BUCKET
 * (scripts/pipeline/offsite-raw-csv.sh). A failed copy is a warning and a
 * summary line; it never fails or blocks the daily.
 */
describe('process-dates.sh daily: the offsite raw-csv copy (#3478)', () => {
  const DATE = '2026-10-23'
  const OFFSITE = 'test-offsite'
  const env = {
    DISTRICTS: '61',
    BUILD_EDUCATION_ROLLUP: path.join(STUBS, 'build-education-rollup'),
    OFFSITE_RAW_CSV_BUCKET: OFFSITE,
  }
  const offsiteObjects = () => objectsUnder('', OFFSITE)
  beforeEach(() => {
    fs.mkdirSync(path.join(root, OFFSITE), { recursive: true })
  })

  it('copies the raw it uploaded to the offsite bucket, under the same key, after the staging upload', () => {
    const r = run('daily', [DATE], { ...env, SHIM_LOG: stubLog })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(offsiteObjects()).toEqual([
      `raw-csv/${DATE}/district-61/club-performance.csv`,
    ])
    const log = lines(stubLog)
    const upload = log.findIndex(l =>
      l.endsWith(` gs://${BUCKET}/raw-csv/${DATE}/`)
    )
    const copy = log.findIndex(l => l.includes(`gs://${OFFSITE}/raw-csv/`))
    expect(upload, log.join('\n')).toBeGreaterThanOrEqual(0)
    expect(copy).toBeGreaterThan(upload)
  })

  it('a failed offsite copy leaves the daily green, with a warning and a summary line', () => {
    const r = run('daily', [DATE], {
      ...env,
      SHIM_FAIL_MATCH: `gs://${OFFSITE}/`,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([
      'district-61/club-performance.csv',
    ])
    expect(r.stderr).toMatch(/::warning::.*offsite.*\(#3478\)/)
    expect(summaryText()).toContain(
      `- **Offsite raw-csv copy** (#3478): ⚠️ FAILED for raw-csv/${DATE}/`
    )
    expect(offsiteObjects()).toEqual([])
  })

  it('a stalled offsite copy is cut off and the daily stays green', () => {
    const started = Date.now()
    const r = run('daily', [DATE], {
      ...env,
      SHIM_SLEEP: '60',
      SHIM_SLEEP_MATCH: `^rsync .*gs://${OFFSITE}/`,
      OFFSITE_RAW_CSV_TIMEOUT: '1',
    })
    expect(Date.now() - started).toBeLessThan(30_000)
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(r.stderr).toMatch(/::warning::.*timed out after 1 s.*\(#3478\)/)
    expect(summaryText()).toContain(
      `- **Offsite raw-csv copy** (#3478): ⚠️ FAILED for raw-csv/${DATE}/`
    )
  }, 60_000)

  it('an offsite copy command that exits non-zero leaves the daily green (OFFSITE_RAW_CSV_COPY)', () => {
    // `false` stands in for a copy script that fails outright, so the
    // daily's own guard on the call (not the script's exit 0) is tested.
    const r = run('daily', [DATE], { ...env, OFFSITE_RAW_CSV_COPY: 'false' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(offsiteObjects()).toEqual([])
    expect(summaryText()).toContain('- **Identity histories**: built')
  })

  it('a missing offsite bucket leaves the daily green too', () => {
    fs.rmSync(path.join(root, OFFSITE), { recursive: true })
    const r = run('daily', [DATE], env)
    expect(r.status, r.stderr).toBe(0)
    expect(r.counts).toEqual({ succeeded: 1, refused: 0, failed: 0 })
    expect(summaryText()).toContain('⚠️ FAILED')
  })

  it('an empty OFFSITE_RAW_CSV_BUCKET skips the copy with a notice', () => {
    const r = run('daily', [DATE], { ...env, OFFSITE_RAW_CSV_BUCKET: '' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::notice::.*OFFSITE_RAW_CSV_BUCKET/)
    expect(offsiteObjects()).toEqual([])
  })

  it('rebuild and rescrape never touch the offsite bucket', () => {
    putRaw('2026-09-10')
    expect(run('rebuild', ['2026-09-10'], env).status).toBe(0)
    expect(
      run('rescrape', ['2026-09-11'], { ...env, DISTRICTS: '61' }).status
    ).toBe(0)
    expect(lines(shimLog).filter(l => l.includes(`gs://${OFFSITE}`))).toEqual(
      []
    )
    expect(offsiteObjects()).toEqual([])
  })
})

/**
 * A daily that fails after its guard keeps its raw (#3480). Toastmasters
 * does not keep past daily dashboards, so a day whose raw never reached
 * staging is gone for good. The raw goes up (and offsite) right after the
 * guard passes, before enrich, compute and validate; the date still fails
 * exactly as before, and none of its snapshot objects is uploaded.
 */
describe('process-dates.sh daily: the raw goes up before enrich, compute and validate (#3480)', () => {
  const DATE = '2026-10-23'
  const OFFSITE = 'test-offsite'
  const env = {
    DISTRICTS: '61',
    BUILD_EDUCATION_ROLLUP: path.join(STUBS, 'build-education-rollup'),
    OFFSITE_RAW_CSV_BUCKET: OFFSITE,
  }
  let results: string
  beforeEach(() => {
    results = path.join(tmp, 'date-results.jsonl')
    fs.mkdirSync(path.join(root, OFFSITE), { recursive: true })
  })
  const daily = (extra: Record<string, string> = {}) =>
    run('daily', [DATE], { ...env, DATE_RESULTS_FILE: results, ...extra })
  const manifestPaths = () =>
    lines(manifest).map(l => (JSON.parse(l) as { path: string }).path)

  for (const [name, failure] of [
    ['compute', { STUB_COMPUTE_FAIL: `^${DATE}$` }],
    ['validation', { STUB_VALIDATE_FAIL: `^${DATE}$` }],
    ['the Find-A-Club merge', { STUB_MERGE_FAIL: `^${DATE}$` }],
  ] as const) {
    it(`a failed ${name}: the raw lands in staging and offsite; the date still fails and publishes nothing`, () => {
      const r = daily({ ...failure })
      expect(r.status, r.stderr).toBe(0)
      expect(r.counts).toEqual({ succeeded: 0, refused: 0, failed: 1 })
      expect(lines(results).map(l => JSON.parse(l))).toEqual([
        { date: DATE, actual: DATE, outcome: 'failed' },
      ])
      expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([
        'district-61/club-performance.csv',
      ])
      expect(objectsUnder('', OFFSITE)).toEqual([
        `raw-csv/${DATE}/district-61/club-performance.csv`,
      ])
      // Nothing the promotion or the indexes read: no snapshot object.
      expect(objectsUnder('snapshots')).toEqual([])
      expect(manifestPaths().filter(p => p.startsWith('snapshots/'))).toEqual(
        []
      )
      expect(manifestPaths()).toContain(
        `raw-csv/${DATE}/district-61/club-performance.csv`
      )
      expect(lines(stubLog).some(l => l.startsWith('identity '))).toBe(false)
    })

    it(`a failed ${name}: the warning says the raw is stored, reused on a re-run, and how to re-fetch it`, () => {
      const r = daily({ ...failure })
      expect(r.stderr).toMatch(
        new RegExp(
          `::warning::.*raw-csv/${DATE}/ is stored in staging and offsite.*re-run reuses it.*If the raw itself is suspect, re-run this date with force=true\\.`
        )
      )
    })
  }

  it('prints no stored-raw hint for a date that published or was refused', () => {
    const hint = /If the raw itself is suspect/
    expect(daily().stderr).not.toMatch(hint)
    expect(daily({ STUB_GUARD_REFUSE: `^${DATE}$` }).stderr).not.toMatch(hint)
  })

  it('uploads the raw after the guard and before the FAC fetch and compute', () => {
    const r = daily({ SHIM_LOG: stubLog })
    expect(r.status, r.stderr).toBe(0)
    const log = lines(stubLog)
    const at = (re: RegExp) => {
      const i = log.findIndex(l => re.test(l))
      expect(i, `${re} not in\n${log.join('\n')}`).toBeGreaterThanOrEqual(0)
      return i
    }
    const order = [
      at(new RegExp(`^guard ${DATE}$`)),
      at(new RegExp(` gs://${BUCKET}/raw-csv/${DATE}/$`)),
      at(new RegExp(`gs://${OFFSITE}/raw-csv/`)),
      at(/^collector-cli fetch-find-a-club /),
      at(/^collector-cli compute-analytics /),
      at(new RegExp(` gs://${BUCKET}/snapshots/${DATE}/$`)),
    ]
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('uploads the raw once, and copies it offsite once, on a clean date', () => {
    const r = daily({ SHIM_LOG: stubLog })
    expect(r.status, r.stderr).toBe(0)
    const log = lines(stubLog)
    expect(
      log.filter(l => l.endsWith(` gs://${BUCKET}/raw-csv/${DATE}/`))
    ).toHaveLength(1)
    // One copy; the manifest step (#3080) only lists raw-csv/ offsite.
    expect(
      log.filter(
        l =>
          l.includes(`gs://${OFFSITE}/raw-csv/`) &&
          /^storage (rsync|cp) /.test(l)
      )
    ).toHaveLength(1)
  })

  it('a refused date still uploads no raw: the guard decides first', () => {
    const r = daily({ STUB_GUARD_REFUSE: `^${DATE}$` })
    expect(r.counts).toEqual({ succeeded: 0, refused: 1, failed: 0 })
    expect(objectsUnder(`raw-csv/${DATE}`)).toEqual([])
    expect(objectsUnder('', OFFSITE)).toEqual([])
  })

  it('a failed raw upload still aborts the run (exit 1), before any snapshot goes up', () => {
    const r = daily({ SHIM_FAIL_MATCH: ` gs://${BUCKET}/raw-csv/${DATE}/$` })
    expect(r.status).toBe(1)
    expect(objectsUnder('snapshots')).toEqual([])
  })
})

describe('process-dates.sh: every MODE case names every mode (R17, #2274 N2)', () => {
  const source = fs.readFileSync(SCRIPT, 'utf-8').split('\n')

  /** Labels of each `case "${MODE}" in` block: lines one level deeper. */
  function modeCases(): { line: number; labels: string[] }[] {
    const out: { line: number; labels: string[] }[] = []
    source.forEach((l, i) => {
      const m = /^(\s*)case "\$\{MODE\}" in\s*$/.exec(l)
      if (!m) return
      const indent = m[1]!.length
      const labels: string[] = []
      for (let j = i + 1; j < source.length; j++) {
        const line = source[j]!
        const lead = /^\s*/.exec(line)![0].length
        if (lead === indent && /^\s*esac\b/.test(line)) break
        if (lead !== indent + 2) continue
        const label = /^\s*([a-z*][a-z*| -]*)\)/.exec(line)
        if (label) labels.push(...label[1]!.split('|').map(s => s.trim()))
      }
      out.push({ line: i + 1, labels })
    })
    return out
  }

  it('finds the mode cases', () => {
    expect(modeCases().length).toBeGreaterThan(5)
  })

  it('the usage case accepts exactly the four modes', () => {
    const [usage] = modeCases()
    expect(usage!.labels.filter(l => l !== '*').sort()).toEqual([
      'daily',
      'rebuild',
      'rescrape',
      'rescrape-historical',
    ])
  })

  it('no case leaves a mode implicit, the 10b remove included', () => {
    const modes = ['daily', 'rebuild', 'rescrape', 'rescrape-historical']
    const gaps = modeCases()
      .map(c => ({
        line: c.line,
        missing: c.labels.includes('*')
          ? []
          : modes.filter(m => !c.labels.includes(m)),
      }))
      .filter(c => c.missing.length > 0)
    expect(gaps).toEqual([])
  })
})
