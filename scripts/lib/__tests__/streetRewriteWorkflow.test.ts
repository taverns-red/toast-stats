/**
 * Workflow contract: the street rewrite (#3593). It rewrites CDN-served
 * objects, so it is dispatch only, from main, in the data-pipeline group; a
 * write needs dry_run=false and the typed phrase (rounding needs a second);
 * only a writing run backs up, checks the census and purges. The actor guard
 * is pinned by prodWorkflowActorGuard.test.ts.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { spawnSync } from 'node:child_process'
import { parse } from 'yaml'
import { topLevelConjuncts } from '../prodWriteGuard.js'
import { EXPECTED, PIPELINE } from '../gcpIdentityMap.js'
import { writeStubExecutable } from './stubExecutable.js'
import { STREET_FAMILIES, STREET_TARGETS } from '../streetRewrite.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  uses?: string
  with?: Record<string, unknown>
  env?: Record<string, string>
  'continue-on-error'?: boolean
}
interface Job {
  environment?: unknown
  permissions?: Record<string, string>
  'timeout-minutes'?: number
  needs?: string | string[]
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean }
  steps?: Step[]
}
interface Input {
  type?: string
  options?: string[]
  default?: unknown
  required?: boolean
}
interface Workflow {
  on?: { workflow_dispatch?: { inputs?: Record<string, Input> } }
  permissions?: Record<string, string>
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean }
  jobs?: Record<string, Job>
}

const ROOT = process.cwd()
const read = (rel: string): string => {
  const p = path.join(ROOT, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : ''
}

const source = read('.github/workflows/street-rewrite.yml')
const wf = (source ? parse(source) : {}) as Workflow
const job = wf.jobs?.['rewrite']
const steps = job?.steps ?? []
const runs = steps.map(s => s.run ?? '').join('\n')
const inputs = wf.on?.workflow_dispatch?.inputs ?? {}
const stepRunning = (re: RegExp) => steps.filter(s => re.test(s.run ?? ''))
const WRITE_CLAUSE = "steps.mode.outputs.write == 'true'"

describe('street-rewrite.yml: dispatch only, from main (#3593)', () => {
  it('exists', () => {
    expect(source).not.toBe('')
  })

  it('is triggered by workflow_dispatch and nothing else', () => {
    expect(Object.keys((wf.on ?? {}) as object)).toEqual(['workflow_dispatch'])
  })

  it('has a queue check and the rewrite, bounded in time', () => {
    expect(Object.keys(wf.jobs ?? {})).toEqual(['preflight', 'rewrite'])
    expect(Number(job?.['timeout-minutes'])).toBeGreaterThan(0)
    expect(Number(job?.['timeout-minutes'])).toBeLessThanOrEqual(360)
  })

  it('joins the data-pipeline group only at the rewrite job, never cancelling', () => {
    expect(wf.concurrency).toBeUndefined()
    expect(wf.jobs?.['preflight']?.concurrency).toBeUndefined()
    expect(job?.concurrency).toEqual({
      group: 'data-pipeline',
      'cancel-in-progress': false,
    })
    expect([job?.needs ?? []].flat()).toContain('preflight')
  })

  it('refuses any ref but main right after the actor guard, before checkout', () => {
    const first = steps[1]
    expect(first?.uses).toBeUndefined()
    expect(first?.if).toBeUndefined()
    expect(first?.env?.['REF']).toBe('${{ github.ref }}')
    expect(first?.run ?? '').toMatch(/"\$\{REF\}" != "refs\/heads\/main"/)
    expect(first?.run ?? '').toMatch(/exit 1/)
  })

  it('never interpolates a dispatch input into a shell script', () => {
    for (const s of steps) {
      expect(s.run ?? '', s.name).not.toMatch(
        /\$\{\{\s*(github\.event\.)?inputs\./
      )
    }
  })
})

describe('street-rewrite.yml: dry run unless confirmed (#3593)', () => {
  it('takes dates, a family, dry_run (default true), rounding (default off) and phrases', () => {
    expect(inputs['from']?.type).toBe('string')
    expect(inputs['to']?.type).toBe('string')
    expect(inputs['families']).toMatchObject({ type: 'choice', default: 'all' })
    expect(inputs['families']?.options).toEqual(['all', ...STREET_FAMILIES])
    expect(inputs['dry_run']).toMatchObject({ type: 'boolean', default: true })
    expect(inputs['round_coordinates']).toMatchObject({
      type: 'boolean',
      default: false,
    })
    for (const name of ['confirm', 'confirm_rounding']) {
      expect(inputs[name]?.type, name).toBe('string')
      expect(inputs[name]?.default ?? '', name).toBe('')
    }
  })

  it('accepts exactly the phrases the script accepts', () => {
    const run = steps.find(s => s.id === 'mode')?.run ?? ''
    for (const target of Object.values(STREET_TARGETS)) {
      expect(run).toContain(`"${target.confirm}"`)
      expect(run).toContain(`"${target.confirmRounding}"`)
    }
  })

  it('decides the mode before signing in: write only with dry_run=false and the exact phrase', () => {
    const mode = steps.find(s => s.id === 'mode')
    expect(mode).toBeDefined()
    const authAt = steps.findIndex(s =>
      (s.uses ?? '').startsWith('google-github-actions/auth@')
    )
    expect(steps.indexOf(mode!)).toBeLessThan(authAt)
    expect(steps.indexOf(mode!)).toBe(2)
    expect(mode!.env?.['DRY_RUN']).toBe('${{ inputs.dry_run }}')
    expect(mode!.env?.['CONFIRM']).toBe('${{ inputs.confirm }}')
    const run = mode!.run ?? ''
    expect(run).toMatch(/"\$\{DRY_RUN\}" = "false"/)
    expect(run).toMatch(/exit 1/)
    expect(run).toMatch(/write=true/)
    expect(run).toMatch(/write=false/)
    // A UTC stamp for the backup prefix, fixed once per run.
    expect(run).toMatch(/date -u \+%Y%m%dT%H%M%SZ/)
    // A boolean input reaches the shell as a string (#1133).
    expect(source).not.toMatch(/inputs\.dry_run\s*[!=]=\s*'/)
  })

  it('passes --execute, the confirmation and the backup stamp only on a writing run', () => {
    const [rewrite] = stepRunning(
      /scripts\/street-rewrite\.ts\b(?![\s\S]*--check-c)/
    )
    expect(rewrite).toBeDefined()
    expect(rewrite!.env?.['WRITE']).toBe('${{ steps.mode.outputs.write }}')
    const run = rewrite!.run ?? ''
    expect(run).toMatch(/"\$\{WRITE\}" = "true"/)
    expect(run).toContain('--execute')
    expect(run).toContain('--backup-stamp')
    expect(run).toContain('--confirm')
    expect(rewrite!.env?.['FROM']).toBe('${{ inputs.from }}')
    expect(rewrite!.env?.['TO']).toBe('${{ inputs.to }}')
    expect(rewrite!.env?.['FAMILIES']).toBe('${{ inputs.families }}')
  })

  it('runs the census, the purge and the CDN check only on a writing run', () => {
    const gated = [
      ...stepRunning(/scripts\/location-census\.ts\b/),
      ...stepRunning(/--check-census\b/),
      ...stepRunning(/invalidate-cdn-cache/),
      ...stepRunning(/--check-cdn\b/),
      ...steps.filter(s => (s.uses ?? '').includes('setup-gcloud')),
    ]
    expect(gated.length).toBe(5)
    for (const s of gated) {
      expect(topLevelConjuncts(s.if ?? ''), s.name).toContain(WRITE_CLAUSE)
    }
  })

  it('reads every family in the census, and fails when a street remains', () => {
    const [census] = stepRunning(/scripts\/location-census\.ts\b/)
    expect(census!.run).toMatch(/--scope all\b/)
    const [check] = stepRunning(/--check-census\b/)
    expect(check!['continue-on-error']).toBeUndefined()
    expect(steps.indexOf(census!)).toBeLessThan(steps.indexOf(check!))
  })

  it('finishes the purge before it checks what the CDN serves', () => {
    const [purge] = stepRunning(/invalidate-cdn-cache/)
    // What it waits for is pinned below, by running the step.
    expect(purge!.id).toBe('purge')
    expect(purge!.run).toContain('gcloud compute operations describe')
    expect(purge!.if ?? '').toMatch(/steps\.rewrite\.outcome == 'failure'/)
    expect(purge!.if ?? '').not.toMatch(/steps\.census/)
    const [cdn] = stepRunning(/--check-cdn\b/)
    expect(steps.indexOf(cdn!)).toBeGreaterThan(steps.indexOf(purge!))
    expect(cdn!.if ?? '').toMatch(/steps\.purge\.outcome == 'success'/)
  })
})

describe('street-rewrite.yml: identity (#3593)', () => {
  it('asks for contents read and the id-token the sign-in needs, nothing more', () => {
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(job?.permissions).toEqual({
      actions: 'read',
      contents: 'read',
      'id-token': 'write',
    })
    expect(job?.environment).toBeUndefined()
  })

  it('authenticates once, as the pipeline identity, after the variable check', () => {
    const auth = steps.filter(s =>
      (s.uses ?? '').startsWith('google-github-actions/auth@')
    )
    expect(auth).toHaveLength(1)
    expect(auth[0]!.with?.['service_account']).toBe(
      '${{ vars.GCP_PIPELINE_SA }}'
    )
    expect(EXPECTED['street-rewrite.yml::rewrite']).toBe(PIPELINE)
    const guard = steps.findIndex(s =>
      (s.env?.['PIPELINE_SA'] ?? '').includes('vars.GCP_PIPELINE_SA')
    )
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(steps.indexOf(auth[0]!))
  })

  it('checks out without leaving the token on the runner', () => {
    const checkouts = steps.filter(s =>
      (s.uses ?? '').startsWith('actions/checkout@')
    )
    expect(checkouts.length).toBe(1)
    expect(checkouts[0]!.with?.['persist-credentials']).toBe(false)
  })

  it('writes to GCS only through the rewrite script: no gcloud or gsutil storage call', () => {
    expect(runs).not.toMatch(/\bgsutil\b/)
    expect(runs).not.toMatch(/gcloud\s+storage\b/)
  })
})

describe('street-rewrite.yml: outputs are counts and paths only (#3593)', () => {
  it('fills the step summary from the count files only', () => {
    const summary = steps.filter(s => /GITHUB_STEP_SUMMARY/.test(s.run ?? ''))
    expect(summary.length).toBeGreaterThan(0)
    for (const s of summary) {
      const lines = (s.run ?? '')
        .split('\n')
        .filter(l => /GITHUB_STEP_SUMMARY/.test(l))
      for (const l of lines) {
        expect(l, s.name).toMatch(
          /cat "\$\{OUT\}\/(street-rewrite|street-census-check|street-cdn-check)\.md" >> "\$GITHUB_STEP_SUMMARY"|echo "[^"$]*" >> "\$GITHUB_STEP_SUMMARY"/
        )
      }
    }
  })

  it('uploads only the count files as an artifact', () => {
    const uploads = steps.filter(s =>
      (s.uses ?? '').startsWith('actions/upload-artifact@')
    )
    expect(uploads).toHaveLength(1)
    const files = String(uploads[0]!.with?.['path'] ?? '')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
    expect(files.sort()).toEqual([
      '${{ runner.temp }}/street-rewrite/location-census.json',
      '${{ runner.temp }}/street-rewrite/location-census.md',
      '${{ runner.temp }}/street-rewrite/street-cdn-check.md',
      '${{ runner.temp }}/street-rewrite/street-census-check.md',
      '${{ runner.temp }}/street-rewrite/street-rewrite-objects.csv',
      '${{ runner.temp }}/street-rewrite/street-rewrite.json',
      '${{ runner.temp }}/street-rewrite/street-rewrite.md',
    ])
  })

  it("sends the scripts' stdout nowhere but /dev/null", () => {
    for (const s of stepRunning(
      /npx tsx scripts\/(street-rewrite|location-census)\.ts/
    )) {
      expect(s.run ?? '', s.name).toMatch(/> \/dev\/null/)
    }
  })
})

describe('street-rewrite.yml: a waiting daily run is never cancelled (#3593)', () => {
  const preflight = wf.jobs?.['preflight']
  const check = preflight?.steps?.[0]

  // Runs the step's script with a stand-in `gh` that prints `count`.
  const exit = (count: string, ghStatus = 0): number => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-3593-'))
    writeStubExecutable(
      path.join(bin, 'gh'),
      `echo "${count}"\nexit ${ghStatus}\n`
    )
    return (
      spawnSync('bash', ['-e', '-c', check?.run ?? 'exit 99'], {
        env: { PATH: `${bin}:${process.env['PATH']}` },
      }).status ?? -1
    )
  }

  it('reads the runs without signing in to GCP', () => {
    expect(preflight?.permissions).toEqual({ actions: 'read' })
    expect(check?.uses).toBeUndefined()
    expect(check?.run).toMatch(/gh run list .*--workflow data-pipeline\.yml/)
    expect(check?.run).toContain('.status != "completed"')
  })

  it('goes on only when no data-pipeline run is queued or running', () => {
    expect(exit('0')).toBe(0)
    expect(exit('1')).not.toBe(0)
    expect(exit('')).not.toBe(0)
    expect(exit('0', 1)).not.toBe(0)
  })
})

describe('street-rewrite.yml: the restore mode reaches the script (#3593)', () => {
  it('passes DATA_AUTO_RESTORE from the repository variable', () => {
    const [rewrite] = stepRunning(
      /scripts\/street-rewrite\.ts\b(?![\s\S]*--check-c)/
    )
    expect(rewrite!.env?.['DATA_AUTO_RESTORE']).toBe(
      '${{ vars.DATA_AUTO_RESTORE }}'
    )
  })
})

describe('street-rewrite.yml: final review (#3593)', () => {
  it('pins every third-party action to a commit, with its version', () => {
    const uses = source.split('\n').filter(l => /^\s*(- )?uses:/.test(l))
    expect(uses.length).toBeGreaterThan(0)
    for (const line of uses) {
      expect(line.trim()).toMatch(/@[0-9a-f]{40} # v\d+\.\d+\.\d+$/)
    }
  })

  it('checks the queue again inside the job, so a re-run cannot skip it', () => {
    const check = wf.jobs?.['preflight']?.steps?.[0]?.run
    const again = stepRunning(/gh run list/)
    expect(again).toHaveLength(1)
    expect(again[0]!.run).toBe(check)
    expect(again[0]!.if).toBeUndefined()
    const auth = steps.findIndex(s =>
      (s.uses ?? '').startsWith('google-github-actions/auth@')
    )
    expect(steps.indexOf(again[0]!)).toBeLessThan(auth)
  })

  it('purges before the census, so a census that hangs leaves no stale edge', () => {
    const [purge] = stepRunning(/invalidate-cdn-cache/)
    const [census] = stepRunning(/scripts\/location-census\.ts\b/)
    expect(steps.indexOf(purge!)).toBeLessThan(steps.indexOf(census!))
  })

  it.each([
    ['--check-census', /--check-census\b/],
    ['--check-cdn', /--check-cdn\b/],
  ])('passes rounding on to %s', (_flag, re) => {
    const [step] = stepRunning(re)
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'npx-3593-'))
    const args = path.join(bin, 'args')
    writeStubExecutable(path.join(bin, 'npx'), `echo "$@" >> "${args}"\n`)
    for (const [round, wanted] of [
      ['true', true],
      ['false', false],
    ] as const) {
      fs.rmSync(args, { force: true })
      const run = spawnSync('bash', ['-e', '-c', step!.run!], {
        env: {
          PATH: `${bin}:${process.env['PATH']}`,
          RUNNER_TEMP: bin,
          GITHUB_STEP_SUMMARY: path.join(bin, 'summary'),
          FAMILIES: 'all',
          TARGET: 'prod',
          ROUND: round,
        },
      })
      expect(run.status).toBe(0)
      expect(
        fs.readFileSync(args, 'utf-8').includes('--round-coordinates')
      ).toBe(wanted)
    }
  })
})

describe('street-rewrite.yml: the purge step, run (#3593)', () => {
  const [purge] = stepRunning(/invalidate-cdn-cache/)
  const DONE = `echo '{"status":"DONE"}'`
  const run = ({
    request = 'echo op-1',
    describe: state = DONE,
    TARGET = 'prod',
  } = {}) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'purge-3593-'))
    const calls = path.join(dir, 'calls')
    const summary = path.join(dir, 'summary')
    fs.writeFileSync(calls, '')
    fs.writeFileSync(summary, '')
    writeStubExecutable(
      path.join(dir, 'gcloud'),
      [
        `echo "$*" >> "${calls}"`,
        'case "$*" in',
        `  *invalidate-cdn-cache*) ${request} ;;`,
        `  *"operations describe"*) ${state} ;;`,
        'esac',
        '',
      ].join('\n')
    )
    writeStubExecutable(
      path.join(dir, 'sleep'),
      `echo "sleep $*" >> "${calls}"\n`
    )
    // Only the stubs and the system tools: a gcloud installed on the machine
    // must not be reachable, or this test could purge a real edge.
    const { status } = spawnSync('bash', ['-e', '-c', purge!.run!], {
      env: {
        PATH: `${dir}:/usr/bin:/bin`,
        CLOUDSDK_CONFIG: path.join(dir, 'no-gcloud-config'),
        TARGET,
        GITHUB_STEP_SUMMARY: summary,
      },
    })
    const lines = fs.readFileSync(calls, 'utf-8').split('\n')
    return {
      status,
      summary: fs.readFileSync(summary, 'utf-8'),
      requests: lines.filter(l => l.includes('invalidate-cdn-cache')),
      polls: lines.filter(l => l.includes('operations describe')),
      sleeps: lines.filter(l => l.startsWith('sleep ')),
    }
  }

  const RUNNING = `echo '{"status":"RUNNING"}'`
  const REFUSED = 'exit 1'
  const GARBLED = 'echo nope'
  // What each describe does in turn; every later one reads DONE.
  const inTurn = (...reads: string[]): string => {
    const seen = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), 'poll-3593-')),
      'seen'
    )
    const arms = reads.map((read, i) => `${i + 1}) ${read} ;;`).join(' ')
    return `echo x >> "${seen}"; case $(($(wc -l < "${seen}"))) in ${arms} *) ${DONE} ;; esac`
  }

  it.each([
    ['prod', 'toast-stats-cdn-url-map'],
    ['staging', 'toast-stats-cdn-staging-url-map'],
  ])('%s purges its map and passes once DONE', (TARGET, map) => {
    const ran = run({ TARGET })
    expect(ran.status).toBe(0)
    expect(ran.requests).toEqual([
      `compute url-maps invalidate-cdn-cache ${map} --path /* --async --format=value(name)`,
    ])
    expect(ran.polls).toEqual([
      'compute operations describe op-1 --global --format=json',
    ])
    expect(ran.summary).toContain('Purged the')
    expect(ran.summary).toContain(`(${map}, path /*).`)
  })

  it('keeps polling until the operation is DONE', () => {
    const ran = run({ describe: inTurn(RUNNING) })
    expect(ran.status).toBe(0)
    expect(ran.polls).toHaveLength(2)
    expect(ran.sleeps).toEqual(['sleep 5'])
  })

  it.each([
    ['one refused read', [REFUSED]],
    ['one unreadable read', [GARBLED]],
    ['an empty read', ['true']],
    ['a read with no status', [`echo '{}'`]],
    ['three failed reads in a row', [REFUSED, GARBLED, REFUSED]],
    [
      'three failed reads, a good one, then three more',
      [REFUSED, REFUSED, REFUSED, RUNNING, GARBLED, GARBLED, GARBLED],
    ],
  ])('passes once DONE after %s', (_what, reads) => {
    const ran = run({ describe: inTurn(...reads) })
    expect(ran.status).toBe(0)
    expect(ran.polls).toHaveLength(reads.length + 1)
    expect(ran.summary).toContain('Purged the')
  })

  it.each([
    ['an error', '{"status":"DONE","error":{"errors":[{"code":"X"}]}}'],
    ['an HTTP error code', '{"status":"DONE","httpErrorStatusCode":403}'],
  ])('fails when the DONE operation carries %s', (_what, state) => {
    const ran = run({ describe: `echo '${state}'` })
    expect(ran.status).not.toBe(0)
    expect(ran.polls).toHaveLength(1)
    expect(ran.summary).toBe('')
  })

  it('gives up after 60 polls, 5 seconds apart', () => {
    const ran = run({ describe: `echo '{"status":"RUNNING"}'` })
    expect(ran.status).not.toBe(0)
    expect(ran.polls).toHaveLength(60)
    expect(new Set(ran.sleeps)).toEqual(new Set(['sleep 5']))
    expect(ran.summary).toBe('')
  })

  it.each([
    ['the request is refused', { request: 'echo op-1; exit 1' }, 0],
    ['no operation name comes back', { request: 'true' }, 0],
    // A DONE printed by a failed read is not a read of DONE.
    ['four reads in a row fail', { describe: `${DONE}; exit 1` }, 4],
    ['four reads in a row are unreadable', { describe: GARBLED }, 4],
  ])('fails when %s', (_what, stubbed, polls) => {
    const ran = run(stubbed)
    expect(ran.status).not.toBe(0)
    expect(ran.polls).toHaveLength(polls)
    expect(ran.summary).toBe('')
  })
})
