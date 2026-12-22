/**
 * Workflow contract: actions that could take a credential are SHA-pinned
 * (#2877, #2970). A force-pushed tag runs new code (cf. the March 2026
 * trivy-action tag hijack).
 *
 * - Third-party actions: pinned in every workflow and composite action.
 * - Any action, first-party too, in a job with `id-token: write`: pinned,
 *   because it can request the OIDC token. #2970 asks this for jobs mapped to
 *   a non-preview identity in gcpIdentityMap.ts; covering every id-token job
 *   is stricter and needs no table.
 */

import { describe, it, expect } from 'vitest'
import {
  findPinViolations,
  loadActionSources,
  scanActionUses,
  type SourceFile,
} from '../actionPins'
import { collectIdTokenJobs, loadWorkflows } from '../gcpIdentityMap'

const files = loadActionSources()
const uses = scanActionUses(files)

describe('action pins in this repo (#2877, #2970)', () => {
  it('finds the credential actions it is meant to police', () => {
    const names = new Set(uses.map(x => x.uses.split('@')[0]))
    expect(names.has('google-github-actions/auth')).toBe(true)
    expect(names.has('google-github-actions/setup-gcloud')).toBe(true)
  })

  it('sees every id-token job that has a uses:', () => {
    const scanned = new Set(
      uses
        .filter(u => u.oidc)
        .map(u => `${u.file.replace('.github/workflows/', '')}::${u.job}`)
    )
    const expected = collectIdTokenJobs(loadWorkflows())
    expect(expected.length).toBeGreaterThan(0)
    expect(expected.filter(k => !scanned.has(k))).toEqual([])
  })

  it('has no unpinned or inconsistently pinned action', () => {
    expect(findPinViolations(files)).toEqual([])
  })
})

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)

const workflow = (body: string, name = 'w.yml'): SourceFile => ({
  file: `.github/workflows/${name}`,
  text: body,
})

const job = (step: string, permissions = 'contents: read'): SourceFile =>
  workflow(`jobs:
  j:
    permissions:
      ${permissions}
    steps:
      - ${step}
`)

const violations = (...f: SourceFile[]): string => findPinViolations(f).join()

describe('the pin scanner', () => {
  it('accepts a first-party tag in a job without id-token', () => {
    expect(violations(job('uses: actions/checkout@v7'))).toBe('')
    expect(violations(job('uses: GitHub/codeql-action/init@v4'))).toBe('')
  })

  it.each([
    'uses: third/party@v1',
    'uses: "third/party@v1"',
    "uses: 'Third/Party@main'",
    `uses: third/party@${SHA_A.slice(0, 12)} # v1.0.0`,
    'uses: docker://alpine:3',
  ])('rejects a third-party %s', step => {
    expect(violations(job(step))).toMatch(/third-party action not SHA-pinned/)
  })

  it.each([
    `uses: third/party@${SHA_A}`,
    `uses: third/party@${SHA_A} # v1`,
    `uses: "third/party@${SHA_A}"`,
  ])('rejects %s for its missing version comment', step => {
    expect(violations(job(step))).toMatch(/without a # vX.Y.Z comment/)
  })

  it('accepts a quoted SHA pin with its comment', () => {
    expect(violations(job(`uses: "third/party@${SHA_A}" # v1.0.0`))).toBe('')
  })

  it.each([
    ['job-level id-token', job('uses: actions/checkout@v7', 'id-token: write')],
    [
      'workflow-level id-token',
      workflow(`permissions:
  id-token: write
jobs:
  new-job:
    steps:
      - uses: actions/checkout@v7
`),
    ],
    [
      'write-all',
      workflow(`jobs:
  j:
    permissions: write-all
    steps:
      - uses: actions/checkout@v7
`),
    ],
  ])('rejects a first-party tag under %s', (_, file) => {
    expect(violations(file)).toMatch(/not SHA-pinned in an id-token job/)
  })

  it('lets a job block drop the workflow-level id-token', () => {
    const file = workflow(`permissions:
  id-token: write
jobs:
  j:
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
`)
    expect(violations(file)).toBe('')
  })

  it('reads a job-level uses:', () => {
    const file = workflow(`jobs:
  call:
    uses: third/party/.github/workflows/x.yml@v1
`)
    expect(violations(file)).toMatch(/third-party action not SHA-pinned/)
  })

  it('passes id-token to a called workflow with no permissions block', () => {
    const caller = workflow(
      `jobs:
  call:
    permissions:
      id-token: write
    uses: ./.github/workflows/called.yml
`,
      'caller.yml'
    )
    const called = workflow(
      `jobs:
  j:
    steps:
      - uses: actions/checkout@v7
`,
      'called.yml'
    )
    expect(violations(caller, called)).toMatch(/in an id-token job/)
    expect(violations(called)).toBe('')
  })

  it('pins every action inside a composite action', () => {
    const composite: SourceFile = {
      file: '.github/actions/x/action.yml',
      text: `runs:
  using: composite
  steps:
    - uses: actions/checkout@v7
`,
    }
    expect(violations(composite)).toMatch(/in an id-token job/)
    expect(violations(job('uses: ./.github/actions/x'), composite)).not.toMatch(
      /local action/
    )
  })

  it('reads actions inside parallel step groups, nested too', () => {
    const grouped = (ref: string): SourceFile =>
      workflow(`jobs:
  j:
    permissions:
      id-token: write
    steps:
      - parallel:
          - uses: actions/checkout@${ref}
          - parallel:
              - uses: actions/setup-node@${ref}
`)
    const found = violations(grouped('v7'))
    expect(found).toMatch(/actions\/checkout@v7: not SHA-pinned/)
    expect(found).toMatch(/actions\/setup-node@v7: not SHA-pinned/)
    const pinned = grouped(`${SHA_A} # v7.0.0`)
    expect(scanActionUses([pinned])).toHaveLength(2)
    // One SHA per repository: the two actions differ, so both pass.
    expect(violations(pinned)).toBe('')
  })

  it('wants a digest on the image of a local Docker action', () => {
    const docker = (image: string): SourceFile => ({
      file: '.github/actions/d/action.yml',
      text: `runs:
  using: docker
  image: ${image}
`,
    })
    expect(violations(docker('docker://alpine:3'))).toMatch(/alpine:3/)
    expect(violations(docker(`docker://alpine@sha256:${'c'.repeat(64)}`))).toBe(
      ''
    )
    expect(violations(docker('Dockerfile'))).toBe('')
  })

  it('rejects a local action it has not scanned', () => {
    expect(violations(job('uses: ./tools/x'))).toMatch(/local action outside/)
  })

  it('rejects two SHAs for one action across workflows', () => {
    const a = job(`uses: third/party@${SHA_A} # v1.0.0`)
    const b = workflow(
      a.text.replace(SHA_A, SHA_B).replace('third/party', 'Third/Party'),
      'b.yml'
    )
    expect(violations(a, b)).toMatch(/third\/party: more than one SHA/)
  })
})
