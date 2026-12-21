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

  it('CI runs the tar test of the installed tree (#3530)', () => {
    const ci = readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf-8')
    expect(ci).toMatch(
      /^\s*run: node --test tools\/firebase-tools\/tar\.test\.cjs$/m
    )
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
// `recheck` says when an entry can go: once firebase-tools' own tree asks for
// the fixed major, the override is no longer cross-major and is removed.
type ApprovedOverride = { version: string; recheck: string }
const APPROVED_CROSS_MAJOR: Record<string, ApprovedOverride> = {
  // gaxios declares ^9.0.1.
  // Re-check: drop when firebase-tools itself depends on uuid >=11.
  uuid: {
    version: '11.1.1',
    recheck: 'drop when firebase-tools itself depends on uuid >=11',
  },
  // @google-cloud/pubsub declares ^1.30.1.
  // Re-check: drop when firebase-tools itself depends on @opentelemetry/core >=2.
  '@opentelemetry/core': {
    version: '2.12.1',
    recheck:
      'drop when firebase-tools itself depends on @opentelemetry/core >=2',
  },
  // firebase-tools declares ^7.5.21. COO-approved 2026-12-21 (#3530); its
  // real tar calls are covered by tools/firebase-tools/tar.test.cjs.
  tar: {
    version: '8.1.8',
    recheck: 'drop when firebase-tools itself depends on tar >=8',
  },
}
const SCOPE = 'tools/firebase-tools/**'

const toolPkg = JSON.parse(
  readFileSync(path.join(toolDir, 'package.json'), 'utf-8')
)
type LockPackages = Record<
  string,
  {
    dependencies?: Record<string, string>
    optionalDependencies?: Record<string, string>
  }
>
const lock = JSON.parse(
  readFileSync(path.join(toolDir, 'package-lock.json'), 'utf-8')
) as { packages: LockPackages }

// ^X.Y.Z with X >= 1 only (all that firebase-tools' dependents use for the
// overridden packages). Anything else is reported, not guessed at.
function caretViolation(version: string, range: string): string | null {
  const m = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range)
  if (!m) return `unsupported range ${range}`
  const [maj, min, pat] = m.slice(1).map(Number)
  if (maj < 1) return `caret check only supports major >= 1: ${range}`
  const [vMaj, vMin, vPat] = version.split('.').map(Number)
  const inside = vMaj === maj && (vMin !== min ? vMin > min : vPat >= pat)
  return inside ? null : `is outside ${range}`
}

/** Approved cross-major overrides that are missing or at another version. */
function approvedViolations(
  overrides: Record<string, string>,
  approved: Record<string, ApprovedOverride>
): string[] {
  return Object.entries(approved)
    .filter(([name, { version }]) => overrides[name] !== version)
    .map(
      ([name, { version }]) =>
        `${name} override is ${overrides[name] ?? 'missing'}, approved is ${version}`
    )
}

/** Unapproved overrides outside the range a dependent declares. */
function rangeViolations(
  overrides: Record<string, string>,
  packages: LockPackages,
  approved: Record<string, ApprovedOverride>
): string[] {
  const out: string[] = []
  for (const name of Object.keys(overrides)) {
    if (Object.hasOwn(approved, name)) continue
    const declared: string[] = []
    for (const pkg of Object.values(packages)) {
      const r = pkg.dependencies?.[name] ?? pkg.optionalDependencies?.[name]
      if (r) declared.push(r)
    }
    if (declared.length === 0) out.push(`no dependent declares ${name}`)
    for (const range of declared) {
      const v = caretViolation(overrides[name], range)
      if (v) out.push(`${name}@${overrides[name]} ${v}`)
    }
  }
  return out
}

describe('firebase-tools transitive alerts (#2551)', () => {
  const overrides: Record<string, string> = toolPkg.overrides ?? {}

  it('overrides re2 to a patched release (fix is > 1.26.0)', () => {
    expect(overrides.re2).toBe('1.27.1')
  })

  // re2 declares ^13.1.0, and 13.1.0 cannot extract with tar 8. A re-lock
  // kept it beside tar 8 until this override.
  it('holds node-gyp to the one release tested with tar 8 (#3530)', () => {
    expect(overrides['node-gyp']).toBe('13.2.0')
    const resolved = Object.entries(lock.packages)
      .filter(([key]) => key.endsWith('node_modules/node-gyp'))
      .map(([, pkg]) => (pkg as { version?: string }).version)
    expect(resolved).toEqual(['13.2.0'])
  })

  it('holds each approved cross-major override to its exact version (#3530)', () => {
    expect(approvedViolations(overrides, APPROVED_CROSS_MAJOR)).toEqual([])
  })

  it('gives each approved cross-major override a re-check trigger (#3530)', () => {
    for (const [name, { recheck }] of Object.entries(APPROVED_CROSS_MAJOR)) {
      expect(recheck, `${name} recheck`).toMatch(
        new RegExp(
          `^drop when firebase-tools itself depends on ${name} >=\\d+$`
        )
      )
    }
  })

  it('every other override stays inside its dependents declared range', () => {
    const others = Object.keys(overrides).filter(
      n => !Object.hasOwn(APPROVED_CROSS_MAJOR, n)
    )
    expect(others.length).toBeGreaterThan(0)
    expect(
      rangeViolations(overrides, lock.packages, APPROVED_CROSS_MAJOR)
    ).toEqual([])
  })

  // The exception list must stay narrow (COO condition, #3530): these run
  // the real checks on made-up package data, never on the real manifest.
  describe('guard still fails for', () => {
    const fakeLock: LockPackages = {
      'node_modules/firebase-tools': { dependencies: { glob: '^10.5.0' } },
      'node_modules/gaxios': { dependencies: { uuid: '^9.0.1' } },
    }

    it('an unlisted cross-major override', () => {
      expect(
        rangeViolations(
          { glob: '14.0.0', uuid: '11.1.1' },
          fakeLock,
          APPROVED_CROSS_MAJOR
        )
      ).toEqual(['glob@14.0.0 is outside ^10.5.0'])
    })

    // `in` also matches inherited keys, so `constructor` would pass as approved.
    it('an override named after an Object prototype key', () => {
      expect(
        rangeViolations(
          { constructor: '1.0.0' },
          {
            'node_modules/x': { dependencies: { constructor: '^2.0.0' } },
          },
          APPROVED_CROSS_MAJOR
        )
      ).toEqual(['constructor@1.0.0 is outside ^2.0.0'])
    })

    it('a listed package at a different version', () => {
      expect(
        approvedViolations(
          {
            uuid: '11.1.2',
            '@opentelemetry/core': '2.12.1',
            tar: '8.1.8',
          },
          APPROVED_CROSS_MAJOR
        )
      ).toEqual(['uuid override is 11.1.2, approved is 11.1.1'])
    })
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
