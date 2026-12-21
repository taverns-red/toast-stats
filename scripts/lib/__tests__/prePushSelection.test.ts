import { describe, it, expect } from 'vitest'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import {
  changedFiles,
  planRuns,
  runPrePush,
  type Git,
  type PrePushDeps,
} from '../prePushSelection.js'

/**
 * The pre-push hook runs only the tests related to the pushed files (#3604,
 * ops ADR 0028). These pin which files it picks, which base it diffs against
 * and what it runs. Git and the test command are injected.
 */

const root = path.resolve(__dirname, '../../..')
const ZERO = '0'.repeat(40)
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const MB = 'c'.repeat(40)

const ref = (local: string, remote: string) =>
  `refs/heads/x ${local} refs/heads/x ${remote}\n`

/** A fake git: merge-base answers MB, diff answers from `diffs[base..head]`. */
function fakeGit(diffs: Record<string, string[]>, mergeBase = MB): Git {
  return args => {
    if (args[0] === 'merge-base') return mergeBase ? `${mergeBase}\n` : null
    if (args[0] === 'diff') {
      const files = diffs[`${args.at(-2)}..${args.at(-1)}`]
      return files ? files.join('\n') : null
    }
    return null
  }
}

describe('changedFiles (#3604)', () => {
  it('diffs against the remote sha of an existing branch', () => {
    const git = fakeGit({ [`${B}..${A}`]: ['frontend/src/a.ts'] })
    expect(changedFiles(ref(A, B), git)).toEqual(['frontend/src/a.ts'])
  })

  it('diffs a new branch against its merge base with origin/main', () => {
    const git = fakeGit({ [`${MB}..${A}`]: ['scripts/lib/x.ts'] })
    expect(changedFiles(ref(A, ZERO), git)).toEqual(['scripts/lib/x.ts'])
  })

  it('falls back to origin/main when the remote sha is not here', () => {
    const git = fakeGit({ [`${MB}..${A}`]: ['scripts/lib/x.ts'] })
    expect(changedFiles(ref(A, B), git)).toEqual(['scripts/lib/x.ts'])
  })

  it('merges and de-duplicates several refs', () => {
    const git = fakeGit({
      [`${B}..${A}`]: ['scripts/a.ts', 'scripts/b.ts'],
      [`${MB}..${B}`]: ['scripts/b.ts'],
    })
    expect(changedFiles(ref(A, B) + ref(B, ZERO), git)).toEqual([
      'scripts/a.ts',
      'scripts/b.ts',
    ])
  })

  it('ignores a ref deletion', () => {
    expect(changedFiles(ref(ZERO, B), fakeGit({}))).toEqual([])
  })

  it('treats empty stdin as HEAD against origin/main', () => {
    const git = fakeGit({ [`${MB}..HEAD`]: ['scripts/a.ts'] })
    expect(changedFiles('', git)).toEqual(['scripts/a.ts'])
  })

  it('returns null when no base can be worked out', () => {
    expect(changedFiles(ref(A, ZERO), fakeGit({}, ''))).toBeNull()
  })

  it('leaves deleted files out of the diff', () => {
    const seen: string[][] = []
    changedFiles(ref(A, B), args => {
      seen.push(args)
      return ''
    })
    expect(seen[0]).toContain('--diff-filter=d')
  })
})

describe('planRuns (#3604)', () => {
  it('groups changed modules by workspace', () => {
    const runs = planRuns([
      'frontend/src/a.tsx',
      'packages/analytics-core/src/b.ts',
      'packages/collector-cli/src/c.ts',
      'packages/mcp-server/src/d.ts',
      'packages/shared-contracts/src/e.ts',
      'scripts/lib/f.ts',
    ])
    expect(runs.map(r => [r.name, r.files])).toEqual([
      ['frontend', ['frontend/src/a.tsx']],
      ['analytics-core', ['packages/analytics-core/src/b.ts']],
      ['collector-cli', ['packages/collector-cli/src/c.ts']],
      ['mcp-server', ['packages/mcp-server/src/d.ts']],
      ['shared-contracts', ['packages/shared-contracts/src/e.ts']],
      ['scripts', ['scripts/lib/f.ts']],
    ])
  })

  it('keeps the frontend to its unit project', () => {
    const [run] = planRuns(['frontend/src/a.ts'])
    expect(run?.vitestArgs).toEqual(['--root', 'frontend', '--project', 'unit'])
  })

  it('names a root or config that exists for every workspace', () => {
    const runs = planRuns([
      'frontend/a.ts',
      'packages/analytics-core/a.ts',
      'packages/collector-cli/a.ts',
      'packages/mcp-server/a.ts',
      'packages/shared-contracts/a.ts',
      'scripts/a.ts',
    ])
    for (const run of runs) {
      const [flag, value] = run.vitestArgs as [string, string]
      const config =
        flag === '--root' ? path.join(value, 'vitest.config.ts') : value
      expect(existsSync(path.join(root, config)), config).toBe(true)
    }
  })

  it('picks nothing for docs, workflows, hooks and shell scripts', () => {
    expect(
      planRuns([
        'README.md',
        'frontend/README.md',
        'docs/a.json',
        '.github/workflows/deploy.yml',
        '.husky/pre-push',
        'scripts/test-lock.sh',
      ])
    ).toEqual([])
  })
})

describe('runPrePush (#3604)', () => {
  function deps(files: string[] | null, status = 0) {
    const commands: string[][] = []
    const logs: string[] = []
    const d: PrePushDeps = {
      stdin: ref(A, B),
      git: fakeGit(files ? { [`${B}..${A}`]: files } : {}, files ? MB : ''),
      run: command => {
        commands.push(command)
        return status
      },
      log: message => logs.push(message),
      cwd: '/repo',
    }
    return { d, commands, logs }
  }

  it('runs vitest related under the test lock with 2 workers', () => {
    const { d, commands } = deps(['frontend/src/a.ts'])
    expect(runPrePush(d)).toBe(0)
    expect(commands).toEqual([
      [
        'sh',
        'scripts/test-lock.sh',
        'npx',
        'vitest',
        'related',
        '--run',
        '--root',
        'frontend',
        '--project',
        'unit',
        '--maxWorkers=2',
        '--passWithNoTests',
        '/repo/frontend/src/a.ts',
      ],
    ])
  })

  it('skips and says so when nothing testable changed', () => {
    const { d, commands, logs } = deps(['docs/x.md'])
    expect(runPrePush(d)).toBe(0)
    expect(commands).toEqual([])
    expect(logs.join('\n')).toContain('no testable files changed')
  })

  it('stops at the first failing run and returns its exit code', () => {
    const { d, commands } = deps(['frontend/a.ts', 'scripts/b.ts'], 75)
    expect(runPrePush(d)).toBe(75)
    expect(commands).toHaveLength(1)
  })

  it('runs the whole unit project when the changes cannot be worked out', () => {
    const { d, commands } = deps(null)
    expect(runPrePush(d)).toBe(0)
    expect(commands).toEqual([
      [
        'sh',
        'scripts/test-lock.sh',
        'npm',
        'run',
        'test:unit',
        '--workspace=frontend',
        '--',
        '--maxWorkers=2',
      ],
    ])
  })
})
