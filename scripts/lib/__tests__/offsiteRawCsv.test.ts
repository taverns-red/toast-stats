/**
 * #3478 — the daily raw CSVs get a copy outside the staging bucket.
 *
 * Toastmasters only serves today and the month-end closes, so a past daily
 * `raw-csv/<date>/` exists only in staging. The daily copies each date it
 * wrote into OFFSITE_RAW_CSV_BUCKET (named once, in
 * scripts/pipeline/raw-source-config.sh) under the same key, and a one-time
 * backfill copies the rest. The offsite bucket is append-only: nothing in
 * the pipeline overwrites or deletes there.
 *
 * #3080: after a date's copy, the daily checks every offsite object against
 * staging (size, md5, crc32c) and only then creates
 * `raw-csv-manifests/<date>.json` offsite, create only, as its last write
 * for that date. A partial or mismatched copy gets no manifest.
 *
 * Runs the REAL scripts against the gcloud shim (a temp directory standing in
 * for GCS).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseManifest, type ObjectMeta } from '../offsiteManifest.js'
import { runDrill, type DrillIo } from '../rawCsvRestoreDrill.js'
import { writeStubExecutable } from './stubExecutable.js'

const REPO = process.cwd()
const COPY = path.join(REPO, 'scripts/pipeline/offsite-raw-csv.sh')
const BACKFILL = path.join(REPO, 'scripts/pipeline/backfill-raw-csv-offsite.sh')
const CONFIG = path.join(REPO, 'scripts/pipeline/raw-source-config.sh')
const SHIM = path.join(
  REPO,
  'scripts/lib/__tests__/fixtures/gcloud-shim/gcloud'
)
const STAGING = 'test-staging'
const OFFSITE = 'test-offsite'

let tmp: string
let root: string
let shimLog: string
let summary: string

function run(
  script: string,
  args: string[],
  env: Record<string, string> = {}
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('bash', [script, ...args], {
    cwd: REPO,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GCLOUD: SHIM,
      SHIM_ROOT: root,
      SHIM_LOG: shimLog,
      GITHUB_STEP_SUMMARY: summary,
      OFFSITE_RAW_CSV_BUCKET: OFFSITE,
      // Listings carry generation, md5 and crc32c, as the real ones do.
      SHIM_GENERATIONS: '1',
      ...env,
    },
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

let seededGen = 1_700_000_000_000_000

/** An object with a generation in its shim metadata, as a real write has. */
function put(bucket: string, objectPath: string, content: string): void {
  const obj = path.join(root, bucket, objectPath)
  fs.mkdirSync(path.dirname(obj), { recursive: true })
  fs.writeFileSync(obj, content)
  const meta = path.join(root, '.meta', bucket, objectPath)
  fs.mkdirSync(path.dirname(meta), { recursive: true })
  fs.writeFileSync(meta, `generation=${++seededGen}\n`)
}

function putRaw(date: string, bucket = STAGING): void {
  put(bucket, `raw-csv/${date}/district-61/club-performance.csv`, 'Club\n')
  put(bucket, `raw-csv/${date}/all-districts.csv`, 'District\n')
  put(bucket, `raw-csv/${date}/metadata.json`, '{}\n')
}

function objects(bucket: string, prefix = ''): string[] {
  const dir = path.join(root, bucket, prefix)
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath, e.name)))
    .sort()
}

function read(bucket: string, objectPath: string): string {
  return fs.readFileSync(path.join(root, bucket, objectPath), 'utf-8')
}

function gcloudCalls(): string[] {
  return fs.existsSync(shimLog)
    ? fs.readFileSync(shimLog, 'utf-8').split('\n').filter(Boolean)
    : []
}

function summaryText(): string {
  return fs.existsSync(summary) ? fs.readFileSync(summary, 'utf-8') : ''
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'offsite-raw-csv-'))
  root = path.join(tmp, 'gcs')
  shimLog = path.join(tmp, 'gcloud.log')
  summary = path.join(tmp, 'summary.md')
  fs.mkdirSync(path.join(root, STAGING), { recursive: true })
  fs.mkdirSync(path.join(root, OFFSITE), { recursive: true })
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('the offsite bucket is named once (#3478)', () => {
  it('raw-source-config.sh defaults OFFSITE_RAW_CSV_BUCKET to toast-stats-raw-csv-offsite', () => {
    const env = { ...process.env }
    delete env.OFFSITE_RAW_CSV_BUCKET
    const r = spawnSync(
      'bash',
      ['-c', `source "${CONFIG}"; printf '%s' "\${OFFSITE_RAW_CSV_BUCKET}"`],
      { encoding: 'utf-8', env }
    )
    expect(r.stdout).toBe('toast-stats-raw-csv-offsite')
  })

  it('an explicitly empty OFFSITE_RAW_CSV_BUCKET stays empty (the off switch)', () => {
    const r = spawnSync(
      'bash',
      ['-c', `source "${CONFIG}"; printf '[%s]' "\${OFFSITE_RAW_CSV_BUCKET}"`],
      { encoding: 'utf-8', env: { ...process.env, OFFSITE_RAW_CSV_BUCKET: '' } }
    )
    expect(r.stdout).toBe('[]')
  })
})

