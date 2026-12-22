/**
 * Workflow contract: ci.yml token scopes and action pins (#2861).
 *
 * - The workflow level grants only `contents: read`; every job declares its
 *   own block, classified in EXPECTED so a new job forces a decision (fail
 *   closed). Nothing in ci.yml needs packages or pull-requests write.
 * - Security Scan holds `contents: read` + `security-events: write` only. For
 *   a public repo, github/codeql-action/upload-sarif needs just
 *   `security-events: write`; `actions: read` and `contents: read` are listed
 *   by GitHub's docs ("Uploading a SARIF file to GitHub", workflow
 *   permissions) for private repositories only.
 * - Action pins, in this and every other workflow, are policed by
 *   credentialActionPins.test.ts.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { parse } from 'yaml'

interface Step {
  uses?: string
}
interface Job {
  permissions?: Record<string, string>
  steps?: Step[]
}

const source = fs.readFileSync(
  path.resolve(process.cwd(), '.github/workflows/ci.yml'),
  'utf-8'
)
const workflow = parse(source) as {
  permissions?: Record<string, string>
  jobs: Record<string, Job>
}

const EXPECTED: Record<string, Record<string, string>> = {
  changes: { contents: 'read' },
  'quality-gates': { contents: 'read' },
  security: { contents: 'read', 'security-events': 'write' },
  test: { contents: 'read' },
  'agent-cli-smoke': {
    contents: 'read',
    actions: 'read',
    checks: 'read',
    'pull-requests': 'read',
  },
  build: { contents: 'read' },
  'docs-gate': { contents: 'read' },
  gate: {
    contents: 'read',
    actions: 'read',
    'pull-requests': 'read',
  },
}

describe('ci.yml permissions (#2861)', () => {
  it('workflow level grants exactly contents: read', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' })
  })

  it('every job is classified in the expected map, and vice versa', () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual(
      Object.keys(EXPECTED).sort()
    )
  })

  it('every job declares its own permissions block', () => {
    for (const [name, j] of Object.entries(workflow.jobs)) {
      expect(j.permissions, `${name} has no permissions:`).toBeDefined()
    }
  })

  it('each job holds exactly its expected permissions', () => {
    for (const [name, j] of Object.entries(workflow.jobs)) {
      expect(j.permissions, name).toEqual(EXPECTED[name])
    }
  })

  it('Security Scan holds only contents: read and security-events: write', () => {
    expect(workflow.jobs.security?.permissions).toEqual({
      contents: 'read',
      'security-events': 'write',
    })
  })
})

describe('Dependabot keeps the action pins current (#2861, #2877)', () => {
  const cfg = parse(
    fs.readFileSync(
      path.resolve(process.cwd(), '.github/dependabot.yml'),
      'utf-8'
    )
  ) as {
    updates: {
      'package-ecosystem': string
      directory: string
      cooldown?: { 'default-days'?: number }
    }[]
  }
  const actions = cfg.updates.find(
    u => u['package-ecosystem'] === 'github-actions' && u.directory === '/'
  )

  it('covers github-actions', () => {
    expect(actions).toBeDefined()
  })

  it('waits 14 days before proposing a new action release', () => {
    expect(actions?.cooldown).toEqual({ 'default-days': 14 })
  })
})
