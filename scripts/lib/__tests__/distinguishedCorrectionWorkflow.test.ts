/**
 * Workflow contract: the Distinguished correction (#3650). It rewrites staged
 * objects, so it is dispatch only, from main, in the data-pipeline group, dry
 * unless asked, and never names the prod bucket. The actor guard is pinned by
 * prodWorkflowActorGuard.test.ts.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { CONFIRM_PHRASE } from '../distinguishedCorrection.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  env?: Record<string, string>
}
interface Job {
  environment?: unknown
  needs?: string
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

  it('joins the data-pipeline group after the queue check, never cancelling', () => {
    expect(wf.concurrency).toBeUndefined()
    expect(job.needs).toBe('preflight')
    expect(job.concurrency).toEqual({
      group: 'data-pipeline',
      'cancel-in-progress': false,
    })
    expect(job.environment).toBeUndefined()
  })

  it('refuses any ref but main before sign-in', () => {
    const at = steps.findIndex(s => s.name === 'Refuse any ref but main')
    const auth = steps.findIndex(s => s.name === 'Authenticate to GCP')
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(auth)
    expect(steps[at]!.run).toContain('refs/heads/main')
  })

  it('executes only with the phrase the tool requires', () => {
    expect(named('Decide dry run or write').run).toContain(CONFIRM_PHRASE)
    expect(named('Correct the listed dates').run).toContain(
      `if [ "\${WRITE}" = "true" ]; then\n  ARGS+=(--execute --confirm "${CONFIRM_PHRASE}")`
    )
  })

  it('names no production bucket, backup bucket or prod edge', () => {
    expect(source).not.toMatch(/toast-stats-data-ca|toast-stats-backups-ca/)
    expect(source).not.toMatch(/toast-stats-cdn-url-map/)
  })

  it('purges only on a writing run', () => {
    expect(named('Purge the staging CDN edge').if).toContain(
      "steps.mode.outputs.write == 'true'"
    )
  })
})