describe('offsite-raw-csv.sh: the daily copy (#3478)', () => {
  it('copies the date it is given under the same key', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv')).toEqual([
      '2026-12-05/all-districts.csv',
      '2026-12-05/district-61/club-performance.csv',
      '2026-12-05/metadata.json',
    ])
    expect(summaryText()).toContain(
      `- **Offsite raw-csv copy** (#3478): raw-csv/2026-12-05/ copied to gs://${OFFSITE}`
    )
  })

  it('copies only the dates it is given, never the whole prefix', () => {
    putRaw('2026-12-04')
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv')).toEqual([
      '2026-12-05/all-districts.csv',
      '2026-12-05/district-61/club-performance.csv',
      '2026-12-05/metadata.json',
    ])
    for (const call of gcloudCalls()) {
      expect(call).not.toMatch(new RegExp(`gs://${STAGING}/raw-csv/?( |$)`))
    }
  })

  it('never overwrites or deletes what the offsite bucket already holds', () => {
    putRaw('2026-12-05')
    put(OFFSITE, 'raw-csv/2026-12-05/metadata.json', 'first copy\n')
    put(OFFSITE, 'raw-csv/2026-12-05/only-offsite.csv', 'kept\n')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(read(OFFSITE, 'raw-csv/2026-12-05/metadata.json')).toBe(
      'first copy\n'
    )
    expect(read(OFFSITE, 'raw-csv/2026-12-05/only-offsite.csv')).toBe('kept\n')
    expect(objects(OFFSITE, 'raw-csv/2026-12-05')).toContain(
      'district-61/club-performance.csv'
    )
    for (const call of gcloudCalls()) {
      expect(call).not.toMatch(/^storage rm |--delete-unmatched/)
    }
  })

  it('a failed copy is a warning and a summary line, never a failed exit', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_FAIL_MATCH: `gs://${OFFSITE}/`,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(
      /::warning::.*raw-csv\/2026-12-05\/.*offsite.*\(#3478\)/
    )
    expect(summaryText()).toContain(
      '- **Offsite raw-csv copy** (#3478): ⚠️ FAILED for raw-csv/2026-12-05/'
    )
    expect(objects(OFFSITE)).toEqual([])
  })

  it('a stalled copy is cut off at OFFSITE_RAW_CSV_TIMEOUT: a warning, never a failed exit', () => {
    putRaw('2026-12-05')
    const started = Date.now()
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_SLEEP: '30',
      SHIM_SLEEP_MATCH: '^rsync ',
      OFFSITE_RAW_CSV_TIMEOUT: '1',
    })
    expect(Date.now() - started).toBeLessThan(15_000)
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(
      /::warning::.*raw-csv\/2026-12-05\/.*timed out after 1 s.*\(#3478\)/
    )
    expect(summaryText()).toContain(
      '- **Offsite raw-csv copy** (#3478): ⚠️ FAILED for raw-csv/2026-12-05/'
    )
  }, 30_000)

  it('the copy timeout defaults to 300 s', () => {
    expect(fs.readFileSync(COPY, 'utf-8')).toMatch(
      /OFFSITE_RAW_CSV_TIMEOUT:-300\b/
    )
  })

  it('a bad OFFSITE_RAW_CSV_TIMEOUT is a usage error (exit 2), with no call', () => {
    putRaw('2026-12-05')
    for (const t of ['0', 'abc', '-5']) {
      expect(
        run(COPY, [STAGING, '2026-12-05'], { OFFSITE_RAW_CSV_TIMEOUT: t })
          .status
      ).toBe(2)
    }
    expect(gcloudCalls()).toEqual([])
  })

  it('a missing offsite bucket is a warning too, never a failed exit', () => {
    putRaw('2026-12-05')
    fs.rmSync(path.join(root, OFFSITE), { recursive: true })
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('::warning::')
    expect(summaryText()).toContain('⚠️ FAILED for raw-csv/2026-12-05/')
  })

  it('one failed date does not stop the next', () => {
    putRaw('2026-12-05')
    // 2026-12-04 has no raw in staging: its copy fails.
    const r = run(COPY, [STAGING, '2026-12-04', '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(summaryText()).toContain('⚠️ FAILED for raw-csv/2026-12-04/')
    expect(objects(OFFSITE, 'raw-csv/2026-12-05')).toHaveLength(3)
  })

  it('an empty OFFSITE_RAW_CSV_BUCKET skips with a notice and calls nothing', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      OFFSITE_RAW_CSV_BUCKET: '',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::notice::.*OFFSITE_RAW_CSV_BUCKET/)
    expect(summaryText()).toContain(
      '- **Offsite raw-csv copy** (#3478): skipped, OFFSITE_RAW_CSV_BUCKET is empty'
    )
    expect(gcloudCalls()).toEqual([])
  })

  it('refuses to copy a bucket onto itself (a warning, no call)', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      OFFSITE_RAW_CSV_BUCKET: STAGING,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('::warning::')
    expect(gcloudCalls()).toEqual([])
  })

  it('a bad date or missing bucket is a usage error (exit 2), with no call', () => {
    expect(run(COPY, []).status).toBe(2)
    expect(run(COPY, [STAGING, '2026-12-5']).status).toBe(2)
    expect(gcloudCalls()).toEqual([])
  })

  it('prints nothing on stdout (R4)', () => {
    putRaw('2026-12-05')
    expect(run(COPY, [STAGING, '2026-12-05']).stdout).toBe('')
  })
})

