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
 * Runs the REAL scripts against the gcloud shim (a temp directory standing in
 * for GCS).
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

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
      ...env,
    },
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

function put(bucket: string, objectPath: string, content: string): void {
  const obj = path.join(root, bucket, objectPath)
  fs.mkdirSync(path.dirname(obj), { recursive: true })
  fs.writeFileSync(obj, content)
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
    expect(objects(OFFSITE)).toEqual([
      'raw-csv/2026-12-05/all-districts.csv',
      'raw-csv/2026-12-05/district-61/club-performance.csv',
      'raw-csv/2026-12-05/metadata.json',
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
    expect(objects(OFFSITE)).toEqual(
      objects(STAGING, '')
        .filter(p => p.startsWith('raw-csv/'))
        .sort()
    )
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
    expect(r.status, r.stderr).toBe(0)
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
