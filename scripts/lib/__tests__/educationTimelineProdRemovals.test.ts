/**
 * Promotion applies staging's education timeline removals to prod (#3350,
 * follow-up to #3320).
 *
 * build-education-rollup.sh removes from staging the current year's region
 * and district files a re-fold left with no point, and logs each one in the
 * run's staging record, runs/<id>/removed-a<attempt>.jsonl. Promotion only
 * copies what staging holds, so `promote-run-manifest.ts --execute
 * --education-rollup` now removes the same files from prod, under the COO's
 * conditions (2026-11-28):
 *   - only the names staging removed in this run, matched exactly against
 *     prod's listing, and only for a year whose timeline set this promote
 *     carried (its world.json);
 *   - each object is backed up, then recorded (kind `timeline`), then removed;
 *   - more than 20 files, or more than 5% of the year's prod files, refuses
 *     every removal and fails the step, for Ron to decide.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { spawnSync } from 'node:child_process'
import { parse } from 'yaml'
import { runPromoteRunManifest } from '../promoteRunManifestRunner.js'
import { planTimelineProdRemovals } from '../educationTimelineProdRemovals.js'
import { writeStubExecutable } from './stubExecutable.js'

const REPO = process.cwd()
const SHIM = path.join(
  REPO,
  'scripts/lib/__tests__/fixtures/gcloud-shim/gcloud'
)
const STG = 'stg-bucket'
const PROD = 'prod-bucket'
const RUN = '4242'
const RU = 'derived/education-rollup/'
const TL = 'derived/education-timeline/'
const INDEX = `${RU}index.json`
const Y26 = `${RU}2026-2027.json`
const P26 = `${TL}2026-2027`
const W26 = `${P26}/world.json`
const R26 = `${P26}/region-01.json`
const STALE = `${P26}/district-99.json`
const STALE_BODY = '{"kind":"district-99","stale":true}'
const META = 'content-type=application/json\n'
const sha = (b: string) => createHash('sha256').update(b).digest('hex')

let tmp: string
let root: string
let manifest: string
let verdict: string
let record: string
let output: string
let shimLog: string

const put = (bucket: string, rel: string, body: string) => {
  const f = path.join(root, bucket, rel)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, body)
  const m = path.join(root, '.meta', bucket, rel)
  fs.mkdirSync(path.dirname(m), { recursive: true })
  fs.writeFileSync(m, META)
}
const has = (bucket: string, rel: string) =>
  fs.existsSync(path.join(root, bucket, rel))
const read = (bucket: string, rel: string) =>
  fs.readFileSync(path.join(root, bucket, rel), 'utf-8')
const lines = (f: string) =>
  fs.existsSync(f)
    ? fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean)
    : []
const records = () => lines(record).map(l => JSON.parse(l))
const outputs = (): Record<string, string> =>
  Object.fromEntries(
    lines(output).map(l => [
      l.slice(0, l.indexOf('=')),
      l.slice(l.indexOf('=') + 1),
    ])
  )

/** The staging record of this run: one line per name, as gcs-remove.sh writes. */
function stagedRemovals(
  paths: string[],
  { stage = 'education-rollup', attempt = '1' } = {}
): void {
  const rel = `runs/${RUN}/removed-a${attempt}.jsonl`
  const prev = has(STG, rel) ? read(STG, rel) : ''
  put(
    STG,
    rel,
    prev +
      paths
        .map(p => JSON.stringify({ path: p, date: null, stage }))
        .join('\n') +
      '\n'
  )
}

/** `n` more district files in prod's 2026-2027 timeline (the 5% base). */
function prodFiles(n: number): void {
  for (let i = 0; i < n; i++)
    put(PROD, `${P26}/district-${1000 + i}.json`, '{}')
}

function writeManifest(paths: string[]): void {
  fs.writeFileSync(
    manifest,
    paths
      .map(p =>
        JSON.stringify({
          path: p,
          sha256: sha(p),
          date: null,
          stage: 'education-rollup',
        })
      )
      .join('\n') + '\n'
  )
}

