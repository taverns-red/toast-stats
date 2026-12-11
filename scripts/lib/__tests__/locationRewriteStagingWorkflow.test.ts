/**
 * Workflow contract: the location rewrite's staging target (#3529).
 *
 * The steps' own shell runs here with stub `npx` and `gcloud`, so these
 * check what each target actually runs:
 * - `target` is a prod/staging choice, default prod;
 * - each target has its own confirmation phrase, and neither one lets the
 *   other target write;
 * - a prod run passes exactly the arguments it did before #3529;
 * - a staging run passes --bucket staging --no-backup and no backup stamp,
 *   checks with the staging census, and purges the staging CDN url map only
 *   (toast-stats-cdn-staging-url-map, ADR-007 addendum).
 */

import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parse } from 'yaml'
import { CONFIRM_PHRASE, STAGING_CONFIRM_PHRASE } from '../locationRewrite.js'
import { writeStubExecutable } from './stubExecutable.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  env?: Record<string, string>
}
interface Input {
  type?: string
  options?: string[]
  default?: unknown
}
interface Workflow {
  on?: { workflow_dispatch?: { inputs?: Record<string, Input> } }
  jobs?: Record<string, { steps?: Step[] }>
}

const source = fs.readFileSync(
  path.join(process.cwd(), '.github/workflows/location-rewrite.yml'),
  'utf-8'
)
const wf = parse(source) as Workflow
const steps = wf.jobs?.['rewrite']?.steps ?? []
const inputs = wf.on?.workflow_dispatch?.inputs ?? {}
const stepRunning = (re: RegExp) => steps.filter(s => re.test(s.run ?? ''))

const mode = steps.find(s => s.id === 'mode')!
const [rewrite] = stepRunning(
  /scripts\/location-rewrite\.ts\b(?!.*--check-census)/
)
const [census] = stepRunning(/scripts\/location-census\.ts\b/)
const [purge] = stepRunning(/invalidate-cdn-cache/)

interface Ran {
  status: number | null
  calls: string[]
  outputs: Record<string, string>
  out: string
}

/** Run a step's shell as Actions does, with stub npx and gcloud on PATH. */
function runStep(step: Step, env: Record<string, string>): Ran {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loc-3529-'))
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  const calls = path.join(dir, 'calls.log')
  for (const tool of ['npx', 'gcloud']) {
    writeStubExecutable(
      path.join(bin, tool),
      `printf '%s\\n' "${tool} $*" >> "${calls}"\n`
    )
  }
  const output = path.join(dir, 'output')
  fs.writeFileSync(output, '')
  const r = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run ?? ''],
    {
      env: {
        PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
        ...env,
      },
      encoding: 'utf-8',
    }
  )
  const read = (f: string) =>
    fs.existsSync(f) ? fs.readFileSync(f, 'utf-8') : ''
  const outputs = Object.fromEntries(
    read(output)
      .split('\n')
      .filter(Boolean)
      .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
  )
  const result = {
    status: r.status,
    calls: read(calls).split('\n').filter(Boolean),
    outputs,
    out: path.join(dir, 'location-rewrite'),
  }
  fs.rmSync(dir, { recursive: true, force: true })
  return result
}

describe('location-rewrite.yml: target input (#3529)', () => {
  it('is a choice of prod or staging, default prod', () => {
    expect(inputs['target']).toMatchObject({ type: 'choice', default: 'prod' })
    expect([...(inputs['target']?.options ?? [])].sort()).toEqual([
      'prod',
      'staging',
    ])
  })

  it('reaches the mode step from the input, and later steps from the mode output', () => {
    expect(mode.env?.['TARGET']).toBe('${{ inputs.target }}')
    for (const s of [rewrite, census, purge]) {
      expect(s?.env?.['TARGET'], s?.name).toBe(
        '${{ steps.mode.outputs.target }}'
      )
    }
  })
})