describe('offsite-raw-csv.sh: the verified manifest (#3080)', () => {
  const MANIFEST = 'raw-csv-manifests/2026-12-05.json'

  interface Listed {
    name: string
    size: number
    generation: string
    md5_hash: string
    crc32c_hash: string
  }
  /** What the shim lists for a prefix, as the real `objects list` does. */
  function listed(bucket: string, prefix: string): Map<string, Listed> {
    const r = spawnSync(
      SHIM,
      [
        'storage',
        'objects',
        'list',
        `gs://${bucket}/${prefix}**`,
        '--format=json',
      ],
      {
        encoding: 'utf-8',
        env: { ...process.env, SHIM_ROOT: root, SHIM_GENERATIONS: '1' },
      }
    )
    const rows = JSON.parse(r.stdout) as Listed[]
    return new Map(rows.map(o => [o.name.slice(prefix.length), o]))
  }
  const manifest = () =>
    JSON.parse(read(OFFSITE, MANIFEST)) as {
      version: number
      date: string
      sourceBucket: string
      offsiteBucket: string
      prefix: string
      createdAt: string
      objectCount: number
      totalBytes: number
      objects: Array<Record<string, string>>
    }

  it('writes raw-csv-manifests/<date>.json after a verified copy, with every object pinned', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual(['2026-12-05.json'])
    const m = manifest()
    const src = listed(STAGING, 'raw-csv/2026-12-05/')
    const off = listed(OFFSITE, 'raw-csv/2026-12-05/')
    expect(m).toMatchObject({
      version: 1,
      date: '2026-12-05',
      sourceBucket: STAGING,
      offsiteBucket: OFFSITE,
      prefix: 'raw-csv/2026-12-05/',
      objectCount: 3,
      totalBytes: [...src.values()].reduce((n, o) => n + o.size, 0),
    })
    expect(m.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
    expect(m.objects.map(o => o.name)).toEqual([
      'all-districts.csv',
      'district-61/club-performance.csv',
      'metadata.json',
    ])
    for (const e of m.objects) {
      const s = src.get(e.name!)!
      const o = off.get(e.name!)!
      expect(e).toEqual({
        name: e.name,
        size: String(s.size),
        md5Hash: s.md5_hash,
        crc32c: s.crc32c_hash,
        sourceGeneration: s.generation,
        offsiteGeneration: o.generation,
      })
      expect(o.md5_hash).toBe(s.md5_hash)
    }
    expect(summaryText()).toContain(
      `- **Offsite raw-csv manifest** (#3080): raw-csv/2026-12-05/ verified (3 objects), raw-csv-manifests/2026-12-05.json written`
    )
  })

  it('creates the manifest only (--no-clobber, so ifGenerationMatch=0) and as the last call for the date', () => {
    putRaw('2026-12-05')
    run(COPY, [STAGING, '2026-12-05'])
    const calls = gcloudCalls()
    const writes = calls.filter(
      c => c.includes(MANIFEST) && /^storage cp /.test(c)
    )
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatch(/--no-clobber/)
    const at = calls.indexOf(writes[0]!)
    expect(at).toBe(calls.length - 1)
    const rsyncAt = calls.findIndex(c => /^storage rsync /.test(c))
    const listAts = calls
      .map((c, i) =>
        /^storage objects list .*raw-csv\/2026-12-05\//.test(c) ? i : -1
      )
      .filter(i => i >= 0)
    expect(listAts).toHaveLength(2)
    for (const i of [rsyncAt, ...listAts]) expect(i).toBeLessThan(at)
  })

  it('writes a manifest the restore drill reads (parseManifest)', () => {
    putRaw('2026-12-05')
    run(COPY, [STAGING, '2026-12-05'])
    expect(parseManifest(read(OFFSITE, MANIFEST), '2026-12-05')).toMatchObject({
      ok: true,
    })
  })

  it('keeps an existing manifest as it is and says so', () => {
    putRaw('2026-12-05')
    put(OFFSITE, MANIFEST, '{"first":true}\n')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(read(OFFSITE, MANIFEST)).toBe('{"first":true}\n')
    expect(gcloudCalls().some(c => /^storage cp /.test(c))).toBe(false)
    expect(summaryText()).toContain(
      '- **Offsite raw-csv manifest** (#3080): raw-csv-manifests/2026-12-05.json already there'
    )
  })

  it('a partial copy gets no manifest: a warning with a count, never a failed exit', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_COPY_SKIP: '^metadata\\.json$',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(r.stderr).toMatch(
      /::warning::.*raw-csv\/2026-12-05\/.*not verified \(missing: 1\).*no manifest.*\(#3080\)/
    )
    expect(summaryText()).toContain(
      '- **Offsite raw-csv manifest** (#3080): ⚠️ NOT WRITTEN for raw-csv/2026-12-05/ (missing: 1)'
    )
  })

  it('an offsite object whose bytes differ from staging gets no manifest', () => {
    putRaw('2026-12-05')
    put(OFFSITE, 'raw-csv/2026-12-05/metadata.json', '{"older":1}\n')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (mismatched: 1)'
    )
  })

  it('an offsite object staging does not have gets no manifest', () => {
    putRaw('2026-12-05')
    put(OFFSITE, 'raw-csv/2026-12-05/stray.csv', 'x\n')
    const r = run(COPY, [STAGING, '2026-12-05'])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (extra: 1)'
    )
  })

  it('a listing without hashes or generations gets no manifest', () => {
    putRaw('2026-12-05')
    // No generation anywhere: the shim then lists no generation or hashes.
    fs.rmSync(path.join(root, '.meta'), { recursive: true, force: true })
    const r = run(COPY, [STAGING, '2026-12-05'], { SHIM_GENERATIONS: '0' })
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (no-hash: '
    )
  })

  it('a failed listing gets no manifest', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_FAIL_MATCH: '^objects list ',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (list-failed)'
    )
  })

  it('a failed copy writes no manifest and lists nothing', () => {
    putRaw('2026-12-05')
    run(COPY, [STAGING, '2026-12-05'], { SHIM_FAIL_MATCH: '^rsync ' })
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(gcloudCalls().some(c => /objects list/.test(c))).toBe(false)
  })

  it('a failed manifest upload is a warning, never a failed exit', () => {
    putRaw('2026-12-05')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_FAIL_MATCH: '^cp ',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (upload-failed)'
    )
  })

  it('a hung manifest step stops at OFFSITE_MANIFEST_BUDGET for the date, keeps the copy, and exits 0', () => {
    putRaw('2026-12-05')
    const started = Date.now()
    const r = run(COPY, [STAGING, '2026-12-05'], {
      // Every manifest call hangs; the copy itself does not.
      SHIM_SLEEP: '30',
      SHIM_SLEEP_MATCH: '^(objects|cp) ',
      OFFSITE_MANIFEST_BUDGET: '2',
    })
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv/2026-12-05')).toHaveLength(3)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (timed-out)'
    )
  }, 30_000)

  it('a hang after the existence check is cut off by the same budget', () => {
    putRaw('2026-12-05')
    const started = Date.now()
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_SLEEP: '30',
      SHIM_SLEEP_MATCH: '^objects list gs://[^ ]*/raw-csv/',
      OFFSITE_MANIFEST_BUDGET: '2',
    })
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(r.status, r.stderr).toBe(0)
    expect(summaryText()).toContain(
      'NOT WRITTEN for raw-csv/2026-12-05/ (timed-out)'
    )
  }, 30_000)

  it('a manifest another run created after the check is reported as already there, not written', () => {
    putRaw('2026-12-05')
    put(OFFSITE, MANIFEST, '{"other":1}\n')
    const r = run(COPY, [STAGING, '2026-12-05'], {
      SHIM_LIST_EMPTY_MATCH: 'raw-csv-manifests/',
    })
    expect(r.status, r.stderr).toBe(0)
    expect(read(OFFSITE, MANIFEST)).toBe('{"other":1}\n')
    expect(summaryText()).toContain(
      '- **Offsite raw-csv manifest** (#3080): raw-csv-manifests/2026-12-05.json already there (created by another run during this one)'
    )
    expect(summaryText()).not.toContain('json written')
  })

  it('offsite-manifest.jq refuses a listing with two versions of one object', () => {
    const tmpJ = path.join(tmp, 'versions')
    fs.mkdirSync(tmpJ)
    const o = {
      name: 'raw-csv/2026-12-05/a.csv',
      size: 1,
      generation: '1',
      md5_hash: 'm',
      crc32c_hash: 'c',
    }
    fs.writeFileSync(path.join(tmpJ, 's.json'), JSON.stringify([o]))
    fs.writeFileSync(
      path.join(tmpJ, 'o.json'),
      JSON.stringify([o, { ...o, generation: '2' }])
    )
    const r = spawnSync(
      'jq',
      [
        '-n',
        '--slurpfile',
        's',
        path.join(tmpJ, 's.json'),
        '--slurpfile',
        'o',
        path.join(tmpJ, 'o.json'),
        '--arg',
        'd',
        '2026-12-05',
        '--arg',
        'src',
        STAGING,
        '--arg',
        'off',
        OFFSITE,
        '--arg',
        'now',
        '2026-12-05T10:00:00Z',
        '-f',
        path.join(REPO, 'scripts/pipeline/offsite-manifest.jq'),
      ],
      { encoding: 'utf-8' }
    )
    expect(JSON.parse(r.stdout)).toEqual({ error: 'versioned', count: 1 })
  })

  describe('a rerun rewrote staging metadata.json, only its timestamp (#3538)', () => {
    // The offsite bucket is append-only, so a hand rerun's newer
    // metadata.json can't replace the copy already there. The collector
    // writes it as JSON.stringify(metadata, null, 2), with no final newline
    // (CollectorOrchestrator.ts), so the top-level timestamp is one line.
    const META = 'raw-csv/2026-12-05/metadata.json'
    const BODY = '  "count": 7,\n  "dates": {\n    "a": 1\n  }'
    const doc = (ts: string, body = BODY) =>
      `{\n  "date": "2026-12-05",\n  "timestamp": ${ts},\n${body}\n}`
    const OLD = doc('1765000000000')
    const NEW = doc('1765000099999')

    /** Staging holds `stg` as metadata.json; offsite already holds `off`. */
    function rerun(off: string, stg: string): void {
      putRaw('2026-12-05')
      put(STAGING, META, stg)
      put(OFFSITE, META, off)
    }

    /** Neither file's content reaches stdout, a log or the summary. */
    function noLeak(r: { stdout: string; stderr: string }): void {
      for (const out of [r.stdout, r.stderr, summaryText()]) {
        expect(out).not.toContain('1765000')
        expect(out).not.toContain('count')
        expect(out).not.toContain('dates')
      }
    }

    function noManifest(
      r: { status: number | null; stdout: string; stderr: string },
      reason: string
    ): void {
      expect(r.status, r.stderr).toBe(0)
      expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([])
      expect(summaryText()).toContain(
        `NOT WRITTEN for raw-csv/2026-12-05/ (${reason})`
      )
      noLeak(r)
    }

    function noManifestFor(off: string, stg: string, count = 1): void {
      rerun(off, stg)
      noManifest(run(COPY, [STAGING, '2026-12-05']), `mismatched: ${count}`)
    }

    /** Same size, so the check under test is not the size check. */
    function sameSizeNoManifest(off: string, stg: string): void {
      expect(stg.length).toBe(off.length)
      noManifestFor(off, stg)
    }

    /**
     * An executable for SHIM_BEFORE_CAT: before the first read of staging
     * metadata.json it replaces the bytes with `bytes`, and, when
     * `newGeneration`, gives the object a new generation as a real write
     * would. A write that lands between the listing and the read.
     */
    function rewriteBeforeRead(bytes: string, newGeneration: boolean): string {
      const hook = path.join(tmp, 'before-cat.sh')
      const src = path.join(tmp, 'rewrite.json')
      fs.writeFileSync(src, bytes)
      const obj = path.join(root, STAGING, META)
      const meta = path.join(root, '.meta', STAGING, META)
      const mark = path.join(tmp, 'rewritten')
      writeStubExecutable(
        hook,
        [
          `[ "$1" = "gs://${STAGING}/${META}" ] || exit 0`,
          `[ -e "${mark}" ] && exit 0`,
          `: >"${mark}"`,
          `cp "${src}" "${obj}"`,
          newGeneration
            ? `printf 'generation=%s\\n' 1799999999999999 >"${meta}"`
            : ':',
          '',
        ].join('\n'),
        '#!/usr/bin/env bash'
      )
      return hook
    }

    it('writes the manifest, pinning the offsite copy, with a toleratedDrift note', () => {
      expect(OLD.length).toBe(NEW.length)
      rerun(OLD, NEW)
      const r = run(COPY, [STAGING, '2026-12-05'])
      expect(r.status, r.stderr).toBe(0)
      expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual(['2026-12-05.json'])
      const m = manifest() as ReturnType<typeof manifest> & {
        toleratedDrift?: unknown
      }
      const src = listed(STAGING, 'raw-csv/2026-12-05/')
      const off = listed(OFFSITE, 'raw-csv/2026-12-05/')
      const s = src.get('metadata.json')!
      const o = off.get('metadata.json')!
      expect(s.md5_hash).not.toBe(o.md5_hash)
      expect(m.objects.find(e => e.name === 'metadata.json')).toEqual({
        name: 'metadata.json',
        size: String(o.size),
        md5Hash: o.md5_hash,
        crc32c: o.crc32c_hash,
        sourceGeneration: s.generation,
        offsiteGeneration: o.generation,
      })
      expect(m.toleratedDrift).toEqual({
        object: META,
        field: 'timestamp',
        stagingMd5: s.md5_hash,
        stagingGeneration: s.generation,
      })
      expect(parseManifest(read(OFFSITE, MANIFEST), '2026-12-05').ok).toBe(true)
      expect(summaryText()).toContain(
        'raw-csv/2026-12-05/ verified (3 objects), raw-csv-manifests/2026-12-05.json written'
      )
      noLeak(r)
    })

    it('reads each copy at the generation its listing gave', () => {
      rerun(OLD, NEW)
      run(COPY, [STAGING, '2026-12-05'])
      const s = listed(STAGING, 'raw-csv/2026-12-05/').get('metadata.json')!
      const o = listed(OFFSITE, 'raw-csv/2026-12-05/').get('metadata.json')!
      const cats = gcloudCalls().filter(c => /^storage cat /.test(c))
      expect(cats).toEqual([
        `storage cat gs://${STAGING}/${META}#${s.generation}`,
        `storage cat gs://${OFFSITE}/${META}#${o.generation}`,
      ])
    })

    it('reads the two metadata.json objects only when their md5 differs', () => {
      putRaw('2026-12-05')
      run(COPY, [STAGING, '2026-12-05'])
      expect(gcloudCalls().some(c => /^storage cat /.test(c))).toBe(false)
      expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual(['2026-12-05.json'])
      expect(manifest()).not.toHaveProperty('toleratedDrift')
    })

    it('another top-level key differs: no manifest', () => {
      sameSizeNoManifest(
        OLD,
        doc('1765000099999', BODY.replace('"count": 7', '"count": 8'))
      )
    })

    it('a nested timestamp differs: no manifest', () => {
      const nested = (ts: string) =>
        doc(ts, `  "run": {\n    "timestamp": ${ts}\n  }`)
      sameSizeNoManifest(nested('1765000000000'), nested('1765000099999'))
    })

    it('the size differs, even when only the timestamp does: no manifest', () => {
      noManifestFor(OLD, doc('176500009999'))
    })

    it('staging metadata.json is not JSON: no manifest', () => {
      sameSizeNoManifest(OLD, NEW.replace('"a": 1', '"a": ,'))
    })

    it('offsite metadata.json is not JSON: no manifest', () => {
      sameSizeNoManifest(OLD.replace('"a": 1', '"a": ,'), NEW)
    })

    it('a duplicate key that parses to the same value: no manifest', () => {
      const dup = (first: string) =>
        BODY.replace('"count": 7,', `"count": ${first},\n  "count": 7,`)
      sameSizeNoManifest(
        doc('1765000000000', dup('7')),
        doc('1765000099999', dup('8'))
      )
    })

    it('the same keys in another order: no manifest', () => {
      sameSizeNoManifest(
        OLD,
        doc('1765000099999', '  "dates": {\n    "a": 1\n  },\n  "count": 7')
      )
    })

    it('a whitespace change: no manifest', () => {
      // One more space, one fewer timestamp digit: the same size.
      sameSizeNoManifest(
        OLD,
        doc('176500009999', BODY.replace('"count": 7', '"count":  7'))
      )
    })

    it('1.0 where the offsite copy has 1: no manifest', () => {
      // Two more characters, two fewer timestamp digits: the same size.
      sameSizeNoManifest(
        OLD,
        doc('17650000999', BODY.replace('"a": 1', '"a": 1.0'))
      )
    })

    it('a timestamp on the staging side only: no manifest', () => {
      const line = '  "timestamp": 1765000000000,'
      sameSizeNoManifest(OLD.replace(line, ' '.repeat(line.length)), NEW)
    })

    it('a timestamp on the offsite side only: no manifest', () => {
      const line = '  "timestamp": 1765000099999,'
      sameSizeNoManifest(OLD, NEW.replace(line, ' '.repeat(line.length)))
    })

    it('a CSV differs as well: no manifest', () => {
      rerun(OLD, NEW)
      put(OFFSITE, 'raw-csv/2026-12-05/all-districts.csv', 'Distric!\n')
      noManifest(run(COPY, [STAGING, '2026-12-05']), 'mismatched: 2')
    })

    it('a metadata.json below the date folder gets no tolerance', () => {
      putRaw('2026-12-05')
      put(STAGING, 'raw-csv/2026-12-05/district-61/metadata.json', NEW)
      put(OFFSITE, 'raw-csv/2026-12-05/district-61/metadata.json', OLD)
      noManifest(run(COPY, [STAGING, '2026-12-05']), 'mismatched: 1')
    })

    it('staging rewritten after the listing: the pinned read fails, no manifest', () => {
      // Listed: another key differs. Read unpinned after the rewrite, it
      // would differ only in its timestamp.
      rerun(OLD, doc('1765000099999', BODY.replace('"count": 7', '"count": 8')))
      const r = run(COPY, [STAGING, '2026-12-05'], {
        SHIM_BEFORE_CAT: rewriteBeforeRead(NEW, true),
      })
      noManifest(r, 'read-failed')
    })

    it('bytes read that do not match the listed md5: no manifest', () => {
      rerun(OLD, doc('1765000099999', BODY.replace('"count": 7', '"count": 8')))
      const r = run(COPY, [STAGING, '2026-12-05'], {
        SHIM_BEFORE_CAT: rewriteBeforeRead(NEW, false),
      })
      noManifest(r, 'read-failed')
    })

    it('a failed metadata.json read gets no manifest', () => {
      rerun(OLD, NEW)
      const r = run(COPY, [STAGING, '2026-12-05'], {
        SHIM_FAIL_MATCH: '^cat ',
      })
      noManifest(r, 'read-failed')
    })

    it('the metadata.json reads share the date budget', () => {
      rerun(OLD, NEW)
      const started = Date.now()
      const r = run(COPY, [STAGING, '2026-12-05'], {
        SHIM_SLEEP: '30',
        SHIM_SLEEP_MATCH: '^cat ',
        OFFSITE_MANIFEST_BUDGET: '2',
      })
      expect(Date.now() - started).toBeLessThan(10_000)
      noManifest(r, 'timed-out')
    }, 30_000)

    /** The restore drill over the shim's offsite bucket. */
    function drillIo(): DrillIo {
      const p = 'raw-csv/2026-12-05/'
      const meta = (): ObjectMeta[] =>
        [...listed(OFFSITE, p).values()].map(o => ({
          name: o.name,
          generation: o.generation,
          size: String(o.size),
          md5Hash: o.md5_hash,
          crc32c: o.crc32c_hash,
        }))
      return {
        listManifestDates: async () => ['2026-12-05'],
        listSourceDates: async () => ['2026-12-05'],
        readManifest: async () => Buffer.from(read(OFFSITE, MANIFEST)),
        listOffsite: async () => meta(),
        restore: async (name, generation, target) => {
          const o = meta().find(m => m.name === name)!
          expect(generation).toBe(o.generation)
          return { ...o, name: target }
        },
        remove: async () => {},
        listDrill: async () => [],
      }
    }
    const drill = (io: DrillIo) =>
      runDrill(io, {
        runId: '1',
        olderDates: 0,
        today: '2026-12-05',
        clock: () => 0,
        log: () => {},
      })

    it('the restore drill passes for a tolerated date', async () => {
      rerun(OLD, NEW)
      run(COPY, [STAGING, '2026-12-05'])
      const r = await drill(drillIo())
      expect(r.summary.passed).toBe(true)
      expect(r.rows[0]).toMatchObject({ md5Matched: 3, mismatched: 0 })
    })

    it('the restore drill fails if offsite metadata.json drifts from the manifest', async () => {
      rerun(OLD, NEW)
      run(COPY, [STAGING, '2026-12-05'])
      // A later write offsite (which IAM forbids) would show as drift.
      put(OFFSITE, META, NEW)
      const r = await drill(drillIo())
      expect(r.summary.passed).toBe(false)
      expect(r.rows[0]).toMatchObject({ reason: 'mismatch', mismatched: 1 })
    })
  })

  it('the manifest budget defaults to 90 s', () => {
    expect(
      fs.readFileSync(
        path.join(REPO, 'scripts/pipeline/offsite-manifest.sh'),
        'utf-8'
      )
    ).toMatch(/OFFSITE_MANIFEST_BUDGET:-90\b/)
  })

  it('a bad OFFSITE_MANIFEST_BUDGET is a usage error (exit 2), with no call', () => {
    putRaw('2026-12-05')
    for (const b of ['0', 'abc', '-5']) {
      expect(
        run(COPY, [STAGING, '2026-12-05'], { OFFSITE_MANIFEST_BUDGET: b })
          .status
      ).toBe(2)
    }
    expect(gcloudCalls()).toEqual([])
  })

  it('still prints nothing on stdout (R4)', () => {
    putRaw('2026-12-05')
    expect(run(COPY, [STAGING, '2026-12-05']).stdout).toBe('')
  })
})

