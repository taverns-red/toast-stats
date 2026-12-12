/**
 * Workflow contract: the location census (#3460).
 *
 * A dispatch-only, main-only workflow that counts where club `location` text
 * is still published, as the read-only data reader. These tests prove the
 * workflow and its script never write: no gcloud or gsutil write verb, no
 * write through the Cloud Storage SDK, and no token scope beyond what the
 * reader's sign-in needs.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { prodWriteReasons } from '../prodWriteGuard.js'
import { DATA_READER, EXPECTED } from '../gcpIdentityMap.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  uses?: string
  with?: Record<string, unknown>
  env?: Record<string, string>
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
  default?: string
  required?: boolean
}
interface Workflow {
  on?: { workflow_dispatch?: { inputs?: Record<string, Input> } }
  permissions?: Record<string, string>
  jobs?: Record<string, Job>
}

const ROOT = process.cwd()
const read = (rel: string): string => {
  const p = path.join(ROOT, rel)
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : ''
}

const WRITE =
  /\.(save|upload|delete|deleteFiles|setMetadata|createWriteStream|copy|move|rename|combine|makePublic|makePrivate|setStorageClass|restore|createResumableUpload|iam|acl|setRetentionPeriod|setLabels)\b/

/** The text of `export [async] function name` up to its closing brace. */
const functionBody = (src: string, name: string): string => {
  const start = src.indexOf(`function ${name}(`)
  expect(start, `${name} not found`).toBeGreaterThan(-1)
  return src.slice(start, src.indexOf('\n}\n', start))
}

const source = read('.github/workflows/location-census.yml')
const wf = (source ? parse(source) : {}) as Workflow
const jobs = Object.entries(wf.jobs ?? {})
const census = wf.jobs?.['census']
const steps = census?.steps ?? []
const runs = steps.map(s => s.run ?? '').join('\n')
const authSteps = steps.filter(s =>
  (s.uses ?? '').startsWith('google-github-actions/auth@')
)

const SCRIPTS = ['scripts/location-census.ts', 'scripts/lib/locationCensus.ts']
const scriptSources = SCRIPTS.map(f => [f, read(f)] as const)

