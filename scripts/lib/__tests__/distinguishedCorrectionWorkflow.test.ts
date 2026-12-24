/**
 * Workflow contract: the Distinguished correction (#3650). It only reads, so it
 * is dispatch only, from main, in its own group, refuses a writing run and
 * never names the prod bucket. The actor guard is pinned by
 * prodWorkflowActorGuard.test.ts.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { DATA_READER, EXPECTED } from '../gcpIdentityMap.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  env?: Record<string, string>
  'timeout-minutes'?: number
}
interface Job {
  environment?: unknown
  needs?: string
  'timeout-minutes'?: number
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean }
  steps?: Step[]
}
interface Workflow {
  on?: {
    workflow_dispatch?: { inputs?: Record<string, { default?: unknown }> }
  }
  concurrency?: unknown
  jobs?: Record<string, Job>
}

const source = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/correct-distinguished.yml'),
  'utf-8'
)
const wf = parse(source) as Workflow
const job = wf.jobs!['correct']!
const steps = job.steps!
const named = (name: string) => steps.find(s => s.name === name)!

describe('correct-distinguished.yml (#3650)', () => {
  it('is triggered by workflow_dispatch and nothing else', () => {
    expect(Object.keys(wf.on!)).toEqual(['workflow_dispatch'])
  })

  it('defaults to a dry run', () => {
    expect(wf.on!.workflow_dispatch!.inputs!['dry_run']!.default).toBe(true)
  })

  // It only reads, and reads are pinned to a generation, so it must not sit
  // in the group a daily run waits on for up to the whole timeout.
  it('has its own group, never cancelling and never the daily one', () => {
    expect(wf.concurrency).toBeUndefined()
    expect(Object.keys(wf.jobs!)).toEqual(['correct'])
    expect(job.concurrency).toEqual({
      group: 'correct-distinguished',
      'cancel-in-progress': false,
    })
    expect(job.environment).toBeUndefined()
    expect(source).not.toContain('--workflow data-pipeline.yml')
  })

  it('refuses any ref but main before sign-in', () => {
    const at = steps.findIndex(s => s.name === 'Refuse any ref but main')
    const auth = steps.findIndex(
      s => s.name === 'Authenticate to GCP as the read-only data reader'
    )
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(auth)
    expect(steps[at]!.run).toContain('refs/heads/main')
  })

  it('refuses a writing run before sign-in', () => {
    const decide = named('Refuse a writing run')
    expect(decide.run).toMatch(/DRY_RUN.*!= "true"/)
    expect(decide.run).toContain('#3650')
    expect(decide.run).toContain('promotion path')
    expect(steps.indexOf(decide)).toBeLessThan(
      steps.indexOf(named('Authenticate to GCP as the read-only data reader'))
    )
    expect(source).not.toMatch(/--execute|invalidate-cdn-cache/)
  })

  it('signs in as the read-only data reader only', () => {
    expect(EXPECTED['correct-distinguished.yml::correct']).toBe(DATA_READER)
    expect(source).not.toContain('GCP_PIPELINE_SA')
  })

  it('offers control mode', () => {
    expect(wf.on!.workflow_dispatch!.inputs!['control']!.default).toBe(false)
    expect(named('Check the dates').run).toContain('--control')
  })

  it('reports after a timeout that leaves the job time to do so', () => {
    const run = named('Check the dates')
    expect(run['timeout-minutes']).toBeLessThan(job['timeout-minutes']!)
    expect(named('Write the step summary').if).toContain('!cancelled()')
  })

  it('names no production bucket, backup bucket or prod edge', () => {
    expect(source).not.toMatch(/toast-stats-data-ca|toast-stats-backups-ca/)
    expect(source).not.toMatch(/toast-stats-cdn-url-map/)
  })
})