describe('location-rewrite.yml: one phrase per target (#3529)', () => {
  const decide = (target: string, dryRun: string, confirm: string) =>
    runStep(mode, { TARGET: target, DRY_RUN: dryRun, CONFIRM: confirm })

  it('writes prod only with the prod phrase', () => {
    const r = decide('prod', 'false', CONFIRM_PHRASE)
    expect(r.status).toBe(0)
    expect(r.outputs).toMatchObject({ write: 'true', target: 'prod' })
    expect(decide('prod', 'false', STAGING_CONFIRM_PHRASE).status).toBe(1)
  })

  it('writes staging only with the staging phrase', () => {
    const r = decide('staging', 'false', STAGING_CONFIRM_PHRASE)
    expect(r.status).toBe(0)
    expect(r.outputs).toMatchObject({ write: 'true', target: 'staging' })
    const wrong = decide('staging', 'false', CONFIRM_PHRASE)
    expect(wrong.status).toBe(1)
    expect(wrong.outputs['write']).toBeUndefined()
  })

  it('is a dry run for either target unless dry_run is false', () => {
    for (const t of ['prod', 'staging']) {
      const r = decide(t, 'true', '')
      expect(r.status).toBe(0)
      expect(r.outputs).toMatchObject({ write: 'false', target: t })
    }
  })

  it('refuses any other target', () => {
    expect(decide('toast-stats-data-ca', 'true', '').status).toBe(1)
    expect(decide('', 'true', '').status).toBe(1)
  })
})

describe('location-rewrite.yml: what each target runs (#3529)', () => {
  const base = {
    FROM: '2026-10-11',
    TO: '2026-10-11',
    FAMILIES: 'all',
    STAMP: '20261210T120000Z',
  }

  it('passes prod exactly the arguments it did before', () => {
    const r = runStep(rewrite!, { ...base, TARGET: 'prod', WRITE: 'true' })
    expect(r.status).toBe(0)
    expect(r.calls).toEqual([
      `npx tsx scripts/location-rewrite.ts --from 2026-10-11 --to 2026-10-11 --families all --out-dir ${r.out} --execute --confirm ${CONFIRM_PHRASE} --backup-stamp 20261210T120000Z`,
    ])
    const dry = runStep(rewrite!, { ...base, TARGET: 'prod', WRITE: 'false' })
    expect(dry.calls).toEqual([
      `npx tsx scripts/location-rewrite.ts --from 2026-10-11 --to 2026-10-11 --families all --out-dir ${dry.out}`,
    ])
  })

  it('passes staging its bucket, --no-backup and its phrase, and no backup stamp', () => {
    const r = runStep(rewrite!, { ...base, TARGET: 'staging', WRITE: 'true' })
    expect(r.status).toBe(0)
    expect(r.calls).toHaveLength(1)
    const call = r.calls[0]!
    expect(call).toContain('--bucket staging --no-backup')
    expect(call).toContain(`--execute --confirm ${STAGING_CONFIRM_PHRASE}`)
    expect(call).not.toContain('--backup-stamp')
    expect(call).not.toContain(CONFIRM_PHRASE)
    const dry = runStep(rewrite!, {
      ...base,
      TARGET: 'staging',
      WRITE: 'false',
    })
    expect(dry.calls[0]).toContain('--bucket staging --no-backup')
    expect(dry.calls[0]).not.toContain('--execute')
  })

  it('runs the census on the bucket it rewrote', () => {
    const prod = runStep(census!, { FROM: '', TO: '', TARGET: 'prod' })
    expect(prod.calls).toHaveLength(1)
    expect(prod.calls[0]).toMatch(/--bucket prod --scope targeted/)
    const staging = runStep(census!, { FROM: '', TO: '', TARGET: 'staging' })
    expect(staging.calls).toHaveLength(1)
    expect(staging.calls[0]).toMatch(/--bucket staging --scope targeted/)
    expect(runStep(census!, { FROM: '', TO: '', TARGET: 'x' }).status).toBe(1)
  })

  it('passes the run dates through to the census, for both targets', () => {
    for (const t of ['prod', 'staging']) {
      const r = runStep(census!, {
        FROM: '2026-10-11',
        TO: '2026-10-12',
        TARGET: t,
      })
      expect(r.status, t).toBe(0)
      expect(r.calls, t).toEqual([
        `npx tsx scripts/location-census.ts --bucket ${t} --scope targeted --from 2026-10-11 --to 2026-10-12 --out-dir ${r.out}`,
      ])
    }
  })

  it('purges only the CDN that serves the bucket it rewrote', () => {
    const gcloud = (calls: string[]) =>
      calls.filter(c => c.startsWith('gcloud compute'))
    const prod = runStep(purge!, { TARGET: 'prod' })
    expect(prod.status).toBe(0)
    expect(gcloud(prod.calls)).toEqual([
      'gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-url-map --path /* --async',
    ])
    const staging = runStep(purge!, { TARGET: 'staging' })
    expect(staging.status).toBe(0)
    expect(gcloud(staging.calls)).toEqual([
      'gcloud compute url-maps invalidate-cdn-cache toast-stats-cdn-staging-url-map --path /* --async',
    ])
    expect(runStep(purge!, { TARGET: 'x' }).status).toBe(1)
  })
})
