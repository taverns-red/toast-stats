/**
 * Workflow guard: a regenerated district-snapshot-index is scoped to each
 * date's rankings (#3322, #3331).
 *
 * build-snapshot-index.ts --from-listing leaves out a date's district files
 * that the date's rankings do not name, but only when given --rankings-dir.
 * The runner starts empty (R2). "Generate CDN manifests" already pulls every
 * date's rankings, fail-closed, into /tmp/rank-history-src, earlier in the
 * same job under the same `if`, so the index step reads that and adds no
 * second pull. A second, fail-soft pull could re-admit the #2439 orphans on
 * a transient GCS error.
 *
 * Sourced from the workflow YAML so the wiring cannot drift.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'

const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/data-pipeline.yml'
)

interface Step {
  name?: string
  if?: string
  run?: string
}

const workflow = parse(fs.readFileSync(WORKFLOW_PATH, 'utf-8')) as {
  jobs: Record<string, { steps?: Step[] }>
}

function located(name: string): { job: string; index: number; step: Step } {
  for (const [job, def] of Object.entries(workflow.jobs)) {
    const index = (def.steps ?? []).findIndex(s => s.name === name)
    if (index >= 0) return { job, index, step: def.steps![index]! }
  }
  throw new Error(`step not found: ${name}`)
}

/** The body of one `case` arm, from its label to its `;;`. */
function caseArm(run: string, label: string): string {
  const lines = run.split('\n')
  const start = lines.findIndex(l => l.trim() === `${label})`)
  if (start === -1) throw new Error(`case arm not found: ${label})`)
  const end = lines.findIndex((l, i) => i > start && l.trim() === ';;')
  return lines.slice(start + 1, end).join('\n')
}

const PULL =
  /^\s*npx tsx scripts\/pull-rank-history\.ts "\$\{GCS_BUCKET\}" \/tmp\/rank-history-src\s*$/m

describe('Update district-snapshot-index scopes a regenerated index to the rankings (#3331)', () => {
  const index = located('Update district-snapshot-index')
  const manifests = located('Generate CDN manifests')
  const run = index.step.run ?? ''
  const regenerate = caseArm(run, 'rebuild|prune|rescrape|rescrape-historical')

  it('passes the CDN-manifests rankings pull to the build as --rankings-dir', () => {
    expect(regenerate).toMatch(/--rankings-dir \/tmp\/rank-history-src\b/)
  })

  it('adds no second rankings pull', () => {
    expect(run).not.toMatch(/pull-rank-history|gcloud storage cp .*rankings/)
  })

  it('reads a pull that runs before it, fail-closed, whenever it runs', () => {
    expect(manifests.job).toBe(index.job)
    expect(manifests.index).toBeLessThan(index.index)
    expect(manifests.step.if).toBe(index.step.if)
    // Not `|| true` or inside an `if`: under bash -e a failed pull fails
    // the CDN-manifests step, and this step never runs.
    expect(manifests.step.run).toMatch(PULL)
  })

  it('scopes the daily merge too, which never logged a mode before (#3322)', () => {
    expect(caseArm(run, 'daily')).toMatch(
      /--merge[\s\S]*--rankings-dir \/tmp\/rank-history-src\b/
    )
  })
})
