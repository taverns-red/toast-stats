/**
 * Workflow guard: a regenerated district-snapshot-index is scoped to each
 * date's rankings (#3322, #3331).
 *
 * build-snapshot-index.ts --from-listing leaves out a date's district files
 * that the date's all-districts-rankings.json does not name, but only when
 * it is given --rankings-dir. The runner starts empty (R2), so the step must
 * pull the rankings itself, before the build reads them.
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
  run?: string
}

const workflow = parse(fs.readFileSync(WORKFLOW_PATH, 'utf-8')) as {
  jobs: Record<string, { steps?: Step[] }>
}
const step = Object.values(workflow.jobs)
  .flatMap(job => job.steps ?? [])
  .find(s => s.name === 'Update district-snapshot-index')

/** The body of one `case` arm, from its label to its `;;`. */
function caseArm(run: string, label: string): string {
  const lines = run.split('\n')
  const start = lines.findIndex(l => l.trim() === `${label})`)
  if (start === -1) throw new Error(`case arm not found: ${label})`)
  const end = lines.findIndex((l, i) => i > start && l.trim() === ';;')
  return lines.slice(start + 1, end).join('\n')
}

describe('Update district-snapshot-index scopes a regenerated index to the rankings (#3331)', () => {
  const run = step?.run ?? ''
  const regenerate = caseArm(run, 'rebuild|prune|rescrape|rescrape-historical')

  it('pulls every date’s rankings in the step, before the build', () => {
    const pull = regenerate.search(
      /npx tsx scripts\/pull-rank-history\.ts "\$\{GCS_BUCKET\}" "\$\{RANKINGS_DIR\}"/
    )
    const build = regenerate.search(
      /scripts\/manifests\/build-snapshot-index\.ts/
    )
    expect(pull).toBeGreaterThan(-1)
    expect(build).toBeGreaterThan(pull)
  })

  it('passes the pulled rankings to the build as --rankings-dir', () => {
    expect(regenerate).toMatch(/--rankings-dir "\$\{RANKINGS_DIR\}"/)
    expect(regenerate).toMatch(/^\s*RANKINGS_DIR=\/tmp\/\S+$/m)
  })

  it('leaves the daily merge alone', () => {
    const daily = caseArm(run, 'daily')
    expect(daily).not.toMatch(/rankings/i)
  })
})
