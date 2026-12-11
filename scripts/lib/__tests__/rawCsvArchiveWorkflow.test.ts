/**
 * Workflow contracts for #3080: the weekly raw-CSV archive, the restore
 * drill, and the drill's staleness alert. Sourced from the YAML so the
 * guards can't drift.
 *
 * raw-csv-archive.yml
 * - weekly schedule plus dispatch, from main only, never overlapping a
 *   pipeline run (it reads what the pipeline writes);
 * - a dry run unless a dispatch sets dry_run=false, or the repository
 *   variable RAW_CSV_ARCHIVE_MODE is `write` on a scheduled run; decided
 *   before sign-in;
 * - signs in once, as the pipeline identity, with no environment.
 *
 * raw-csv-restore-drill.yml
 * - quarterly schedule plus dispatch, from main only;
 * - its own identity, in the restore-drill environment;
 * - a failed drill opens or updates a restore-drill issue and fails.
 *
 * Both: no input in a script, no gcloud/gsutil storage call, the scripts'
 * stdout goes nowhere, and the summary and artifact are count files only.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import {
  EXPECTED,
  PIPELINE,
  RESTORE_DRILL,
  RESTORE_DRILL_ENVIRONMENT,
} from '../gcpIdentityMap.js'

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
  steps?: Step[]
}
interface Input {
  type?: string
  default?: unknown
}
interface Workflow {
  on?: {
    schedule?: Array<{ cron?: string }>
    workflow_dispatch?: { inputs?: Record<string, Input> } | null
  }
  permissions?: Record<string, string>
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean }
  jobs?: Record<string, Job>
}

const read = (rel: string): string => {
  const p = path.join(process.cwd(), rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : ''
}
const load = (rel: string) => {
  const source = read(rel)
  const wf = (source ? parse(source) : {}) as Workflow
  return { source, wf }
}
const stepsOf = (wf: Workflow, job: string): Step[] =>
  wf.jobs?.[job]?.steps ?? []
const authSteps = (steps: Step[]) =>
  steps.filter(s => (s.uses ?? '').startsWith('google-github-actions/auth@'))
const runsOf = (steps: Step[]) => steps.map(s => s.run ?? '').join('\n')

const commonOutputRules = (
  label: string,
  steps: Step[],
  script: RegExp,
  outDir: string,
  countFiles: string[]
) => {
  describe(`${label}: outputs hold counts and paths only (#3080)`, () => {
    it('never interpolates a dispatch input into a shell script', () => {
      for (const s of steps) {
        expect(s.run ?? '', s.name).not.toMatch(
          /\$\{\{\s*(github\.event\.)?inputs\./
        )
      }
    })

    it('sends the script stdout to /dev/null', () => {
      const calls = steps.filter(s => script.test(s.run ?? ''))
      expect(calls.length).toBeGreaterThan(0)
      for (const s of calls)
        expect(s.run ?? '', s.name).toMatch(/> \/dev\/null/)
    })

    it('writes to GCS only through the script: no gcloud or gsutil storage call', () => {
      const runs = runsOf(steps)
      expect(runs).not.toMatch(/\bgsutil\b/)
      expect(runs).not.toMatch(/gcloud\s+storage\b/)
    })

    it('fills the step summary from its count file only', () => {
      for (const s of steps.filter(x =>
        /GITHUB_STEP_SUMMARY/.test(x.run ?? '')
      )) {
        for (const l of (s.run ?? '')
          .split('\n')
          .filter(x => /GITHUB_STEP_SUMMARY/.test(x))) {
          expect(l, s.name).toMatch(
            new RegExp(
              `cat "\\$\\{OUT\\}/(${countFiles.map(f => f.replace('.', '\\.')).join('|')})" >> "\\$GITHUB_STEP_SUMMARY"|echo "[^"$]*" >> "\\$GITHUB_STEP_SUMMARY"`
            )
          )
        }
      }
    })

    it('uploads only the count files', () => {
      const uploads = steps.filter(s =>
        (s.uses ?? '').startsWith('actions/upload-artifact@')
      )
      expect(uploads).toHaveLength(1)
      const files = String(uploads[0]!.with?.['path'] ?? '')
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .sort()
      expect(files).toEqual(
        countFiles.map(f => `\${{ runner.temp }}/${outDir}/${f}`).sort()
      )
    })

    it('checks out without leaving the token on the runner', () => {
      const checkouts = steps.filter(s =>
        (s.uses ?? '').startsWith('actions/checkout@')
      )
      expect(checkouts).toHaveLength(1)
      expect(checkouts[0]!.with?.['persist-credentials']).toBe(false)
    })

    it('refuses any ref but main in its first step, before checkout', () => {
      const first = steps[0]
      expect(first?.uses).toBeUndefined()
      expect(first?.env?.['REF']).toBe('${{ github.ref }}')
      expect(first?.run ?? '').toMatch(/"\$\{REF\}" != "refs\/heads\/main"/)
      expect(first?.run ?? '').toMatch(/exit 1/)
    })
  })
}

// ── raw-csv-archive.yml ──────────────────────────────────────────────────

const archive = load('.github/workflows/raw-csv-archive.yml')
const aSteps = stepsOf(archive.wf, 'archive')
const aJob = archive.wf.jobs?.['archive']

describe('raw-csv-archive.yml: triggers (#3080)', () => {
  it('exists', () => {
    expect(archive.source).not.toBe('')
  })

  it('runs on one weekly schedule and by dispatch, nothing else', () => {
    expect(Object.keys(archive.wf.on ?? {}).sort()).toEqual([
      'schedule',
      'workflow_dispatch',
    ])
    const crons = archive.wf.on?.schedule ?? []
    expect(crons).toHaveLength(1)
    const fields = String(crons[0]!.cron).trim().split(/\s+/)
    expect(fields).toHaveLength(5)
    // Weekly: a fixed weekday, any day of month and month.
    expect(fields[2]).toBe('*')
    expect(fields[3]).toBe('*')
    expect(fields[4]).toMatch(/^[0-6]$/)
  })

  it('takes dry_run (default true) and optional from/to dates', () => {
    const inputs = archive.wf.on?.workflow_dispatch?.inputs ?? {}
    expect(inputs['dry_run']).toMatchObject({ type: 'boolean', default: true })
    expect(inputs['from']).toMatchObject({ type: 'string', default: '' })
    expect(inputs['to']).toMatchObject({ type: 'string', default: '' })
  })

  it('shares the data-pipeline concurrency group and never cancels it', () => {
    expect(archive.wf.concurrency).toEqual({
      group: 'data-pipeline',
      'cancel-in-progress': false,
    })
  })

  it('has one job, bounded in time', () => {
    expect(Object.keys(archive.wf.jobs ?? {})).toEqual(['archive'])
    expect(Number(aJob?.['timeout-minutes'])).toBeGreaterThan(0)
    expect(Number(aJob?.['timeout-minutes'])).toBeLessThanOrEqual(120)
  })
})

describe('raw-csv-archive.yml: dry run unless chosen (#3080)', () => {
  const mode = aSteps.find(s => s.id === 'mode')

  it('decides the mode in the second step, before signing in', () => {
    expect(mode).toBeDefined()
    expect(aSteps.indexOf(mode!)).toBe(1)
    const authAt = aSteps.indexOf(authSteps(aSteps)[0]!)
    expect(aSteps.indexOf(mode!)).toBeLessThan(authAt)
  })

  it('writes on a dispatch only with dry_run=false, compared as a string', () => {
    expect(mode!.env?.['DRY_RUN']).toBe('${{ inputs.dry_run }}')
    expect(mode!.env?.['EVENT']).toBe('${{ github.event_name }}')
    const run = mode!.run ?? ''
    expect(run).toMatch(/"\$\{DRY_RUN\}" = "false"/)
    expect(run).toMatch(/write=true/)
    expect(run).toMatch(/write=false/)
    expect(archive.source).not.toMatch(/inputs\.dry_run\s*[!=]=\s*'/)
  })

  it('writes on a schedule only when RAW_CSV_ARCHIVE_MODE is exactly write', () => {
    expect(mode!.env?.['ARCHIVE_MODE']).toBe('${{ vars.RAW_CSV_ARCHIVE_MODE }}')
    const run = mode!.run ?? ''
    expect(run).toMatch(/"\$\{EVENT\}" = "schedule"/)
    expect(run).toMatch(/"\$\{ARCHIVE_MODE\}" = "write"/)
  })

  it('passes --execute only on a writing run, and the run id and dates always', () => {
    const calls = aSteps.filter(s =>
      /npx tsx scripts\/raw-csv-archive\.ts/.test(s.run ?? '')
    )
    expect(calls).toHaveLength(1)
    const step = calls[0]!
    expect(step.env?.['WRITE']).toBe('${{ steps.mode.outputs.write }}')
    expect(step.env?.['FROM']).toBe('${{ inputs.from }}')
    expect(step.env?.['TO']).toBe('${{ inputs.to }}')
    const run = step.run ?? ''
    expect(run).toMatch(/if \[ "\$\{WRITE\}" = "true" \]; then[\s\S]*--execute/)
    expect(run).toContain('--run-id')
    expect(run.match(/--execute/g)).toHaveLength(1)
  })
})

describe('raw-csv-archive.yml: identity (#3080)', () => {
  it('asks for contents read and id-token, with no environment', () => {
    expect(archive.wf.permissions).toEqual({ contents: 'read' })
    expect(aJob?.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
    })
    expect(aJob?.environment).toBeUndefined()
  })

  it('signs in once, as the pipeline identity', () => {
    const auth = authSteps(aSteps)
    expect(auth).toHaveLength(1)
    expect(auth[0]!.with?.['service_account']).toBe(
      '${{ vars.GCP_PIPELINE_SA }}'
    )
    expect(EXPECTED['raw-csv-archive.yml::archive']).toBe(PIPELINE)
  })
})

commonOutputRules(
  'raw-csv-archive.yml',
  aSteps,
  /npx tsx scripts\/raw-csv-archive\.ts/,
  'raw-csv-archive',
  ['raw-csv-archive.json', 'raw-csv-archive.md', 'raw-csv-archive-dates.csv']
)

// ── raw-csv-restore-drill.yml ────────────────────────────────────────────

const drill = load('.github/workflows/raw-csv-restore-drill.yml')
const dSteps = stepsOf(drill.wf, 'drill')
const dJob = drill.wf.jobs?.['drill']

describe('raw-csv-restore-drill.yml: triggers (#3080)', () => {
  it('exists', () => {
    expect(drill.source).not.toBe('')
  })

  it('runs quarterly (Ron, ADR 0025) and by dispatch, nothing else', () => {
    expect(Object.keys(drill.wf.on ?? {}).sort()).toEqual([
      'schedule',
      'workflow_dispatch',
    ])
    const crons = drill.wf.on?.schedule ?? []
    expect(crons).toHaveLength(1)
    const fields = String(crons[0]!.cron).trim().split(/\s+/)
    expect(fields[2]).toMatch(/^\d+$/)
    expect(fields[3]).toBe('1,4,7,10')
  })

  it('has its own concurrency group', () => {
    expect(drill.wf.concurrency).toEqual({
      group: 'raw-csv-restore-drill',
      'cancel-in-progress': false,
    })
  })

  it('has one job, bounded in time', () => {
    expect(Object.keys(drill.wf.jobs ?? {})).toEqual(['drill'])
    expect(Number(dJob?.['timeout-minutes'])).toBeGreaterThan(0)
    expect(Number(dJob?.['timeout-minutes'])).toBeLessThanOrEqual(60)
  })
})

describe('raw-csv-restore-drill.yml: identity (#3080)', () => {
  it('runs in the restore-drill environment with id-token and issues', () => {
    expect(drill.wf.permissions).toEqual({ contents: 'read' })
    expect(dJob?.environment).toBe(RESTORE_DRILL_ENVIRONMENT)
    expect(RESTORE_DRILL_ENVIRONMENT).toBe('restore-drill')
    expect(dJob?.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
      issues: 'write',
    })
  })

  it('signs in once, as the drill identity', () => {
    const auth = authSteps(dSteps)
    expect(auth).toHaveLength(1)
    expect(auth[0]!.with?.['service_account']).toBe(
      '${{ vars.GCP_RESTORE_DRILL_SA }}'
    )
    expect(EXPECTED['raw-csv-restore-drill.yml::drill']).toBe(RESTORE_DRILL)
  })
})

describe('raw-csv-restore-drill.yml: a failed drill is an alert (#3080)', () => {
  const drillStep = dSteps.find(s =>
    /npx tsx scripts\/raw-csv-restore-drill\.ts/.test(s.run ?? '')
  )

  it('runs the drill script with the run id', () => {
    expect(drillStep).toBeDefined()
    expect(drillStep!.id).toBe('drill')
    expect(drillStep!.run ?? '').toContain('--run-id')
  })

  it('opens or updates a restore-drill issue from the count file when the drill fails', () => {
    const alert = dSteps.find(s =>
      /gh issue (create|comment)/.test(s.run ?? '')
    )
    expect(alert).toBeDefined()
    expect(alert!.if ?? '').toMatch(/failure\(\)/)
    expect(alert!.run ?? '').toMatch(/--label restore-drill/)
    expect(alert!.run ?? '').toMatch(
      /--body-file "\$\{OUT\}\/raw-csv-restore-drill\.md"/
    )
    expect(alert!.env?.['GH_TOKEN']).toBe('${{ github.token }}')
  })
})

commonOutputRules(
  'raw-csv-restore-drill.yml',
  dSteps,
  /npx tsx scripts\/raw-csv-restore-drill\.ts/,
  'raw-csv-restore-drill',
  ['raw-csv-restore-drill.json', 'raw-csv-restore-drill.md']
)

// ── pipeline-freshness-monitor.yml: drill staleness ──────────────────────

describe('pipeline-freshness-monitor.yml: restore drill staleness (#3080)', () => {
  const mon = load('.github/workflows/pipeline-freshness-monitor.yml')
  const job = mon.wf.jobs?.['restore-drill-stale']
  const steps = job?.steps ?? []

  it('has a daily job that checks the last passing drill', () => {
    expect(job).toBeDefined()
    expect(job?.permissions).toEqual({
      contents: 'read',
      actions: 'read',
      issues: 'write',
    })
    const runs = runsOf(steps)
    expect(runs).toMatch(
      /RUNS="repos\/\$\{GH_REPO\}\/actions\/workflows\/raw-csv-restore-drill\.yml\/runs"/
    )
    expect(runs).toMatch(/"\$\{RUNS\}\?branch=main&status=success&per_page=1"/)
    expect(runs).toMatch(/npx tsx scripts\/check-restore-drill-staleness\.ts/)
  })

  it('opens or updates a restore-drill issue and fails when stale', () => {
    const alert = steps.find(s => /gh issue (create|comment)/.test(s.run ?? ''))
    expect(alert?.if ?? '').toMatch(/stale == 'true'/)
    expect(alert?.run ?? '').toMatch(/--label restore-drill/)
    const fail = steps.find(
      s => /exit 1/.test(s.run ?? '') && /stale == 'true'/.test(s.if ?? '')
    )
    expect(fail).toBeDefined()
  })
})
