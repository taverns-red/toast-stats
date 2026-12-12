/**
 * Guard: a test step that runs zero tests must fail (#3541, ops#558).
 *
 * vitest exits 1 when it collects no tests, unless `passWithNoTests` is on.
 * That default is what keeps a bad `include` glob, a wrong `--root` (once
 * found no tests and passed silently) or a filter matching nothing from
 * turning a CI step green. This guard pins it two ways:
 *
 * 1. Every vitest config states `passWithNoTests: false` in its `test` block,
 *    so the behaviour is written down and a changed default cannot hide a step.
 * 2. No config, package.json script or workflow turns `passWithNoTests` on
 *    (`--passWithNoTests`, `passWithNoTests: true`, or Playwright's
 *    `--pass-with-no-tests`).
 *
 * Configs are found by walking the repo, so a new one is checked without
 * being listed here.
 *
 * Known legitimate empty case: pr-preview.yml's `@remaining` smoke shard
 * exits 0 when every Playwright spec already has a shard of its own. It
 * never reaches the runner with an empty selection, so it needs no flag.
 */
import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

const ROOT = process.cwd()
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.claude',
  'coverage',
])

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const ALL_FILES = walk(ROOT)
const rel = (f: string) => path.relative(ROOT, f)

// Fixture configs are inputs to other tests, never run by a CI step.
const vitestConfigs = ALL_FILES.filter(
  f =>
    /(^|\/)vitest[^/]*\.config\.(ts|mts|js|mjs)$/.test(rel(f)) &&
    !rel(f).includes('__tests__/fixtures/')
)
const packageJsons = ALL_FILES.filter(f => f.endsWith('/package.json'))
const workflows = ALL_FILES.filter(f =>
  /\.github\/workflows\/[^/]+\.ya?ml$/.test(f)
)

const MENTIONS = /pass-?with-?no-?tests/i

describe('zero-test CI steps fail (#3541)', () => {
  it('finds the repo vitest configs', () => {
    expect(vitestConfigs.length).toBeGreaterThanOrEqual(9)
  })

  it.each(vitestConfigs.map(rel))(
    '%s states passWithNoTests: false explicitly',
    file => {
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
      expect(text).toMatch(/passWithNoTests:\s*false/)
    }
  )

  it('no config, script or workflow enables passWithNoTests', () => {
    const offenders: string[] = []
    for (const file of [...vitestConfigs, ...packageJsons, ...workflows]) {
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, i) => {
        if (/passWithNoTests:\s*false/.test(line)) return
        if (/^\s*(\/\/|#|\*)/.test(line)) return
        if (MENTIONS.test(line)) offenders.push(`${rel(file)}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