async function promote(
  args: string[] = ['--execute', '--education-rollup'],
  env: Record<string, string> = {}
) {
  let out = ''
  let err = ''
  const status = await runPromoteRunManifest(args, {
    env: {
      PATH: process.env.PATH,
      GCLOUD: SHIM,
      SHIM_ROOT: root,
      SHIM_LOG: shimLog,
      GCS_BUCKET: STG,
      GCS_BUCKET_PRODUCTION: PROD,
      RUN_MANIFEST_FILE: manifest,
      COMPLETENESS_GATE_FILE: verdict,
      PROD_REMOVALS_FILE: record,
      GITHUB_OUTPUT: output,
      GITHUB_STEP_SUMMARY: path.join(tmp, 'summary.md'),
      GITHUB_RUN_ID: RUN,
      GITHUB_RUN_ATTEMPT: '1',
      ...env,
    },
    out: s => (out += s),
    err: s => (err += s),
  })
  return { status, out, err }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-prod-removals-'))
  root = path.join(tmp, 'gcs')
  manifest = path.join(tmp, 'education-rollup', 'written.jsonl')
  verdict = path.join(tmp, 'education-rollup', 'verdict.json')
  record = path.join(tmp, 'run-manifest', 'prod-removed.jsonl')
  output = path.join(tmp, 'output.txt')
  shimLog = path.join(tmp, 'shim.log')
  fs.mkdirSync(path.dirname(manifest), { recursive: true })
  fs.writeFileSync(verdict, JSON.stringify({ promote: true }))
  // Staging after the rollup job: the stale file is gone, the rest rebuilt.
  for (const p of [Y26, W26, R26, INDEX]) put(STG, p, `{"stg":"${p}"}`)
  // Prod before this promote: it still serves the stale file.
  for (const p of [Y26, W26, R26, INDEX]) put(PROD, p, `{"prod":"${p}"}`)
  put(PROD, STALE, STALE_BODY)
  prodFiles(40)
  stagedRemovals([STALE])
  writeManifest([Y26, W26, R26, INDEX])
})

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('promote --education-rollup: staging’s timeline removals reach prod (#3350)', () => {
  it('removes from prod the file staging removed in this run, after the index', async () => {
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    expect(has(PROD, STALE)).toBe(false)
    expect(read(PROD, INDEX)).toBe(read(STG, INDEX))
    const log = lines(shimLog)
    const indexCopy = log.findIndex(
      l => l.startsWith('storage cp ') && l.includes(INDEX)
    )
    const rm = log.findIndex(l => l.startsWith('storage rm '))
    expect(indexCopy).toBeGreaterThan(-1)
    expect(rm).toBeGreaterThan(indexCopy)
    expect(log[rm]).toBe(`storage rm gs://${PROD}/${STALE}`)
    expect(outputs().timeline_removed).toBe('1')
  })

  it('backs each file up, then records it, then removes it', async () => {
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    const backup = `runs/${RUN}/prod-backup-a1/${STALE}`
    expect(read(STG, backup)).toBe(STALE_BODY)
    expect(records()).toEqual([
      {
        path: STALE,
        kind: 'timeline',
        date: null,
        backup: `gs://${STG}/${backup}`,
      },
    ])
    const log = lines(shimLog)
    const cp = log.findIndex(
      l => l === `storage cp gs://${PROD}/${STALE} gs://${STG}/${backup}`
    )
    const rm = log.findIndex(l => l.startsWith('storage rm '))
    expect(cp).toBeGreaterThan(-1)
    expect(rm).toBeGreaterThan(cp)
  })

  it('a failed removal is still on record, with its backup', async () => {
    const r = await promote(undefined, { SHIM_FAIL_MATCH: '^rm ' })
    expect(r.status).toBe(1)
    expect(has(PROD, STALE)).toBe(true)
    expect(records().map(x => x.path)).toEqual([STALE])
    expect(has(STG, `runs/${RUN}/prod-backup-a1/${STALE}`)).toBe(true)
  })

  it('a failed backup records and removes nothing', async () => {
    const r = await promote(undefined, { SHIM_FAIL_MATCH: `prod-backup-a1` })
    expect(r.status).toBe(1)
    expect(r.err).toMatch(/::error.*back up/)
    expect(has(PROD, STALE)).toBe(true)
    expect(records()).toEqual([])
  })

  it('reads every attempt’s staging record of the run', async () => {
    const other = `${P26}/district-98.json`
    put(PROD, other, '{}')
    stagedRemovals([other], { attempt: '2' })
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    expect(has(PROD, STALE)).toBe(false)
    expect(has(PROD, other)).toBe(false)
  })

  it('never removes a name staging holds again', async () => {
    put(STG, STALE, '{"rebuilt":true}')
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    expect(has(PROD, STALE)).toBe(true)
    expect(records()).toEqual([])
  })

  it('never removes a prod file staging did not remove in this run', async () => {
    put(PROD, `${P26}/district-77.json`, '{}')
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    expect(has(PROD, `${P26}/district-77.json`)).toBe(true)
    expect(records().map(x => x.path)).toEqual([STALE])
  })

  it.each([
    ['world.json', W26, 'education-rollup'],
    ['a rollup year', Y26, 'education-rollup'],
    [
      'another stage’s line',
      `${P26}/district-1000.json`,
      'process-dates:daily',
    ],
    [
      'a snapshot object',
      'snapshots/2026-10-12/district_U.json',
      'education-rollup',
    ],
  ])('never removes %s', async (_what, p, stage) => {
    stagedRemovals([p], { stage })
    put(PROD, p, '{}')
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    expect(has(PROD, p)).toBe(true)
    expect(records().map(x => x.path)).toEqual([STALE])
  })

  it('leaves a year alone whose timeline set this promote did not carry', async () => {
    writeManifest([Y26, INDEX])
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    expect(has(PROD, STALE)).toBe(true)
    expect(records()).toEqual([])
  })

  it('a staging record it cannot read removes nothing and fails the step', async () => {
    const r = await promote(undefined, {
      SHIM_FAIL_MATCH: `runs/${RUN}/removed`,
    })
    expect(r.status).toBe(1)
    expect(has(PROD, STALE)).toBe(true)
    expect(read(PROD, INDEX)).toBe(read(STG, INDEX))
  })

  it('a malformed staging record removes nothing and fails the step', async () => {
    put(STG, `runs/${RUN}/removed-a3.jsonl`, 'not json\n')
    const r = await promote()
    expect(r.status).toBe(1)
    expect(has(PROD, STALE)).toBe(true)
  })

  it('the dry run lists the removal and removes nothing', async () => {
    const r = await promote(['--dry-run', '--education-rollup'])
    expect(r.status, r.err).toBe(0)
    expect(r.out).toContain(`remove\tgs://${PROD}/${STALE}`)
    expect(has(PROD, STALE)).toBe(true)
    expect(records()).toEqual([])
  })

  it('refuses a removal it cannot record (no PROD_REMOVALS_FILE)', async () => {
    const r = await promote(undefined, { PROD_REMOVALS_FILE: '' })
    expect(r.status).toBe(2)
    expect(has(PROD, STALE)).toBe(true)
  })
})

