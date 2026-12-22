/**
 * Workflow contract: automatic Hosting rollback in deploy.yml (#2492).
 *
 * The production deploy must
 * - record the live Hosting version BEFORE `firebase deploy`,
 * - smoke the core path (home, a district page, a CDN data fetch) for
 *   ~10 minutes after it,
 * - on a failed smoke, re-release the recorded version on the existing CI
 *   identity (no new secrets), smoke the restored release, file or update
 *   a `hosting-rollback` issue, and fail the job loudly;
 * - honour an override (dispatch input or repo variable) that skips the
 *   rollback but still files the issue and fails.
 * Sourced from the YAML so the ordering cannot drift.
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { spawnSync } from 'node:child_process'
import { parse } from 'yaml'
import { writeStubExecutable } from './stubExecutable.js'

const ROOT = process.cwd()
const FILE = path.resolve(ROOT, '.github/workflows/deploy.yml')

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
  'working-directory'?: string
}
interface Job {
  environment?: string
  permissions?: Record<string, string>
  steps: Step[]
  env?: Record<string, string>
  'timeout-minutes'?: number
}
interface Workflow {
  on: Record<string, { inputs?: Record<string, Record<string, unknown>> }>
  permissions?: Record<string, string>
  jobs: Record<string, Job>
}

const raw = fs.readFileSync(FILE, 'utf-8')
const wf = parse(raw) as Workflow
const job = wf.jobs['deploy-frontend'] as Job
const steps = job.steps
const idx = (name: string) => {
  const i = steps.findIndex(s => s.name === name)
  expect(i, `step "${name}" exists`).toBeGreaterThan(-1)
  return i
}
const step = (name: string) => steps[idx(name)] as Step
/** A step's script with backslash-continued lines joined. */
const joined = (s: Step) => (s.run ?? '').replace(/\s*\\\n\s*/g, ' ')

const RECORD = 'Record the live Hosting version'
const BUILD = 'Build production'
const PRE_SMOKE = 'Smoke the build before release'
const DEPLOY = 'Deploy production'
const SMOKE = 'Smoke the new release'
const ROLLBACK = 'Roll back to the recorded version'
const RESTORED = 'Smoke the restored release'
const ALERT = 'Open or update the rollback issue'
const FAIL = 'Fail the deploy when the smoke failed'

