/**
 * Workflow contracts for #3080: the restore drill and its staleness alert.
 * Sourced from the YAML so the guards can't drift.
 *
 * raw-csv-restore-drill.yml
 * - quarterly schedule plus dispatch, from main only;
 * - its own identity, in the restore-drill environment;
 * - a failed drill opens or updates a restore-drill issue and fails;
 * - no input in a script, no gcloud/gsutil storage call, the script's
 *   stdout goes nowhere, and the summary and artifact are count files only.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import {
  EXPECTED,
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

    it('refuses any ref but main right after the actor guard, before checkout', () => {
      const first = steps[1]
      expect(first?.uses).toBeUndefined()
      expect(first?.env?.['REF']).toBe('${{ github.ref }}')
      expect(first?.run ?? '').toMatch(/"\$\{REF\}" != "refs\/heads\/main"/)
      expect(first?.run ?? '').toMatch(/exit 1/)
    })
  })
}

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
