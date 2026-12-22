/**
 * Workflow contract: the one-time education collection (#3619). Manual and
 * main only, staging unless `publish` is ticked, the comparison folder only,
 * the pipeline identity, the data-pipeline concurrency group.
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'
import { prodWriteReasons, topLevelConjuncts } from '../prodWriteGuard.js'
import { EXPECTED, PIPELINE } from '../gcpIdentityMap.js'

interface Step {
  name?: string
  id?: string
  if?: string
  run?: string
  uses?: string
  env?: Record<string, string>
  with?: Record<string, unknown>
}
interface Workflow {
  on: Record<string, { inputs?: Record<string, Record<string, unknown>> }>
  permissions?: Record<string, string>
  concurrency?: unknown
  env?: Record<string, string>
  jobs: Record<
    string,
    {
      permissions?: Record<string, string>
      environment?: unknown
      steps: Step[]
    }
  >
}

const FILE = path.resolve(
  process.cwd(),
  '.github/workflows/education-comparison.yml'
)
const raw = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf-8') : ''
const wf = (raw ? parse(raw) : { on: {}, jobs: {} }) as Workflow
const job = wf.jobs['collect']
const steps = job?.steps ?? []
const runs = steps.map(s => s.run ?? '').join('\n')
const at = (re: RegExp) => steps.findIndex(s => re.test(s.run ?? ''))

describe('education-comparison.yml (#3619)', () => {
  it('is dispatch only, with one publish box, off by default', () => {
    expect(Object.keys(wf.on)).toEqual(['workflow_dispatch'])
    const inputs = wf.on['workflow_dispatch']?.inputs ?? {}
    expect(Object.keys(inputs)).toEqual(['publish'])
    expect(inputs['publish']).toMatchObject({ type: 'boolean', default: false })
  })

  it('shares the data-pipeline concurrency group and never cancels it', () => {
    expect(wf.concurrency).toEqual({
      group: 'data-pipeline',
      'cancel-in-progress': false,
    })
  })

  it('asks for the least permissions and refuses any ref but main', () => {
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(job?.permissions).toEqual({ contents: 'read', 'id-token': 'write' })
    expect(steps[1]?.run).toMatch(/"\$\{REF\}" != "refs\/heads\/main"/)
    expect(EXPECTED['education-comparison.yml::collect']).toBe(PIPELINE)
  })

  it('collects 2025-2026 only, never through the ledger history command', () => {
    expect(wf.env?.['PROGRAM_YEAR']).toBe('2025-2026')
    expect(runs).toContain('collect-education-comparison')
    expect(raw).not.toContain('backfill-education-ledger')
    expect(raw).not.toContain('raw-education-ledger')
  })

  it('resumes from the private folder before collecting, then saves it', () => {
    const resume = at(
      /gcloud storage rsync -r "gs:\/\/\$\{RAW_SOURCE_BUCKET\}\/raw-education-comparison\/"/
    )
    const collect = at(/collect-education-comparison/)
    const save = at(/gcs-upload\.sh education-comparison rsync -r/)
    expect(resume).toBeGreaterThanOrEqual(0)
    expect(collect).toBeGreaterThan(resume)
    expect(save).toBeGreaterThan(collect)
  })

  it('reads the published rollup and reports before it collects', () => {
    const read = at(/derived\/education-rollup\/\$\{PROGRAM_YEAR\}\.json/)
    expect(read).toBeGreaterThanOrEqual(0)
    expect(read).toBeLessThan(at(/collect-education-comparison/))
    const run = steps[read]!.run!
    expect(run).toContain(
      'gs://${GCS_BUCKET_PRODUCTION}/snapshots/2026-06-30/district_*_reports.json'
    )
    expect(run).not.toContain('||')
    for (const s of steps.filter(x =>
      /publish-club-education\.sh/.test(x.run ?? '')
    )) {
      expect(s.run).toContain('"${PROGRAM_YEAR}" ./reference "${GCS_BUCKET}"')
    }
  })

  it('never sets TSX, which would replace the completeness gate', () => {
    expect(raw).not.toMatch(/\bTSX\b/)
  })

  it('says when the collection stopped early', () => {
    expect(runs).toContain('.stopped')
  })

  it('names failed and empty districts in the run summary', () => {
    expect(runs).toContain('.failedDistricts')
    expect(runs).toContain('.emptyDistricts')
  })

  it('writes prod in one step, only when publish is ticked, after staging', () => {
    const prod = steps.filter(s => prodWriteReasons(s.run ?? '').length > 0)
    expect(prod).toHaveLength(1)
    expect(prod[0]!.run).toContain('publish-club-education.sh')
    expect(topLevelConjuncts(prod[0]!.if ?? '')).toEqual([
      'inputs.publish == true',
    ])
    const staging = at(/publish-club-education\.sh(?!.*PRODUCTION)/)
    expect(staging).toBeGreaterThan(at(/collect-education-comparison/))
    expect(staging).toBeLessThan(steps.indexOf(prod[0]!))
  })

  it('never writes a bucket object directly and never deletes', () => {
    expect(runs).not.toMatch(/\bgsutil\b|storage\s+(rm|mv)\b|\s-Z\b/)
    expect(runs).not.toContain('${{ inputs.')
  })

  it('pins every action and the Cloud SDK', () => {
    for (const s of steps.filter(x => x.uses)) {
      expect(s.uses).toMatch(/@[0-9a-f]{40}$/)
    }
    const sdk = steps.find(s => (s.uses ?? '').includes('setup-gcloud'))
    expect(sdk?.with?.['version']).toBe('588.0.0')
  })

  it('publishes its run manifest even after a failed step', () => {
    const publish = steps.find(s =>
      (s.run ?? '').includes('runs/${GITHUB_RUN_ID}/written.jsonl')
    )
    expect(publish?.if).toContain('!cancelled()')
  })
})
