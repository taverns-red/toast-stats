/**
 * Workflow contract: manual and re-run starts of the prod workflows are
 * limited to an allow list of actors.
 *
 * deploy.yml, data-pipeline.yml and data-restore-drill.yml can be dispatched
 * by hand, and their environments check only the branch. Every prod-writing
 * job therefore starts with a guard step: a dispatch, or any attempt after
 * the first, fails unless github.triggering_actor is on the list (a re-run
 * keeps the original `actor`, so `actor` proves nothing). First attempts of
 * the release-please workflow_call path are unaffected.
 *
 * A job is prod-writing when it declares a prod environment, signs in as any
 * identity but the read-only data reader, runs `firebase deploy`, or writes
 * with `gcloud storage`. The drill workflow is guarded wholesale.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'

const ROOT = process.cwd()
const FILES = ['deploy.yml', 'data-pipeline.yml', 'data-restore-drill.yml']
const PROD_ENVIRONMENTS = ['production', 'data-restore', 'restore-drill']
const GUARD_NAME = 'Guard manual and re-run starts by actor'
const ALLOWED_ACTORS = ['rservant', 'github-actions[bot]']

interface Step {
  id?: string
  name?: string
  run?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, string>
}
interface Job {
  environment?: string | { name?: string }
  steps: Step[]
}
interface Workflow {
  jobs: Record<string, Job>
}

const load = (file: string): Workflow =>
  parse(
    fs.readFileSync(path.resolve(ROOT, '.github/workflows', file), 'utf-8')
  ) as Workflow

const envName = (job: Job): string | undefined =>
  typeof job.environment === 'string' ? job.environment : job.environment?.name

const isProdWriting = (file: string, job: Job): boolean => {
  if (file === 'data-restore-drill.yml') return true
  const env = envName(job)
  if (env && PROD_ENVIRONMENTS.includes(env)) return true
  const runs = job.steps.map(s => s.run ?? '').join('\n')
  if (/firebase deploy/.test(runs)) return true
  if (/gcloud storage (cp|rm|rsync|mv)\b/.test(runs)) return true
  return job.steps.some(
    s =>
      (s.uses ?? '').startsWith('google-github-actions/auth@') &&
      !String(s.with?.service_account ?? '').includes('GCP_DATA_READER_SA')
  )
}

const prodJobs = FILES.flatMap(file =>
  Object.entries(load(file).jobs)
    .filter(([, job]) => isProdWriting(file, job))
    .map(([name, job]) => ({ file, name, job }))
)

describe('prod workflow actor guard', () => {
  it('finds the prod-writing jobs in all three workflows', () => {
    expect(prodJobs.length).toBeGreaterThanOrEqual(10)
    for (const file of FILES) {
      expect(prodJobs.some(j => j.file === file)).toBe(true)
    }
  })

  it.each(prodJobs.map(j => [`${j.file}:${j.name}`, j] as const))(
    '%s starts with the guard step',
    (_label, { job }) => {
      const first = job.steps[0]
      expect(first?.name).toBe(GUARD_NAME)
      expect(first?.id).toBe('actor')
      expect(first?.uses).toBeUndefined()
      expect(first?.run).toBeTruthy()
    }
  )

  it('uses one identical guard step everywhere', () => {
    const guards = prodJobs.map(j => JSON.stringify(j.job.steps[0]))
    expect(new Set(guards).size).toBe(1)
  })

  it('passes context through env, never interpolated into the script', () => {
    const guard = prodJobs[0]?.job.steps[0] as Step
    expect(guard.run).not.toContain('${{')
    expect(guard.env).toEqual({
      EVENT_NAME: '${{ github.event_name }}',
      RUN_ATTEMPT: '${{ github.run_attempt }}',
      TRIGGERING_ACTOR: '${{ github.triggering_actor }}',
    })
  })

  describe('the guard script', () => {
    const script = (prodJobs[0]?.job.steps[0] as Step).run ?? ''
    const run = (event: string, attempt: string, actor: string) =>
      spawnSync('sh', ['-c', script], {
        env: {
          PATH: process.env.PATH,
          EVENT_NAME: event,
          RUN_ATTEMPT: attempt,
          TRIGGERING_ACTOR: actor,
        },
      }).status

    it('lets a first-attempt automatic run through for any actor', () => {
      expect(run('push', '1', 'someone-else')).toBe(0)
      expect(run('schedule', '1', 'github-actions[bot]')).toBe(0)
    })

    it.each(ALLOWED_ACTORS)('lets %s dispatch and re-run', actor => {
      expect(run('workflow_dispatch', '1', actor)).toBe(0)
      expect(run('push', '2', actor)).toBe(0)
    })

    it('fails a dispatch by anyone else', () => {
      expect(run('workflow_dispatch', '1', 'someone-else')).not.toBe(0)
      expect(run('workflow_dispatch', '1', 'github-actions-bot')).not.toBe(0)
      expect(run('workflow_dispatch', '1', '')).not.toBe(0)
    })

    it('fails a re-run by anyone else', () => {
      expect(run('push', '2', 'someone-else')).not.toBe(0)
      expect(run('workflow_dispatch', '3', 'rservant-evil')).not.toBe(0)
    })

    it('treats the allow list as literal names, not patterns', () => {
      expect(run('workflow_dispatch', '1', 'github-actions' + 'b')).not.toBe(0)
    })
  })
})