describe('backfill-raw-csv-offsite.sh: the one-time backfill (#3478)', () => {
  it('--dry-run writes nothing to the offsite bucket', () => {
    putRaw('2026-11-30')
    putRaw('2026-12-05')
    const r = run(BACKFILL, ['--dry-run', STAGING])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE)).toEqual([])
    expect(r.stderr).toContain('dry run')
  })

  it('copies every staging raw-csv object and checks the counts match', () => {
    putRaw('2026-11-30')
    putRaw('2026-12-05')
    put(STAGING, 'snapshots/2026-12-05/district_61.json', '{}')
    const r = run(BACKFILL, [STAGING])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv')).toEqual(objects(STAGING, 'raw-csv'))
    expect(r.stderr).toMatch(/staging raw-csv objects: 6/)
    expect(r.stderr).toMatch(
      /staging raw-csv objects present offsite \(names checked, not bytes\): 6 of 6/
    )
  })

  it('an object missing offsite after the copy fails the backfill (exit 1)', () => {
    putRaw('2026-11-30')
    putRaw('2026-12-05')
    const r = run(BACKFILL, [STAGING], {
      SHIM_COPY_SKIP: '^2026-12-05/metadata\\.json$',
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(
      /present offsite \(names checked, not bytes\): 5 of 6/
    )
    expect(r.stderr).toMatch(
      /::error::.*1 staging raw-csv object\(s\) .*not in/
    )
  })

  it('a listing that fails after the copy fails the backfill (exit 1)', () => {
    putRaw('2026-12-05')
    const r = run(BACKFILL, [STAGING], { SHIM_FAIL_MATCH: '^ls ' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/::error::.*could not list/)
    expect(objects(OFFSITE, 'raw-csv/2026-12-05')).toHaveLength(3)
  })

  it('keeps what the offsite bucket already holds (no overwrite, no delete)', () => {
    putRaw('2026-12-05')
    put(OFFSITE, 'raw-csv/2026-12-05/metadata.json', 'first copy\n')
    put(OFFSITE, 'raw-csv/2020-01-01/gone-from-staging.csv', 'kept\n')
    const r = run(BACKFILL, [STAGING])
    // The kept older copy differs from staging, so the date cannot get a
    // manifest (#3080) and the backfill says so; nothing is overwritten.
    expect(r.status, r.stderr).toBe(1)
    expect(read(OFFSITE, 'raw-csv/2026-12-05/metadata.json')).toBe(
      'first copy\n'
    )
    expect(read(OFFSITE, 'raw-csv/2020-01-01/gone-from-staging.csv')).toBe(
      'kept\n'
    )
    for (const call of gcloudCalls()) {
      expect(call).not.toMatch(/^storage rm |--delete-unmatched/)
    }
  })

  it('a failed copy fails the backfill: an operator run must be loud', () => {
    putRaw('2026-12-05')
    const r = run(BACKFILL, [STAGING], { SHIM_FAIL_MATCH: '^rsync ' })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('::error::')
  })

  it('an empty OFFSITE_RAW_CSV_BUCKET skips with a notice and calls nothing', () => {
    putRaw('2026-12-05')
    const r = run(BACKFILL, [STAGING], { OFFSITE_RAW_CSV_BUCKET: '' })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toMatch(/::notice::.*OFFSITE_RAW_CSV_BUCKET/)
    expect(gcloudCalls()).toEqual([])
  })

  it('needs the source bucket (exit 2)', () => {
    expect(run(BACKFILL, []).status).toBe(2)
    expect(run(BACKFILL, ['--dry-run']).status).toBe(2)
  })
})

describe('backfill-raw-csv-offsite.sh: manifests for the dates it copies (#3080)', () => {
  it('writes a verified manifest for every staging date, through offsite-manifest.sh', () => {
    putRaw('2026-11-30')
    putRaw('2026-12-05')
    const r = run(BACKFILL, [STAGING])
    expect(r.status, r.stderr).toBe(0)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual([
      '2026-11-30.json',
      '2026-12-05.json',
    ])
    expect(
      parseManifest(
        read(OFFSITE, 'raw-csv-manifests/2026-12-05.json'),
        '2026-12-05'
      )
    ).toMatchObject({ ok: true })
    expect(r.stderr).toMatch(
      /manifests: 2 written, 0 already there, 0 not written/
    )
    // Create only, the same call the daily makes.
    const cps = gcloudCalls().filter(c => /^storage cp /.test(c))
    expect(cps).toHaveLength(2)
    for (const c of cps) expect(c).toContain('--no-clobber')
  })

  it('keeps a manifest that is already there and counts it', () => {
    putRaw('2026-11-30')
    putRaw('2026-12-05')
    put(OFFSITE, 'raw-csv-manifests/2026-11-30.json', '{"kept":1}\n')
    const r = run(BACKFILL, [STAGING])
    expect(r.status, r.stderr).toBe(0)
    expect(read(OFFSITE, 'raw-csv-manifests/2026-11-30.json')).toBe(
      '{"kept":1}\n'
    )
    expect(r.stderr).toMatch(
      /manifests: 1 written, 1 already there, 0 not written/
    )
  })

  it('a date that does not verify fails the backfill and gets no manifest; the others still do', () => {
    putRaw('2026-11-30')
    putRaw('2026-12-05')
    put(OFFSITE, 'raw-csv/2026-12-05/metadata.json', 'first copy\n')
    const r = run(BACKFILL, [STAGING])
    expect(r.status).toBe(1)
    expect(objects(OFFSITE, 'raw-csv-manifests')).toEqual(['2026-11-30.json'])
    expect(r.stderr).toMatch(
      /manifests: 1 written, 0 already there, 1 not written/
    )
    expect(r.stderr).toMatch(/::error::.*1 date\(s\) .*no manifest/)
  })

  it('--dry-run makes no manifest call', () => {
    putRaw('2026-12-05')
    const r = run(BACKFILL, ['--dry-run', STAGING])
    expect(r.status, r.stderr).toBe(0)
    expect(
      gcloudCalls().filter(c => /objects list|^storage cp /.test(c))
    ).toEqual([])
  })

  it('still prints nothing on stdout (R4)', () => {
    putRaw('2026-12-05')
    expect(run(BACKFILL, [STAGING]).stdout).toBe('')
  })
})

/**
 * The offsite bucket is append-only. Nothing in the repo removes from it or
 * overwrites in it: prune, rescrape and rebuild delete only in staging.
 *
 * This is a tripwire, not the enforcement. IAM is the real enforcement: the
 * pipeline's identity gets object create and view on the bucket, and no
 * delete (so no overwrite either). The scan is line-based (backslash
 * continuations joined, comments dropped), so a call that hides the bucket
 * behind another variable name can slip past it.
 */
describe('nothing deletes or overwrites in the offsite bucket (#3478)', () => {
  const NAMES_OFFSITE = /OFFSITE_RAW_CSV_BUCKET|OFFSITE_BUCKET|raw-csv-offsite/
  const REMOVES =
    /(^|[\s"'`(;|&])rm\s|gsutil\s+rm|objects\s+delete|buckets\s+delete|delete-unmatched|gcs-remove/
  const COPIES = /(^|[\s"'`(])(cp|rsync)(\s|$)/

  function walk(dir: string, keep: RegExp): string[] {
    const out: string[] = []
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === '__tests__') continue
      const p = path.join(dir, e.name)
      if (e.isDirectory()) out.push(...walk(p, keep))
      else if (keep.test(e.name)) out.push(p)
    }
    return out
  }

  /** Every code line naming the offsite bucket, as `file:line: text`. */
  function sites(): { where: string; text: string }[] {
    const files = [
      ...walk(path.join(REPO, 'scripts'), /\.(sh|ts)$/),
      ...walk(path.join(REPO, '.github/workflows'), /\.ya?ml$/),
    ]
    const out: { where: string; text: string }[] = []
    for (const f of files) {
      const raw = fs.readFileSync(f, 'utf-8').split('\n')
      for (let i = 0; i < raw.length; i++) {
        const start = i
        let text = raw[i]!
        while (text.endsWith('\\') && i + 1 < raw.length) {
          text = `${text.slice(0, -1)} ${raw[++i]!.trim()}`
        }
        if (/^\s*(#|\/\/|\*|\/\*)/.test(text)) continue
        if (NAMES_OFFSITE.test(text)) {
          out.push({ where: `${path.relative(REPO, f)}:${start + 1}`, text })
        }
      }
    }
    return out
  }

  it('no line naming the offsite bucket removes anything', () => {
    const bad = sites().filter(s => REMOVES.test(s.text))
    expect(bad).toEqual([])
  })

  it('every cp or rsync naming the offsite bucket passes --no-clobber', () => {
    const bad = sites().filter(
      s => COPIES.test(s.text) && !s.text.includes('--no-clobber')
    )
    expect(bad).toEqual([])
  })

  it('the scan sees the real copy calls in both offsite scripts', () => {
    const copies = sites()
      .filter(s => COPIES.test(s.text))
      .map(s => s.where.split(':')[0])
    expect(copies).toEqual(
      expect.arrayContaining([
        'scripts/pipeline/offsite-raw-csv.sh',
        'scripts/pipeline/backfill-raw-csv-offsite.sh',
      ])
    )
  })
})
