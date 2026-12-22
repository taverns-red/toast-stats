/**
 * Every prod-capable job in every workflow starts with one identical guard
 * step: a dispatch, or any attempt after the first, fails unless
 * github.triggering_actor is on the list (a re-run keeps the original actor).
 * Prod-capable: a prod environment, a local composite action, or a GCP
 * identity beyond the read-only reader and the preview identity.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { topLevelConjuncts } from '../prodWriteGuard.js'
import { actionsWriteGrants } from '../actionsWritePermission.js'

const ROOT = process.cwd()
const WORKFLOW_DIR = path.resolve(ROOT, '.github/workflows')
const FILES = fs
  .readdirSync(WORKFLOW_DIR)
  .filter(f => f.endsWith('.yml'))
  .sort()
const PROD_ENVIRONMENTS = ['production', 'data-restore', 'restore-drill']
// Identities that cannot write prod: the read-only reader, and the preview
// identity (staging bucket and the staging Hosting target only).
const SAFE_IDENTITY_VARS = ['GCP_DATA_READER_SA', 'GCP_PREVIEW_SA']
// Jobs that only call a reusable workflow. The caller holds no steps, so the
// called workflow's own jobs carry the guard; the callee must be listed here.
const REUSABLE_CALLERS: Record<string, string> = {
  'release-please.yml:deploy': './.github/workflows/deploy.yml',
}
const GUARD_NAME = 'Guard manual and re-run starts by actor'
// Only Ron. The bot is not listed: no workflow grants `actions: write`, so
// nothing dispatches or re-runs these as it (the permissions test below).
const ALLOWED_ACTORS = ['rservant']
const ACTOR_OK = "steps.actor.outcome == 'success'"
const STATUS_FN = /\b(always|cancelled|failure)\(\)/
const unwrap = (v: unknown): string =>
  String(v ?? '')
    .replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, '$1')
    .trim()

interface Step {
  id?: string
  name?: string
  if?: string
  run?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, string>
  'continue-on-error'?: unknown
}
interface Job {
  environment?: string | { name?: string }
  uses?: string
  steps?: Step[]
}
interface Workflow {
  jobs: Record<string, Job>
}

const load = (file: string): Workflow =>
  parse(fs.readFileSync(path.join(WORKFLOW_DIR, file), 'utf-8')) as Workflow

const envName = (job: Job): string | undefined =>
  typeof job.environment === 'string' ? job.environment : job.environment?.name

const isProdCapable = (file: string, job: Job): boolean => {
  const steps = job.steps ?? []
  if (file === 'data-restore-drill.yml') return true
  const env = envName(job)
  if (env && PROD_ENVIRONMENTS.includes(env)) return true
  // A local composite action can sign in or write where this test can't see.
  if (steps.some(s => (s.uses ?? '').startsWith('./'))) return true
  const auths = steps.filter(s =>
    (s.uses ?? '').startsWith('google-github-actions/auth@')
  )
  if (auths.length > 0) {
    return auths.some(s => {
      const vars = [
        ...String(s.with?.service_account ?? '').matchAll(/vars\.(\w+)/g),
      ].map(m => m[1] as string)
      return (
        vars.length === 0 || vars.some(v => !SAFE_IDENTITY_VARS.includes(v))
      )
    })
  }
  const runs = steps.map(s => s.run ?? '').join('\n')
  return (
    /firebase deploy/.test(runs) ||
    /\bgsutil\b/.test(runs) ||
    /gcloud storage (cp|rm|rsync|mv|objects update)\b/.test(runs)
  )
}

const allJobs = FILES.flatMap(file =>
  Object.entries(load(file).jobs).map(([name, job]) => ({ file, name, job }))
)
const prodJobs = allJobs.filter(
  j => j.job.steps && isProdCapable(j.file, j.job)
)

describe('prod workflow actor guard', () => {
  it('scans every workflow and finds the prod-capable jobs', () => {
    expect(FILES.length).toBeGreaterThanOrEqual(25)
    expect(prodJobs.length).toBeGreaterThanOrEqual(20)
    for (const file of [
      'deploy.yml',
      'data-pipeline.yml',
      'data-restore-drill.yml',
      'location-rewrite.yml',
      'gap-district-prune.yml',
      'contact-strip.yml',
      'videos-publish.yml',
      'basemap-build.yml',
      'education-timeline-backfill.yml',
      'education-comparison.yml',
      'gcp-identity-smoke.yml',
      'raw-csv-restore-drill.yml',
    ]) {
      expect(
        prodJobs.some(j => j.file === file),
        file
      ).toBe(true)
    }
  })

  it('names every reusable-workflow caller and the workflow it calls', () => {
    const callers = allJobs.filter(j => j.job.uses)
    expect(
      Object.fromEntries(callers.map(j => [`${j.file}:${j.name}`, j.job.uses]))
    ).toEqual(REUSABLE_CALLERS)
    for (const callee of Object.values(REUSABLE_CALLERS)) {
      const file = path.basename(callee)
      expect(prodJobs.some(j => j.file === file)).toBe(true)
    }
  })

  it.each(prodJobs.map(j => [`${j.file}:${j.name}`, j] as const))(
    '%s starts with the guard step',
    (_label, { job }) => {
      const first = job.steps?.[0]
      expect(first?.name).toBe(GUARD_NAME)
      expect(first?.id).toBe('actor')
      expect(first?.uses).toBeUndefined()
      expect(first?.run).toBeTruthy()
    }
  )

  it.each(prodJobs.map(j => [`${j.file}:${j.name}`, j] as const))(
    '%s guard step cannot be skipped or soft-failed',
    (_label, { job }) => {
      const first = job.steps?.[0] as Step
      expect(first.if).toBeUndefined()
      expect(first['continue-on-error']).toBeUndefined()
    }
  )

  it.each(prodJobs.map(j => [`${j.file}:${j.name}`, j] as const))(
    '%s: every always/cancelled/failure step also needs the guard to have passed',
    (_label, { job }) => {
      const open = (job.steps ?? [])
        .filter(s => STATUS_FN.test(String(s.if ?? '')))
        .filter(s => !topLevelConjuncts(unwrap(s.if)).includes(ACTOR_OK))
        .map(s => s.name)
      expect(open).toEqual([])
    }
  )

  it('grants actions: write in no workflow, so the bot cannot launder a start', () => {
    const offenders = FILES.filter(
      f =>
        actionsWriteGrants(fs.readFileSync(path.join(WORKFLOW_DIR, f), 'utf-8'))
          .length > 0
    )
    expect(offenders).toEqual([])
  })

  describe('actionsWriteGrants', () => {
    const wrap = (top: string, job: string) =>
      `name: x\non: push\n${top}\njobs:\n  a:\n    runs-on: x\n${job}    steps: []\n`
    it.each([
      ['workflow write-all', wrap('permissions: write-all', '')],
      ['job write-all', wrap('', '    permissions: write-all\n')],
      [
        'workflow block map',
        wrap('permissions:\n  actions: write\n  contents: read', ''),
      ],
      ['job flow map', wrap('', '    permissions: { actions: write }\n')],
      [
        'quoted keys and values',
        wrap('', '    permissions:\n      "actions": "write"\n'),
      ],
    ])('flags %s', (_label, text) => {
      expect(actionsWriteGrants(text).length).toBeGreaterThan(0)
    })
    it.each([
      ['no permissions', wrap('', '')],
      ['read-all', wrap('permissions: read-all', '')],
      ['actions read', wrap('permissions:\n  actions: read', '')],
      ['other write', wrap('', '    permissions:\n      contents: write\n')],
      ['empty map', wrap('permissions: {}', '')],
      ['comment only', wrap('# actions: write is banned', '')],
    ])('passes %s', (_label, text) => {
      expect(actionsWriteGrants(text)).toEqual([])
    })
  })

  it('uses one identical guard step everywhere', () => {
    const guards = prodJobs.map(j => JSON.stringify(j.job.steps?.[0]))
    expect(new Set(guards).size).toBe(1)
  })

  it('passes context through env, never interpolated into the script', () => {
    const guard = prodJobs[0]?.job.steps?.[0] as Step
    expect(guard.run).not.toContain('${{')
    expect(guard.env).toEqual({
      EVENT_NAME: '${{ github.event_name }}',
      RUN_ATTEMPT: '${{ github.run_attempt }}',
      TRIGGERING_ACTOR: '${{ github.triggering_actor }}',
    })
  })

  describe('the guard script', () => {
    const script = (prodJobs[0]?.job.steps?.[0] as Step).run ?? ''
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
      expect(run('workflow_dispatch', '1', 'github-actions[bot]')).not.toBe(0)
      expect(run('workflow_dispatch', '1', 'github-actions-bot')).not.toBe(0)
      expect(run('workflow_dispatch', '1', '')).not.toBe(0)
    })

    it('fails a re-run by anyone else', () => {
      expect(run('push', '2', 'someone-else')).not.toBe(0)
      expect(run('push', '2', 'github-actions[bot]')).not.toBe(0)
      expect(run('workflow_dispatch', '3', 'rservant-evil')).not.toBe(0)
    })

    it('treats the allow list as literal names, not patterns', () => {
      expect(run('workflow_dispatch', '1', 'rservan?')).not.toBe(0)
      expect(run('workflow_dispatch', '1', '*')).not.toBe(0)
    })
  })
})
