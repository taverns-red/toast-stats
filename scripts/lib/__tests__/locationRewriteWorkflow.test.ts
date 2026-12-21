/**
 * Workflow contract: the location rewrite (#3460).
 *
 * It rewrites CDN-served prod objects outside the pipeline, so:
 * - it is manual-dispatch only, from main only, and never overlaps a
 *   pipeline run (the data-pipeline concurrency group);
 * - dry run is the default; a write needs dry_run=false AND the typed
 *   confirmation phrase, checked before sign-in;
 * - only a writing run passes --execute and a backup stamp, runs the census
 *   after-check and purges the CDN;
 * - it signs in once, as the pipeline identity;
 * - no input is interpolated into a script, and the step summary and the
 *   artifact are the script's own count files.
 * Sourced from the YAML so the guard cannot drift.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { topLevelConjuncts } from '../prodWriteGuard.js'
import { EXPECTED, PIPELINE } from '../gcpIdentityMap.js'
import { CONFIRM_PHRASE } from '../locationRewrite.js'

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

const source = read('.github/workflows/location-rewrite.yml')
const wf = (source ? parse(source) : {}) as Workflow
const job = wf.jobs?.['rewrite']
const steps = job?.steps ?? []
const runs = steps.map(s => s.run ?? '').join('\n')
const inputs = wf.on?.workflow_dispatch?.inputs ?? {}
const stepRunning = (re: RegExp) => steps.filter(s => re.test(s.run ?? ''))
const WRITE_CLAUSE = "steps.mode.outputs.write == 'true'"

describe('location-rewrite.yml: dispatch only, from main (#3460)', () => {
  it('exists', () => {
    expect(source).not.toBe('')
  })

  it('is triggered by workflow_dispatch and nothing else', () => {
    expect(Object.keys((wf.on ?? {}) as object)).toEqual(['workflow_dispatch'])
  })

  it('has one job, the rewrite, bounded in time', () => {
    expect(Object.keys(wf.jobs ?? {})).toEqual(['rewrite'])
    expect(Number(job?.['timeout-minutes'])).toBeGreaterThan(0)
    expect(Number(job?.['timeout-minutes'])).toBeLessThanOrEqual(360)
  })

  it('shares the data-pipeline concurrency group and never cancels it', () => {
    expect(wf.concurrency).toEqual({
      group: 'data-pipeline',
      'cancel-in-progress': false,
    })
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

describe('location-rewrite.yml: dry run unless confirmed (#3460)', () => {
  it('takes from/to dates, a families choice, dry_run (default true) and a confirmation', () => {
    expect(inputs['from']?.type).toBe('string')
    expect(inputs['to']?.type).toBe('string')
    expect(inputs['families']).toMatchObject({
      type: 'choice',
      default: 'all',
    })
    expect([...(inputs['families']?.options ?? [])].sort()).toEqual([
      'all',
      'analytics',
      'district',
      'reports',
      'revisions',
    ])
    expect(inputs['dry_run']).toMatchObject({ type: 'boolean', default: true })
    expect(inputs['confirm']?.type).toBe('string')
    expect(inputs['confirm']?.default ?? '').toBe('')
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
    expect(run).toContain(`"${CONFIRM_PHRASE}"`)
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
      /scripts\/location-rewrite\.ts\b(?!.*--check-census)/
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

  it('runs the census after-check and the CDN purge only on a writing run', () => {
    const gated = [
      ...stepRunning(/scripts\/location-census\.ts\b/),
      ...stepRunning(/--check-census\b/),
      ...stepRunning(/invalidate-cdn-cache/),
      ...steps.filter(s => (s.uses ?? '').includes('setup-gcloud')),
    ]
    expect(gated.length).toBe(4)
    for (const s of gated) {
      expect(topLevelConjuncts(s.if ?? ''), s.name).toContain(WRITE_CLAUSE)
    }
  })

  it('verifies with the read-only census on prod, and fails when text remains', () => {
    const [census] = stepRunning(/scripts\/location-census\.ts\b/)
    expect(census!.run).toMatch(/--bucket prod\b/)
    expect(census!.run).toMatch(/--scope targeted\b/)
    const [check] = stepRunning(/--check-census\b/)
    expect(check!['continue-on-error']).toBeUndefined()
    const order = (s: Step | undefined) => steps.indexOf(s!)
    const [rewrite] = stepRunning(
      /scripts\/location-rewrite\.ts\b(?!.*--check-census)/
    )
    expect(order(rewrite)).toBeLessThan(order(census))
    expect(order(census)).toBeLessThan(order(check))
  })

  it('purges the whole CDN url map after the rewrite, even if the census fails', () => {
    const [purge] = stepRunning(/invalidate-cdn-cache/)
    expect(purge!.run).toMatch(
      /gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path '\/\*'/
    )
    const [rewrite] = stepRunning(
      /scripts\/location-rewrite\.ts\b(?!.*--check-census)/
    )
    expect(steps.indexOf(purge!)).toBeGreaterThan(steps.indexOf(rewrite!))
    expect(purge!.if ?? '').toMatch(/steps\.rewrite\.outcome == 'success'/)
    expect(purge!.if ?? '').toMatch(/steps\.rewrite\.outcome == 'failure'/)
    expect(purge!.if ?? '').not.toMatch(/steps\.(census|check)/)
  })
})

describe('location-rewrite.yml: identity (#3460)', () => {
  it('asks for contents read and the id-token the sign-in needs, nothing more', () => {
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(job?.permissions).toEqual({ contents: 'read', 'id-token': 'write' })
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
    expect(EXPECTED['location-rewrite.yml::rewrite']).toBe(PIPELINE)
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

describe('location-rewrite.yml: outputs are counts and paths only (#3460)', () => {
  it('fills the step summary from the count files only', () => {
    const summary = steps.filter(s => /GITHUB_STEP_SUMMARY/.test(s.run ?? ''))
    expect(summary.length).toBeGreaterThan(0)
    for (const s of summary) {
      const lines = (s.run ?? '')
        .split('\n')
        .filter(l => /GITHUB_STEP_SUMMARY/.test(l))
      for (const l of lines) {
        expect(l, s.name).toMatch(
          /cat "\$\{OUT\}\/(location-rewrite|location-census|location-census-check)\.md" >> "\$GITHUB_STEP_SUMMARY"|echo "[^"$]*" >> "\$GITHUB_STEP_SUMMARY"/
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
      '${{ runner.temp }}/location-rewrite/location-census-check.md',
      '${{ runner.temp }}/location-rewrite/location-census-dates.csv',
      '${{ runner.temp }}/location-rewrite/location-census-objects.csv',
      '${{ runner.temp }}/location-rewrite/location-census.json',
      '${{ runner.temp }}/location-rewrite/location-census.md',
      '${{ runner.temp }}/location-rewrite/location-rewrite-objects.csv',
      '${{ runner.temp }}/location-rewrite/location-rewrite.json',
      '${{ runner.temp }}/location-rewrite/location-rewrite.md',
    ])
  })

  it("sends the scripts' stdout nowhere but /dev/null", () => {
    for (const s of stepRunning(
      /npx tsx scripts\/location-(rewrite|census)\.ts/
    )) {
      expect(s.run ?? '', s.name).toMatch(/> \/dev\/null/)
    }
  })
})
