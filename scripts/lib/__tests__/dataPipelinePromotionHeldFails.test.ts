/**
 * Workflow contract: a held promotion turns the run red (#3491).
 *
 * On 2026-12-06 a daily run held promotion at the completeness gate and
 * still ended green; only the 36-hour heartbeat noticed. Now the
 * promotion-held decision (scripts/promotion-alert.ts, which also covers a
 * held revision index and a prod-behind month end) is a `pipeline` job
 * output, and a separate final job fails when it is 'true'.
 *
 * The red job lives outside `pipeline` on purpose: place-reports,
 * education-rollup and promote-reports need `pipeline` to succeed, and they
 * must keep running on a day whose other dates promoted. Nothing needs the
 * red job, so it delays and skips nothing.
 */

import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { topLevelConjuncts } from '../prodWriteGuard.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  env?: Record<string, string>
  'continue-on-error'?: boolean | string
}
interface Job {
  if?: string
  needs?: string | string[]
  outputs?: Record<string, string>
  permissions?: Record<string, string>
  steps?: Step[]
}

const source = fs.readFileSync(
  path.resolve(process.cwd(), '.github/workflows/data-pipeline.yml'),
  'utf-8'
)
const workflow = parse(source) as { jobs: Record<string, Job> }
const pipeline = workflow.jobs['pipeline']!
const steps = pipeline.steps ?? []
const byId = (id: string) => steps.find(s => s.id === id)
const RED_JOB = 'promotion-held'
const red = workflow.jobs[RED_JOB]

const needsOf = (j: Job): string[] =>
  j.needs === undefined ? [] : Array.isArray(j.needs) ? j.needs : [j.needs]

describe('the promotion-held decision is a pipeline output (#3491)', () => {
  it('exports the alert step’s blocked verdict and title', () => {
    expect(pipeline.outputs?.promotion_held).toBe(
      '${{ steps.promoalert.outputs.blocked }}'
    )
    expect(pipeline.outputs?.promotion_held_title).toBe(
      '${{ steps.promoalert.outputs.title }}'
    )
  })

  it('the alert step still skips a deliberate staging-only run', () => {
    expect(topLevelConjuncts(byId('promoalert')?.if ?? '')).toContain(
      "steps.mode.outputs.skip_promotion != 'true'"
    )
  })

  it('feeds the alert the held revision indexes and prod-behind month ends', () => {
    const alert = byId('promoalert')?.env ?? {}
    const promote = byId('promotemanifest')?.env ?? {}
    const daily = byId('daily-process')?.env ?? {}
    expect(alert.REVISION_INDEXES_HELD_FILE).toBeTruthy()
    expect(promote.REVISION_INDEXES_HELD_FILE).toBe(
      alert.REVISION_INDEXES_HELD_FILE
    )
    expect(alert.PROD_BEHIND_FILE).toBeTruthy()
    expect(daily.PROD_BEHIND_FILE).toBe(alert.PROD_BEHIND_FILE)
  })

  it('a GitHub API error filing the issue does not fail the pipeline job', () => {
    // The red job carries the signal; a failed pipeline job would skip
    // promote-reports, which moves v1/latest.json.
    for (const name of [
      'Ensure promotion-held label exists',
      'File or refresh promotion-held issue',
    ]) {
      const step = steps.find(s => s.name === name)
      expect(step?.['continue-on-error'], name).toBe(true)
    }
  })
})

describe('the red job (#3491)', () => {
  it('exists, needs only the pipeline job, and runs only on a hold', () => {
    expect(red).toBeDefined()
    expect(needsOf(red!)).toEqual(['pipeline'])
    const conjuncts = topLevelConjuncts(red!.if ?? '')
    expect(conjuncts).toContain(
      "needs.pipeline.outputs.promotion_held == 'true'"
    )
    expect(conjuncts).toContain(
      "needs.pipeline.outputs.skip_promotion != 'true'"
    )
  })

  it('no other job needs it, so it holds back nothing downstream', () => {
    for (const [name, j] of Object.entries(workflow.jobs)) {
      expect(needsOf(j), name).not.toContain(RED_JOB)
    }
  })

  it('writes nothing: read-only permissions and no gh or gcloud call', () => {
    expect(red!.permissions).toEqual({ contents: 'read' })
    const body = (red!.steps ?? []).map(s => s.run ?? '').join('\n')
    expect(body).not.toMatch(/\bgh\b|gcloud|gsutil/)
  })

  it('its step exits 1 with an error that names the alert title', () => {
    const step = (red!.steps ?? []).find(s => s.run)
    expect(step).toBeDefined()
    // The title reaches the script through env, never inline.
    expect(step!.run).not.toContain('${{')
    const r = spawnSync('bash', ['-c', step!.run!], {
      encoding: 'utf-8',
      env: {
        ...process.env,
        ...Object.fromEntries(Object.keys(step!.env ?? {}).map(k => [k, ''])),
        HELD_TITLE: '🚫 Promotion held — prod stale (completeness gate)',
        GITHUB_STEP_SUMMARY: '/dev/null',
      },
    })
    expect(r.status).toBe(1)
    expect(r.stdout).toMatch(/::error[^:]*::.*completeness gate/)
    expect(step!.env?.HELD_TITLE).toBe(
      '${{ needs.pipeline.outputs.promotion_held_title }}'
    )
  })
})
