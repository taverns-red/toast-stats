import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import * as path from 'node:path'
import { parse as parseYaml } from 'yaml'
import { PREVIEW_PATHS, isPreviewPath } from '../previewPaths'

/**
 * firebase-tools is pinned and isolated (#2551).
 *
 * The Firebase CLI lives in its own package (tools/firebase-tools) with its
 * own lockfile, outside the root workspaces, so a plain `npm ci` never
 * installs it and the root lockfile is untouched. Workflows install it with
 * `npm ci --prefix tools/firebase-tools` (lockfile-verified), and Dependabot
 * bumps it through its own npm entry.
 */

const root = path.resolve(__dirname, '../../..')
const workflowsDir = path.join(root, '.github/workflows')
const toolDir = path.join(root, 'tools/firebase-tools')

const rootPkg = JSON.parse(
  readFileSync(path.join(root, 'package.json'), 'utf-8')
)

// Any workflow line that installs or runs firebase-tools through npm.
const INSTALL =
  /\b(?:npm\s+(?:install|i|ci)|npx)\b[^\n]*?\bfirebase-tools\b[^\n]*/g
const NPM_CI = /^\s*npm ci --prefix tools\/firebase-tools\s*$/

describe('firebase-tools pin (#2551)', () => {
  it('is an isolated package pinned to one exact version', () => {
    const pkgPath = path.join(toolDir, 'package.json')
    expect(existsSync(pkgPath), 'tools/firebase-tools/package.json').toBe(true)
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    expect(pkg.dependencies?.['firebase-tools']).toMatch(/^\d+\.\d+\.\d+$/)
    expect(
      existsSync(path.join(toolDir, 'package-lock.json')),
      'tools/firebase-tools/package-lock.json'
    ).toBe(true)
  })

  it('is not a root dependency and not a workspace', () => {
    expect(rootPkg.dependencies?.['firebase-tools']).toBeUndefined()
    expect(rootPkg.devDependencies?.['firebase-tools']).toBeUndefined()
    const globs: string[] = rootPkg.workspaces ?? []
    expect(globs.filter(g => g.startsWith('tools'))).toEqual([])
  })

  it('has its own Dependabot npm entry', () => {
    const yml = readFileSync(path.join(root, '.github/dependabot.yml'), 'utf-8')
    expect(yml).toMatch(
      /package-ecosystem:\s*"npm"\s*\n\s*directory:\s*"\/tools\/firebase-tools"/
    )
  })

  // The path filter moved to PREVIEW_PATHS in #2865.
  it('a change under the tool directory needs a preview', () => {
    expect(PREVIEW_PATHS).toContain('tools/firebase-tools/**')
    expect(isPreviewPath('tools/firebase-tools/package.json')).toBe(true)
  })

  const files = readdirSync(workflowsDir).filter(f => /\.ya?ml$/.test(f))
  let installs = 0

  for (const file of files) {
    const source = readFileSync(path.join(workflowsDir, file), 'utf-8')
    for (const m of source.matchAll(INSTALL)) {
      const text = m[0]
      // Prose mentioning the tool in a comment is not an install.
      const lineStart = source.lastIndexOf('\n', m.index) + 1
      if (source.slice(lineStart, m.index).includes('#')) continue
      installs++
      const line = source.slice(0, m.index).split('\n').length
      it(`${file}:${line} installs from the isolated lockfile`, () => {
        expect(
          source
            .slice(lineStart, m.index + text.length)
            .replace(/^\s*run:\s*/, ''),
          `not 'npm ci --prefix tools/firebase-tools': ${text}`
        ).toMatch(NPM_CI)
      })
    }
  }

  it('finds every workflow install of firebase-tools (sweep is not vacuous)', () => {
    expect(installs).toBeGreaterThanOrEqual(4)
  })
})

/**
 * Trivy alerts on the isolated firebase-tools tree (#2551, COO decision).
 *
 * Pinning the tree made Trivy see its transitive dependencies. Policy:
 * 1. `overrides` only where the patched version stays inside the semver
 *    range the real dependent declares in the lockfile.
 * 2. Everything else is accepted in `.trivyignore.yaml`, scoped to
 *    `tools/firebase-tools/**`, each with a reason and an expiry no later
 *    than the cap. On 2026-12-07 the COO extended all four 30 days past
 *    the 2026-12-14 expiry (#2860), so the cap is 2027-01-14. Raise it only with a new decision.
 * 3. Exception to rule 1: on 2026-12-10 the COO approved the cross-major
 *    overrides below (#3530). Each is held to its exact approved version, so
 *    a different version, or any other cross-major override, still fails.
 */