describe('deploy.yml auto-rollback (#2492)', () => {
  it('orders record → deploy → smoke → rollback → restored smoke → alert → fail', () => {
    const order = [RECORD, DEPLOY, SMOKE, ROLLBACK, RESTORED, ALERT, FAIL].map(
      idx
    )
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('smokes the built site with Playwright before anything is released (#3604)', () => {
    const order = [BUILD, PRE_SMOKE, RECORD, DEPLOY].map(idx)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    const s = step(PRE_SMOKE)
    expect(s.run).toContain('emulators:start --only hosting:production')
    expect(s.run).toContain(
      'npx playwright test --config frontend/playwright.config.ts'
    )
    expect(s.run).toContain('e2e/staging.smoke.ts')
    // localhost:5173 is an origin the prod CDN's CORS allows.
    expect(s.env?.['BASE_URL']).toBe('http://localhost:5173')
    expect(s.env?.['CDN_BASE_URL']).toBe('https://cdn.taverns.red')
    // A failed smoke must stop the job: only the dispatch skip conditions it,
    // and nothing swallows its exit.
    expect(s.if).toBe("env.SKIP_PRE_SMOKE != 'true'")
    expect(step(DEPLOY).if).toBeUndefined()
    expect(joined(s)).toContain('set -euo pipefail')
    expect(joined(s)).not.toMatch(/set \+e/)
    // The smoke is the last command, alone: its exit code is the step's.
    expect(joined(s).trim().split('\n').at(-1)?.trim()).toBe(
      'npx playwright test --config frontend/playwright.config.ts --project=smoke e2e/staging.smoke.ts'
    )
  })

  /** The smoke step's script, against a stubbed server, curl and Playwright. */
  function runSmokeStep(stubs: { curl: number; npx: number }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-step-3604-'))
    const bodies = {
      nohup: 'exit 0',
      sleep: 'exit 0',
      curl: `exit ${stubs.curl}`,
      npx: `echo "npx $*"\nexit ${stubs.npx}`,
    }
    for (const [name, body] of Object.entries(bodies)) {
      writeStubExecutable(path.join(dir, name), `${body}\n`)
    }
    const r = spawnSync(
      'bash',
      ['-e', '-c', step(PRE_SMOKE).run ?? 'exit 99'],
      {
        cwd: dir,
        encoding: 'utf-8',
        env: {
          PATH: `${dir}:/usr/bin:/bin`,
          RUNNER_TEMP: dir,
          BASE_URL: 'http://localhost:5173',
        },
      }
    )
    fs.rmSync(dir, { recursive: true, force: true })
    return { status: r.status, smoked: r.stdout.includes('npx playwright') }
  }

  it('passes only when the server answers and the smoke passes (#3604)', () => {
    expect(runSmokeStep({ curl: 0, npx: 0 })).toEqual({
      status: 0,
      smoked: true,
    })
    expect(runSmokeStep({ curl: 0, npx: 1 }).status).not.toBe(0)
    const notReady = runSmokeStep({ curl: 1, npx: 0 })
    expect(notReady.status).not.toBe(0)
    expect(notReady.smoked).toBe(false)
  })

  it('lets no step carry on past a failure (#3604)', () => {
    expect(job).not.toHaveProperty('continue-on-error')
    expect(
      steps.filter(s => 'continue-on-error' in s).map(s => s.name)
    ).toEqual([])
  })

  it('does not rebuild between the smoke and the release (#3604)', () => {
    const build =
      /\b(npm|pnpm|yarn)\b[^\n;&|]*\bbuild\b|\bvite\b[^\n;&|]*\bbuild\b/
    const rebuilds = steps
      .slice(idx(PRE_SMOKE), idx(DEPLOY) + 1)
      .filter(s => build.test(joined(s)))
      .map(s => s.name)
    expect(rebuilds).toEqual([])
    expect(joined(step(BUILD))).toMatch(build)
  })

  it('never conditions the release or what follows on the pre-release smoke (#3604)', () => {
    const conditioned = steps
      .slice(idx(DEPLOY))
      .filter(s => /pre_smoke|SKIP_PRE_SMOKE/.test(s.if ?? ''))
      .map(s => s.name)
    expect(conditioned).toEqual([])
  })

  it('keeps the Playwright results when the pre-release smoke fails (#3604)', () => {
    const smoke = step(PRE_SMOKE)
    const upload = step('Upload the pre-release smoke results on failure')
    expect(idx('Upload the pre-release smoke results on failure')).toBe(
      idx(PRE_SMOKE) + 1
    )
    expect(smoke.id).toBe('pre_smoke')
    expect(upload.if).toBe(
      "${{ failure() && steps.actor.outcome == 'success' && steps.pre_smoke.outcome == 'failure' }}"
    )
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/)
    expect(upload.with?.['path']).toBe('frontend/test-results/')
  })

  it('releases the build that was smoked, without rebuilding it (#3604)', () => {
    expect(step(BUILD).run).toContain('npm run build:frontend')
    expect(step(DEPLOY).run).not.toContain('build:frontend')
  })

  it('installs the smoke browser before deploying, so its failure cannot strand an unsmoked release', () => {
    const install = steps.findIndex(s =>
      /npx playwright install --with-deps chromium/.test(s.run ?? '')
    )
    expect(install).toBeGreaterThan(-1)
    expect(install).toBeLessThan(idx(PRE_SMOKE))
  })

  it('records the live version with the tested runner, after auth and before deploy', () => {
    const s = step(RECORD)
    expect(s.id).toBe('record')
    expect(s.run).toContain(
      'npx tsx scripts/hosting-release.ts record production'
    )
    expect(s.env?.['PROJECT']).toBe('${{ secrets.GCP_PROJECT_ID }}')
    expect(idx('Authenticate to GCP')).toBeLessThan(idx(RECORD))
  })

  it('the deploy step has an id the later steps key off', () => {
    expect(step(DEPLOY).id).toBe('deploy')
    expect(step(DEPLOY).run).toMatch(
      /firebase deploy --only hosting:production/
    )
  })

  it('smokes the new release for ~10 minutes against the build it just deployed', () => {
    const s = step(SMOKE)
    expect(s.id).toBe('smoke')
    expect(s.run).toContain('npx tsx scripts/hosting-smoke.ts')
    expect(s.env?.['SMOKE_WINDOW_SECONDS']).toBe('600')
    expect(s.env?.['EXPECTED_INDEX_HTML']).toBe('frontend/dist/index.html')
    expect(s.env?.['BASE_URL']).toBe('https://ts.taverns.red')
    expect(s.env?.['CDN_BASE_URL']).toBe('https://cdn.taverns.red')
  })

  it('rolls back even if the smoke runner crashed (no output), never on cancel or a failed deploy', () => {
    const cond = step(ROLLBACK).if ?? ''
    expect(cond).toContain('!cancelled()')
    expect(cond).toContain("steps.deploy.outcome == 'success'")
    expect(cond).toContain("steps.smoke.outputs.healthy != 'true'")
    expect(cond).toContain("env.AUTO_ROLLBACK == 'on'")
  })

  it('rolls back to the recorded version with the tested runner on the CI identity', () => {
    const s = step(ROLLBACK)
    expect(s.id).toBe('rollback')
    expect(s.run).toContain(
      'npx tsx scripts/hosting-release.ts rollback production'
    )
    expect(s.env?.['PREVIOUS_VERSION']).toBe(
      '${{ steps.record.outputs.version }}'
    )
    expect(s.env?.['PROJECT']).toBe('${{ secrets.GCP_PROJECT_ID }}')
    const runner = fs.readFileSync(
      path.resolve(ROOT, 'scripts/hosting-release.ts'),
      'utf-8'
    )
    expect(runner).toContain('hosting:clone')
  })

  it('re-smokes only a release it actually restored, with no expected entry asset', () => {
    const s = step(RESTORED)
    expect(s.id).toBe('restored_smoke')
    expect(s.if).toContain("steps.rollback.outputs.rolled_back == 'true'")
    expect(s.if).toContain('!cancelled()')
    expect(s.run).toContain('npx tsx scripts/hosting-smoke.ts')
    expect(s.env?.['EXPECTED_INDEX_HTML'] ?? '').toBe('')
  })

  it('files or updates a hosting-rollback issue the way the CDN canary does', () => {
    const s = step(ALERT)
    expect(s.if).toContain('!cancelled()')
    expect(s.if).toContain("steps.smoke.outputs.healthy != 'true'")
    expect(s.run).toContain('--label hosting-rollback')
    expect(s.run).toContain('gh issue comment')
    expect(s.run).toContain('gh issue create')
    expect(s.env?.['GH_TOKEN']).toBe('${{ github.token }}')
    const report = steps.findIndex(s =>
      (s.run ?? '').includes('npx tsx scripts/hosting-release.ts report')
    )
    expect(report).toBeGreaterThan(idx(RESTORED))
    expect(report).toBeLessThan(idx(ALERT))
  })

  it('fails the job loudly with ::error:: when the smoke failed', () => {
    const s = step(FAIL)
    expect(s.if).toContain('!cancelled()')
    expect(s.if).toContain("steps.smoke.outputs.healthy != 'true'")
    expect(s.run).toContain('::error::')
    expect(s.run).toMatch(/exit 1/)
  })

  it('records DORA metrics only after a healthy smoke', () => {
    expect(idx('Record DORA deploy metrics')).toBeGreaterThan(idx(FAIL))
  })

  it('signs in from the production environment, the one the hosting-deploy identity admits (#2984)', () => {
    expect(job.environment).toBe('production')
  })

  it('makes no Cloud Storage call: the hosting-deploy identity has no storage access (#2984)', () => {
    const runs = steps.map(s => s.run ?? '').join('\n')
    expect(runs).not.toMatch(/gcloud storage|gsutil|gs:\/\//)
    expect(raw).not.toMatch(/GCS_BUCKET/)
  })

  it('keeps the DORA record fields, in the step summary and a 90-day artifact (#2984)', () => {
    const record = step('Record DORA deploy metrics')
    for (const field of [
      'timestamp',
      'commitSha',
      'leadTimeSeconds',
      'deploySuccess',
      'version',
      'actor',
      'runId',
    ])
      expect(record.run, field).toContain(`"${field}"`)
    expect(record.run).toContain('GITHUB_STEP_SUMMARY')
    const upload = step('Upload the DORA deploy record')
    expect(upload.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/)
    expect(upload.if).toBe('success()')
    expect(upload.with?.['name']).toBe('dora-deploy-${{ github.run_id }}')
    expect(upload.with?.['retention-days']).toBe(90)
    expect(idx('Upload the DORA deploy record')).toBeGreaterThan(
      idx('Record DORA deploy metrics')
    )
  })

  it('offers an override as a dispatch input and a repo variable', () => {
    for (const trigger of ['workflow_dispatch', 'workflow_call']) {
      const input = wf.on[trigger]?.inputs?.['skip_auto_rollback']
      expect(input?.['type'], trigger).toBe('boolean')
      expect(input?.['default'], trigger).toBe(false)
    }
    const env = job.env?.['AUTO_ROLLBACK'] ?? ''
    expect(env).toContain('inputs.skip_auto_rollback')
    expect(env).toContain("vars.HOSTING_AUTO_ROLLBACK == 'off'")
  })

  it('adds no secrets beyond the existing CI identity', () => {
    const used = new Set(
      [...raw.matchAll(/secrets\.([A-Z_]+)/g)].map(m => m[1])
    )
    expect([...used].sort()).toEqual([
      'GCP_PROJECT_ID',
      'GCP_WORKLOAD_IDENTITY_PROVIDER',
    ])
    expect(raw).toContain('vars.GCP_HOSTING_DEPLOY_SA')
    expect(raw).not.toContain('GCP_SERVICE_ACCOUNT')
  })

  it('can write issues, here and in the release-please caller that caps it', () => {
    expect(job.permissions?.['issues']).toBe('write')
    const rp = parse(
      fs.readFileSync(
        path.resolve(ROOT, '.github/workflows/release-please.yml'),
        'utf-8'
      )
    ) as Workflow
    expect(rp.jobs['deploy']?.permissions?.['issues']).toBe('write')
  })

  it('reads contents only, here and in the caller (#2879)', () => {
    expect(job.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
      issues: 'write',
    })
    const rp = parse(
      fs.readFileSync(
        path.resolve(ROOT, '.github/workflows/release-please.yml'),
        'utf-8'
      )
    ) as Workflow
    expect(rp.jobs['deploy']?.permissions).toEqual(job.permissions)
  })

  it('does not leave a push-capable token in .git/config (#2879)', () => {
    expect(step('Checkout code').with?.['persist-credentials']).toBe(false)
  })

  it('bounds the job so a hung smoke cannot hold the deploy lock forever', () => {
    expect(job['timeout-minutes']).toBeGreaterThanOrEqual(30)
    expect(job['timeout-minutes']).toBeLessThanOrEqual(60)
  })
})

/**
 * The dispatch-only skip of the pre-release smoke (#3604), for when the live
 * CDN or the smoke's fixed test club is what failed, not the build.
 */
describe('deploy.yml pre-release smoke skip (#3604)', () => {
  const INPUT = 'skip_pre_release_smoke'
  const REASON = 'pre_release_smoke_skip_reason'
  const REQUIRE = 'Require a reason to skip the pre-release smoke'

  it('is a dispatch input, off by default, with a reason input', () => {
    const inputs = wf.on['workflow_dispatch']?.inputs
    expect(inputs?.[INPUT]?.['type']).toBe('boolean')
    expect(inputs?.[INPUT]?.['default']).toBe(false)
    expect(inputs?.[REASON]?.['type']).toBe('string')
    expect(inputs?.[REASON]?.['default']).toBe('')
  })

  it('cannot be set by a release: not a workflow_call input, dispatch only', () => {
    expect(wf.on['workflow_call']?.inputs).not.toHaveProperty(INPUT)
    expect(wf.on['workflow_call']?.inputs).not.toHaveProperty(REASON)
    expect(job.env?.['SKIP_PRE_SMOKE']).toBe(
      "${{ github.event_name == 'workflow_dispatch' && inputs.skip_pre_release_smoke == true }}"
    )
    const caller = fs.readFileSync(
      path.resolve(ROOT, '.github/workflows/release-please.yml'),
      'utf-8'
    )
    expect(caller).not.toContain(INPUT)
  })

  it('skips the pre-release smoke and nothing else', () => {
    const conditioned = steps
      .filter(s => (s.if ?? '').includes('SKIP_PRE_SMOKE'))
      .map(s => [s.name, s.if])
    expect(conditioned).toEqual([
      [REQUIRE, "env.SKIP_PRE_SMOKE == 'true'"],
      [PRE_SMOKE, "env.SKIP_PRE_SMOKE != 'true'"],
    ])
    expect(steps[0]?.id).toBe('actor')
    expect(step(SMOKE).if).toBeUndefined()
    expect(step(ROLLBACK).if).not.toContain('SKIP_PRE_SMOKE')
  })

  it('asks for the reason before anything is built or released', () => {
    expect(idx(REQUIRE)).toBeGreaterThan(0)
    expect(idx(REQUIRE)).toBeLessThan(idx(BUILD))
    const s = step(REQUIRE)
    expect(s.env?.['SKIP_REASON']).toBe(
      '${{ inputs.pre_release_smoke_skip_reason }}'
    )
    // Env only: an expression inside the script could inject commands.
    expect(s.run).not.toContain('${{')
  })

  function runRequire(reason: string) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skip-reason-3604-'))
    const summary = path.join(dir, 'summary.md')
    fs.writeFileSync(summary, '')
    const r = spawnSync('bash', ['-e', '-c', step(REQUIRE).run ?? 'exit 99'], {
      cwd: dir,
      encoding: 'utf-8',
      env: {
        PATH: '/usr/bin:/bin',
        SKIP_REASON: reason,
        GITHUB_STEP_SUMMARY: summary,
      },
    })
    const out = {
      status: r.status,
      stdout: r.stdout,
      summary: fs.readFileSync(summary, 'utf-8'),
      files: fs.readdirSync(dir),
    }
    fs.rmSync(dir, { recursive: true, force: true })
    return out
  }

  it('keeps a multi-line reason on one summary line', () => {
    const r = runRequire('down\n## Not a heading\r\nstill down')
    expect(r.status).toBe(0)
    expect(r.summary.split('\n').filter(Boolean)).toEqual([
      '## Pre-release smoke skipped',
      'Reason: down ## Not a heading  still down',
    ])
  })

  it('warns in the input description that the reason is public', () => {
    const input = wf.on['workflow_dispatch']?.inputs?.[REASON]
    expect(input?.['description']).toMatch(/nothing private/i)
  })

  it.each(['', '   ', ' \t\n '])('fails on an empty reason (%j)', reason => {
    const r = runRequire(reason)
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('::error')
    expect(r.summary).toBe('')
  })

  it('writes the reason to the run summary as text, never running it', () => {
    const reason = 'CDN is down $(touch pwned) `id`; "x"'
    const r = runRequire(reason)
    expect(r.status).toBe(0)
    expect(r.summary).toContain('Pre-release smoke skipped')
    expect(r.summary).toContain(reason)
    expect(r.stdout).toContain('::warning')
    expect(r.stdout).not.toContain(reason)
    expect(r.files).toEqual(['summary.md'])
  })
})