describe('location-census.yml: dispatch only, from main (#3460)', () => {
  it('exists', () => {
    expect(source).not.toBe('')
  })

  it('is triggered by workflow_dispatch and nothing else', () => {
    expect(Object.keys((wf.on ?? {}) as object)).toEqual(['workflow_dispatch'])
  })

  it('takes a bucket (staging|prod) and a scope (targeted|all), as choices', () => {
    const inputs = wf.on?.workflow_dispatch?.inputs ?? {}
    expect(inputs['bucket']?.type).toBe('choice')
    expect([...(inputs['bucket']?.options ?? [])].sort()).toEqual([
      'prod',
      'staging',
    ])
    expect(inputs['scope']?.type).toBe('choice')
    expect([...(inputs['scope']?.options ?? [])].sort()).toEqual([
      'all',
      'targeted',
    ])
  })

  it('has one job, the census', () => {
    expect(jobs.map(([n]) => n)).toEqual(['census'])
  })

  it('refuses any ref but main in its first step, before checkout', () => {
    const first = steps[0]
    expect(first?.uses).toBeUndefined()
    expect(first?.env?.['REF']).toBe('${{ github.ref }}')
    expect(first?.run ?? '').toMatch(/"\$\{REF\}" != "refs\/heads\/main"/)
    expect(first?.run ?? '').toMatch(/exit 1/)
    // No `if`: the check runs on every dispatch.
    expect(first?.if).toBeUndefined()
  })

  it('never interpolates a dispatch input into a shell script', () => {
    for (const s of steps) {
      expect(s.run ?? '', s.name).not.toMatch(
        /\$\{\{\s*(github\.event\.)?inputs\./
      )
    }
  })

  it('is bounded', () => {
    expect(Number(census?.['timeout-minutes'])).toBeGreaterThan(0)
    expect(Number(census?.['timeout-minutes'])).toBeLessThanOrEqual(180)
  })
})

describe('location-census.yml: only as the read-only data reader (#3460)', () => {
  it('asks for contents read and the id-token the reader sign-in needs, nothing more', () => {
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(census?.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
    })
    expect(source).not.toMatch(/write-all/)
    expect(source).not.toMatch(/contents:\s*write/)
  })

  it('declares no environment, so the reader binding sees the main-branch subject', () => {
    expect(census).toBeDefined()
    expect(census!.environment).toBeUndefined()
  })

  it('authenticates once, as the data reader', () => {
    expect(authSteps).toHaveLength(1)
    expect(authSteps[0]!.with?.['service_account']).toBe(
      '${{ vars.GCP_DATA_READER_SA }}'
    )
  })

  it('is mapped to the data reader in the identity table', () => {
    expect(EXPECTED['location-census.yml::census']).toBe(DATA_READER)
  })

  it('names no other identity and no secret but the provider', () => {
    for (const v of [
      'GCP_RESTORE_SA',
      'GCP_PIPELINE_SA',
      'GCP_SERVICE_ACCOUNT',
      'GCP_MEDIA_SA',
      'GCP_PREVIEW_SA',
      'GCP_HOSTING_DEPLOY_SA',
    ]) {
      expect(source, v).not.toContain(v)
    }
    const secrets = new Set(
      [...source.matchAll(/secrets\.(\w+)/g)].map(m => m[1])
    )
    expect([...secrets]).toEqual(['GCP_WORKLOAD_IDENTITY_PROVIDER'])
  })
})

describe('location-census: never writes (#3460)', () => {
  it('runs no gcloud, gsutil or CDN write in the workflow', () => {
    expect(runs).not.toMatch(
      /storage\s+(cp|mv|rm|rsync|restore|objects\s+(update|compose))\b/
    )
    expect(runs).not.toMatch(/storage\s+buckets\b/)
    expect(runs).not.toMatch(/\bgsutil\b/)
    expect(runs).not.toMatch(/invalidate-cdn-cache/)
    expect(runs).not.toMatch(/\bgh\s+(issue|pr|label|api|workflow)\b/)
    for (const s of steps) {
      expect(prodWriteReasons(s.run ?? '', s.env ?? {}), s.name).toEqual([])
    }
  })

  it('reads objects only through the census script', () => {
    expect(runs).toMatch(/npx tsx scripts\/location-census\.ts\b/)
    expect(runs).not.toMatch(/storage\s+cat\b/)
  })

  it.each(SCRIPTS)('%s exists', f => {
    expect(read(f)).not.toBe('')
  })

  it('calls no Cloud Storage write, copy, delete or metadata method in the scripts', () => {
    for (const [f, text] of scriptSources) {
      expect(text, f).not.toMatch(WRITE)
      expect(text, f).not.toMatch(/\bgcloud\b|\bgsutil\b|child_process/)
    }
  })

  it('lists with getFiles and reads through the GET-only media helper', () => {
    const cli = read('scripts/location-census.ts')
    expect(cli).toMatch(/censusObjects\(/)
    expect(cli).not.toMatch(/\.download\(/)
    const body = functionBody(read('scripts/lib/gcsMedia.ts'), 'censusObjects')
    expect(body).toMatch(/\.getFiles\(/)
    expect(body).toMatch(/readObjectMedia\(/)
    expect(body).not.toMatch(WRITE)
    expect(body).not.toMatch(/\.download\b|authClient|method:/)
  })

  it('imports only censusObjects from gcsMedia, which also exports write helpers', () => {
    const cli = read('scripts/location-census.ts')
    const imports = [
      ...cli.matchAll(
        /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'[^']*gcsMedia[^']*'/g
      ),
    ]
    expect(imports.map(m => m[1]!.trim())).toEqual(['censusObjects'])
    expect(cli).not.toMatch(/import\s+\*\s+as\s+\w+\s+from\s*'[^']*gcsMedia/)
  })

  it('makes no raw authenticated request in the census, and readObjectMedia sends only a GET', () => {
    for (const f of [
      'scripts/location-census.ts',
      'scripts/lib/locationCensus.ts',
    ]) {
      expect(read(f), f).not.toMatch(/authClient|method:/)
    }
    const body = functionBody(
      read('scripts/lib/gcsMedia.ts'),
      'readObjectMedia'
    )
    expect(body).not.toMatch(/method:/)
  })
})

describe('location-census: outputs are counts and paths only (#3460)', () => {
  it('fills the step summary from the census markdown, never from object text', () => {
    const summarySteps = steps.filter(s =>
      /GITHUB_STEP_SUMMARY/.test(s.run ?? '')
    )
    expect(summarySteps).toHaveLength(1)
    expect(summarySteps[0]!.run).toMatch(
      /cat\s+"?\$\{?OUT\}?\/location-census\.md"?\s*>>\s*"\$GITHUB_STEP_SUMMARY"/
    )
  })

  it('never prints an error message, which can quote the object text', () => {
    // JSON.parse and SDK errors echo their input, so only err.name is safe.
    for (const [f, text] of scriptSources) {
      expect(text, f).not.toMatch(/\.message\b|\.stack\b/)
    }
  })

  it('checks out without leaving the token on the runner', () => {
    const checkouts = steps.filter(s =>
      (s.uses ?? '').startsWith('actions/checkout@')
    )
    expect(checkouts.length).toBeGreaterThan(0)
    for (const s of checkouts) {
      expect(s.with?.['persist-credentials']).toBe(false)
    }
  })

  it('uploads only the census outputs as an artifact', () => {
    const uploads = steps.filter(s =>
      (s.uses ?? '').startsWith('actions/upload-artifact@')
    )
    expect(uploads).toHaveLength(1)
    const files = String(uploads[0]!.with?.['path'] ?? '')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean)
    expect(files.sort()).toEqual([
      '${{ runner.temp }}/location-census/location-census-dates.csv',
      '${{ runner.temp }}/location-census/location-census-objects.csv',
      '${{ runner.temp }}/location-census/location-census.json',
      '${{ runner.temp }}/location-census/location-census.md',
    ])
  })
})