const EXPIRY_CAP = '2027-01-14'
const APPROVED_CROSS_MAJOR: Record<string, string> = {
  uuid: '11.1.1', // gaxios declares ^9.0.1
  '@opentelemetry/core': '2.12.1', // @google-cloud/pubsub declares ^1.30.1
}
const SCOPE = 'tools/firebase-tools/**'

const toolPkg = JSON.parse(
  readFileSync(path.join(toolDir, 'package.json'), 'utf-8')
)
const lock = JSON.parse(
  readFileSync(path.join(toolDir, 'package-lock.json'), 'utf-8')
) as {
  packages: Record<
    string,
    {
      dependencies?: Record<string, string>
      optionalDependencies?: Record<string, string>
    }
  >
}

// ^X.Y.Z only (all that firebase-tools' dependents use for the overridden
// packages); anything else fails loudly rather than being guessed at.
function satisfiesCaret(version: string, range: string): boolean {
  const m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
  expect(m, `unsupported range ${range}`).not.toBeNull()
  const [maj, min, pat] = m!.slice(1).map(Number)
  const [vMaj, vMin, vPat] = version.split('.').map(Number)
  expect(maj, 'caret check only supports major >= 1').toBeGreaterThan(0)
  if (vMaj !== maj) return false
  if (vMin !== min) return vMin > min
  return vPat >= pat
}

describe('firebase-tools transitive alerts (#2551)', () => {
  const overrides: Record<string, string> = toolPkg.overrides ?? {}

  it('overrides re2 to a patched release (fix is > 1.26.0)', () => {
    expect(overrides.re2).toBe('1.27.1')
  })

  it('holds each approved cross-major override to its exact version (#3530)', () => {
    for (const [name, version] of Object.entries(APPROVED_CROSS_MAJOR)) {
      expect(overrides[name], `${name} override`).toBe(version)
    }
  })

  it('every other override stays inside its dependents declared range', () => {
    const names = Object.keys(overrides).filter(
      n => !(n in APPROVED_CROSS_MAJOR)
    )
    expect(names.length).toBeGreaterThan(0)
    for (const name of names) {
      const declared: string[] = []
      for (const pkg of Object.values(lock.packages)) {
        const r = pkg.dependencies?.[name] ?? pkg.optionalDependencies?.[name]
        if (r) declared.push(r)
      }
      expect(declared.length, `no dependent declares ${name}`).toBeGreaterThan(
        0
      )
      for (const range of declared) {
        expect(
          satisfiesCaret(overrides[name], range),
          `${name}@${overrides[name]} is outside ${range}`
        ).toBe(true)
      }
    }
  })

  const ignorePath = path.join(root, '.trivyignore.yaml')
  // uuid (CVE-2026-41907) and @opentelemetry/core (CVE-2026-54285) left
  // this list when their overrides landed (#3530).
  const ids = [
    'CVE-2026-118773', // glob 10.5.0: dependents need ^10, fixed in 14.0.2
    'CVE-2026-118764', // minimatch 9.0.9: glob needs ^9.0.4, fixed in 11.0.1
  ]

  it('accepts exactly the out-of-range alerts in .trivyignore.yaml', () => {
    expect(existsSync(ignorePath), '.trivyignore.yaml').toBe(true)
    const doc = parseYaml(readFileSync(ignorePath, 'utf-8'))
    const entries: Array<Record<string, unknown>> = doc.vulnerabilities ?? []
    expect(entries.map(e => e.id).sort()).toEqual([...ids].sort())
    for (const e of entries) {
      expect(e.paths, `${e.id} paths`).toEqual([SCOPE])
      expect(
        String(e.statement ?? '').length,
        `${e.id} reason`
      ).toBeGreaterThan(20)
      const exp = new Date(String(e.expired_at)).toISOString().slice(0, 10)
      expect(exp <= EXPIRY_CAP, `${e.id} expires ${exp}`).toBe(true)
    }
  })

  it('the Trivy scan step reads the ignore file', () => {
    const ci = readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf-8')
    expect(ci).toMatch(/trivyignores:\s*'?\.trivyignore\.yaml'?/)
  })
})