// COO condition 3: more than 20 files, or more than 5% of the year's prod
// timeline files, in one run is Ron's decision, never the pipeline's.
describe('promote --education-rollup: the timeline removal ceiling (#3350)', () => {
  const stale = (n: number) =>
    Array.from({ length: n }, (_, i) => `${P26}/district-${500 + i}.json`)

  it('more than 20 files: removes none, fails the step and says so', async () => {
    prodFiles(1000)
    const names = stale(21)
    for (const p of names) put(PROD, p, '{}')
    stagedRemovals(names)
    const r = await promote()
    expect(r.status).toBe(1)
    expect(r.err).toMatch(/::error title=Education timeline removals::.*22.*20/)
    expect(has(PROD, STALE)).toBe(true)
    for (const p of names) expect(has(PROD, p), p).toBe(true)
    expect(records()).toEqual([])
    expect(outputs().timeline_removals_refused).toBe('true')
    // The rest of the promote still lands.
    expect(read(PROD, INDEX)).toBe(read(STG, INDEX))
  })

  it('more than 5% of the year’s prod files: removes none', async () => {
    // 45 prod files of the year (40 + W26 + R26 + 3 stale): 3 is 6.7%.
    const names = stale(2)
    for (const p of names) put(PROD, p, '{}')
    stagedRemovals(names)
    const r = await promote()
    expect(r.status).toBe(1)
    expect(r.err).toMatch(/5%/)
    for (const p of [STALE, ...names]) expect(has(PROD, p), p).toBe(true)
    expect(outputs().timeline_removals_refused).toBe('true')
  })

  it('exactly 5% is allowed', async () => {
    const names = stale(1)
    for (const p of names) put(PROD, p, '{}')
    stagedRemovals(names)
    // 36 + W26 + R26 + 2 stale = 40 prod files of the year: 2 is 5%.
    for (let i = 0; i < 4; i++) {
      fs.rmSync(path.join(root, PROD, `${P26}/district-${1000 + i}.json`))
    }
    const r = await promote()
    expect(r.status, r.err).toBe(0)
    for (const p of [STALE, ...names]) expect(has(PROD, p), p).toBe(false)
    expect(outputs().timeline_removals_refused).toBe('false')
  })
})

