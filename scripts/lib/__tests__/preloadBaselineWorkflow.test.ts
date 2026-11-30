/**
 * The preload baseline check (#3393) runs in Lighthouse CI and fails the job
 * on a build whose chunk lists moved past the tolerance (#3444).
 *
 * The script is run for real with tsx against temp dist/ fixtures built from
 * the checked-in frontend/preload-baseline.json, so the fixtures follow the
 * baseline when it is updated.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { parse } from 'yaml'
import type { PreloadBaseline } from '../preloadBaseline'

const REPO = process.cwd()
const SCRIPT = 'scripts/check-preload-baseline.ts'
const baseline = JSON.parse(
  fs.readFileSync(path.join(REPO, 'frontend/preload-baseline.json'), 'utf-8')
) as PreloadBaseline

interface Step {
  name?: string
  run?: string
}

describe('lighthouse-ci.yml runs the preload baseline check (#3444)', () => {
  const wf = parse(
    fs.readFileSync(
      path.join(REPO, '.github/workflows/lighthouse-ci.yml'),
      'utf-8'
    )
  ) as { jobs: Record<string, { steps?: Step[] }> }
  const steps = wf.jobs['lighthouse']?.steps ?? []

  it('checks frontend/dist after the build', () => {
    const build = steps.findIndex(s => s.name === 'Build frontend')
    const check = steps.findIndex(s =>
      /(?:^|\s)npx tsx scripts\/check-preload-baseline\.ts frontend\/dist\s*$/.test(
        s.run ?? ''
      )
    )
    expect(build).toBeGreaterThanOrEqual(0)
    expect(check, 'no step runs check-preload-baseline.ts').toBeGreaterThan(
      build
    )
  })
})

describe('check-preload-baseline exit code (#3444)', () => {
  let tmp: string

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-baseline-'))
  })
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

  /** An 8-character rolldown-style hash, unique per chunk. */
  let n = 0
  const file = (name: string) => `${name}-H${String(n++).padStart(7, '0')}.js`

  /**
   * A dist/ whose lists match the baseline, plus `extraPreloads` more
   * modulepreload chunks in index.html.
   */
  function writeDist(extraPreloads: number): string {
    const dist = path.join(tmp, 'dist')
    fs.mkdirSync(path.join(dist, 'assets'), { recursive: true })
    const preloads = [
      ...baseline.indexPreloads,
      ...Array.from({ length: extraPreloads }, (_, i) => `ExtraChunk${i}`),
    ].map(file)
    const entry = file('index')
    const html = [
      '<!doctype html><html><head>',
      `<script type="module" crossorigin src="/assets/${entry}"></script>`,
      ...preloads.map(
        p => `<link rel="modulepreload" crossorigin href="/assets/${p}">`
      ),
      '</head><body><div id="root"></div></body></html>',
    ].join('\n')
    fs.writeFileSync(path.join(dist, 'index.html'), html)

    // The route chunk statically imports the rest of the baseline's route
    // list; the html roots supply index and the preloads.
    const roots = new Set(['index', ...baseline.indexPreloads])
    const imports = baseline.districtRoute
      .filter(c => c !== 'DistrictDetailPage' && !roots.has(c))
      .map(c => `import"./${file(c)}";`)
      .join('')
    fs.writeFileSync(
      path.join(dist, 'assets', file('DistrictDetailPage')),
      imports
    )
    return dist
  }

  const run = (dist: string) =>
    spawnSync('npx', ['tsx', SCRIPT, dist], {
      cwd: REPO,
      encoding: 'utf-8',
    })

  it('exits 0 on a build that matches the baseline', () => {
    const r = run(writeDist(0))
    expect(r.status, r.stderr).toBe(0)
    expect(r.stderr).toContain('check-preload-baseline: OK')
  })

  it('exits 1 on a build with more extra modulepreloads than the tolerance', () => {
    const r = run(writeDist(baseline.tolerance + 1))
    expect(r.status, r.stderr).toBe(1)
    expect(r.stderr).toContain('index.html modulepreloads')
    expect(r.stderr).toContain('+ ExtraChunk0')
  })
})
