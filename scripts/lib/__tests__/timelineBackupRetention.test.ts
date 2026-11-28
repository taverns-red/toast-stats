/**
 * The timeline backups' promised window (#3350). Promotion backs up each
 * prod timeline file it removes into staging's runs/<id>/prod-backup-a<n>/.
 * Two things delete that folder: the bucket's runs/ lifecycle rule and the
 * run-manifest prune (RUN_MANIFEST_RETENTION_DAYS). The runbook must never
 * promise longer than the shorter of the two.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { RUN_MANIFEST_RETENTION_DAYS } from '../runManifest.js'

const REPO = process.cwd()
const doc = fs.readFileSync(
  path.join(REPO, 'docs/runbooks/data-restore.md'),
  'utf-8'
)
const section = doc.slice(
  doc.indexOf('## Education timeline removals (#3350)'),
  doc.indexOf(
    '\n## ',
    doc.indexOf('## Education timeline removals (#3350)') + 1
  )
)
const lifecycle = JSON.parse(
  fs.readFileSync(
    path.join(REPO, 'infra/gcs-lifecycle/toast-stats-data-staging.json'),
    'utf-8'
  )
) as {
  rule: Array<{
    action: { type: string }
    condition: { age?: number; matchesPrefix?: string[] }
  }>
}

describe('the timeline backup window the runbook states (#3350)', () => {
  const runsAge = lifecycle.rule
    .filter(
      r =>
        r.action.type === 'Delete' &&
        (r.condition.matchesPrefix ?? []).includes('runs/')
    )
    .map(r => r.condition.age)
    .filter((a): a is number => typeof a === 'number')

  it('is no longer than the runs/ lifecycle age and the run-manifest prune', () => {
    expect(section.length).toBeGreaterThan(0)
    const stated = [...section.matchAll(/kept (\d+) days/g)].map(m =>
      Number(m[1])
    )
    expect(stated.length).toBeGreaterThan(0)
    expect(runsAge.length).toBe(1)
    const limit = Math.min(runsAge[0]!, RUN_MANIFEST_RETENTION_DAYS)
    for (const days of stated) expect(days).toBeLessThanOrEqual(limit)
  })

  it('says it in the words the COO approved', () => {
    expect(section).toContain(
      `backups kept ${RUN_MANIFEST_RETENTION_DAYS} days in the staging bucket at runs/<id>/prod-backup-a<attempt>/ (deleted with the run folder by the run-manifest prune)`
    )
  })
})