// The alert (condition 3): a refused ceiling files or refreshes an issue, so
// Ron sees it; the step failure alone is an annotation on a green run.
describe('promote-reports alerts on a refused timeline removal (#3350)', () => {
  interface Step {
    id?: string
    if?: string
    run?: string
    env?: Record<string, string>
  }
  const workflow = parse(
    fs.readFileSync(
      path.join(REPO, '.github/workflows/data-pipeline.yml'),
      'utf-8'
    )
  ) as { jobs: Record<string, { steps?: Step[] }> }
  const steps = workflow.jobs['promote-reports']?.steps ?? []
  const promoteAt = steps.findIndex(s => s.id === 'rolluppromote')
  const alertAt = steps.findIndex(s =>
    /timeline_removals_refused/.test(s.if ?? '')
  )

  it('runs after the rollup promote, only when it refused', () => {
    expect(promoteAt).toBeGreaterThan(-1)
    expect(alertAt).toBeGreaterThan(promoteAt)
    expect(steps[alertAt]?.if).toMatch(
      /steps\.rolluppromote\.outputs\.timeline_removals_refused == 'true'/
    )
  })

  it('files an issue, or comments on the open one', () => {
    const run = steps[alertAt]?.run ?? ''
    expect(run).toMatch(/gh issue create/)
    expect(run).toMatch(/gh issue comment/)
    expect(steps[alertAt]?.env?.GH_TOKEN).toBe('${{ github.token }}')
  })

  // The step itself, against a `gh` stub holding 250 other open issues: 40
  // whose titles contain the alert's (a title search returns those too,
  // ahead of it) and 210 unrelated. The stub applies --search, --limit
  // (default 30, as gh does) and the step's own --jq with real jq, so the
  // step finds the alert only by searching, with a high enough limit, and
  // matching the title exactly.
  describe('run against a gh stub', () => {
    let dir: string
    beforeEach(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timeline-alert-'))
      fs.mkdirSync(path.join(dir, 'bin'))
      writeStubExecutable(
        path.join(dir, 'bin', 'gh'),
        [
          'printf "%s\\n" "$*" >>"${GH_LOG}"',
          'search=""',
          'limit=30',
          'expr=""',
          'prev=""',
          'for a in "$@"; do',
          '  case "${prev}" in',
          '    --search) search="${a}" ;;',
          '    --limit) limit="${a}" ;;',
          '    --jq) expr="${a}" ;;',
          '  esac',
          '  prev="${a}"',
          'done',
          'case "$1 $2" in',
          '  "issue list")',
          '    ours=""',
          '    [ -s "${GH_STATE}" ] && ours="$(cat "${GH_STATE}")"',
          '    phrase=""',
          '    if [ -n "${search}" ]; then',
          '      phrase="${search#in:title \\"}"',
          '      phrase="${phrase%\\"}"',
          '    fi',
          '    json="$(jq -cn --arg t "${EXPECT_TITLE}" --arg ours "${ours}" \\',
          '      --arg phrase "${phrase}" --arg search "${search}" \\',
          '      --argjson limit "${limit}" \'',
          '      ([range(40) | {number: (1000 + .), title: ($t + " (follow-up \\(.))")}]',
          '       + [range(210) | {number: (2000 + .), title: "Unrelated issue \\(.)"}]',
          '       + (if $ours == "" then [] else [{number: ($ours | tonumber), title: $t}] end))',
          '      | if $search == "" then . else map(select(.title | contains($phrase))) end',
          '      | .[:$limit]\')"',
          '    if [ -n "${expr}" ]; then',
          '      printf "%s" "${json}" | jq -r "${expr}"',
          '    else',
          '      printf "%s\\n" "${json}"',
          '    fi',
          '    exit 0 ;;',
          '  "issue create")',
          '    echo 501 >"${GH_STATE}"',
          '    exit 0 ;;',
          '  "issue comment") exit 0 ;;',
          'esac',
          'exit 1',
        ].join('\n'),
        '#!/usr/bin/env bash'
      )
    })
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    const runStep = () => {
      const run = steps[alertAt]?.run ?? ''
      const title = /TITLE="([^"]+)"/.exec(run)?.[1] ?? ''
      return spawnSync('bash', ['-e', '-o', 'pipefail', '-c', run], {
        encoding: 'utf-8',
        env: {
          PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
          GH_TOKEN: 'x',
          RUN_URL: 'https://example.test/runs/1',
          RUNNER_TEMP: dir,
          GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md'),
          GH_LOG: path.join(dir, 'gh.log'),
          GH_STATE: path.join(dir, 'open-alert'),
          EXPECT_TITLE: title,
        },
      })
    }
    const calls = (verb: string) =>
      lines(path.join(dir, 'gh.log')).filter(l => l.startsWith(`issue ${verb}`))

    it('a first refusal files exactly one issue; a rerun only comments on it', () => {
      const first = runStep()
      expect(first.status, first.stderr).toBe(0)
      expect(calls('create')).toHaveLength(1)
      expect(calls('comment')).toHaveLength(0)
      const again = runStep()
      expect(again.status, again.stderr).toBe(0)
      expect(calls('create')).toHaveLength(1)
      expect(calls('comment')).toEqual([
        `issue comment 501 --body-file ${path.join(dir, 'timeline-removals-alert.md')}`,
      ])
    })
  })
})

// The 5% base is each year's own prod files: a small year must not hide
// behind a big one (review finding on #3357).
describe('planTimelineProdRemovals: the 5% ceiling, per year (#3350)', () => {
  const files = (year: string, n: number) =>
    Array.from({ length: n }, (_, i) => `${TL}${year}/district-${100 + i}.json`)
  const plan = (big: number, small: number) => {
    const bigYear = files('2026-2027', big)
    const smallYear = files('2025-2026', small)
    return planTimelineProdRemovals({
      staged: [bigYear[0]!, smallYear[0]!],
      promoted: [`${TL}2026-2027/world.json`, `${TL}2025-2026/world.json`],
      stagingHolds: new Set(),
      prodHolds: new Set([...bigYear, ...smallYear]),
    })
  }

  it('refuses when one year is over 5%, even if all years pooled are not', () => {
    // 1 of 40 is 2.5%; 1 of 10 is 10%; pooled, 2 of 50 is 4%.
    const p = plan(40, 10)
    expect(p.remove).toEqual([])
    expect(p.refused).toMatch(/2025-2026/)
    expect(p.refused).toMatch(/5%/)
  })

  it('removes both when each year is within 5%', () => {
    const p = plan(40, 20)
    expect(p.refused).toBeNull()
    expect(p.remove).toHaveLength(2)
  })
})
