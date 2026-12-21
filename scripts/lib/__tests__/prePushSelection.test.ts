import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { gitEnv } from './gitEnv'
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
      // `git diff -z`: every name ends in NUL.
      return files ? files.map(f => `${f}\0`).join('') : null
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

  // git quotes such names in line output, which hid them from the plan.
  it('reads a non-ASCII file name from a real git diff', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'prepush-3604-git-'))
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, env: gitEnv(), encoding: 'utf-8' })
    const commit = () => {
      git('add', '-A')
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'c')
      return git('rev-parse', 'HEAD').trim()
    }
    try {
      git('init', '-q')
      writeFileSync(path.join(dir, 'a.ts'), 'a')
      const base = commit()
      writeFileSync(path.join(dir, 'café.test.ts'), 'b')
      const head = commit()

      expect(changedFiles(ref(head, base), args => git(...args))).toEqual([
        'café.test.ts',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
      'videos/src/g.ts',
      'scripts/lib/f.ts',
    ])
    expect(runs.map(r => [r.name, r.files])).toEqual([
      ['frontend', ['frontend/src/a.tsx']],
      ['analytics-core', ['packages/analytics-core/src/b.ts']],
      ['collector-cli', ['packages/collector-cli/src/c.ts']],
      ['mcp-server', ['packages/mcp-server/src/d.ts']],
      ['shared-contracts', ['packages/shared-contracts/src/e.ts']],
      ['videos', ['videos/src/g.ts']],
      ['scripts', ['scripts/lib/f.ts']],
    ])
  })

  it('keeps the frontend to its unit project', () => {
    const [run] = planRuns(['frontend/src/a.ts'])
    expect(run?.vitestArgs).toEqual(['--project', 'unit'])
  })

  it('names a directory with a vitest config for every workspace', () => {
    const runs = planRuns([
      'frontend/a.ts',
      'packages/analytics-core/a.ts',
      'packages/collector-cli/a.ts',
      'packages/mcp-server/a.ts',
      'packages/shared-contracts/a.ts',
      'videos/a.ts',
      'scripts/a.ts',
    ])
    for (const run of runs) {
      const config = run.vitestArgs.includes('--config')
        ? (run.vitestArgs[1] as string)
        : path.join(run.dir, 'vitest.config.ts')
      expect(existsSync(path.join(root, config)), config).toBe(true)
    }
  })

  it('picks nothing for docs, workflows, other hooks and shell scripts', () => {
    expect(
      planRuns([
        'README.md',
        'frontend/README.md',
        'docs/a.json',
        '.github/workflows/deploy.yml',
        '.husky/pre-commit',
        'scripts/check-hosting-site.sh',
        'packages/mcp-server/README.md',
      ])
    ).toEqual([])
  })
})

describe('runPrePush (#3604)', () => {
  function deps(files: string[] | null, status = 0, deleted: string[] = []) {
    const commands: string[][] = []
    const dirs: string[] = []
    const logs: string[] = []
    const d: PrePushDeps = {
      stdin: ref(A, B),
      git: args => {
        const answer = fakeGit(
          files ? { [`${B}..${A}`]: files } : {},
          files ? MB : ''
        )
        if (!args.includes('--diff-filter=D')) return answer(args)
        return files ? deleted.map(f => `${f}\0`).join('') : null
      },
      run: (command, dir) => {
        commands.push(command)
        dirs.push(dir)
        return status
      },
      log: message => logs.push(message),
      cwd: '/repo',
    }
    return { d, commands, dirs, logs }
  }

  it('runs vitest related under the test lock with 2 workers', () => {
    const { d, commands } = deps(['frontend/src/a.ts'])
    expect(runPrePush(d)).toBe(0)
    expect(commands).toEqual([
      [
        'sh',
        '/repo/scripts/test-lock.sh',
        'npx',
        'vitest',
        'related',
        '--run',
        '--project',
        'unit',
        '--maxWorkers=2',
        '--passWithNoTests',
        '/repo/frontend/src/a.ts',
      ],
    ])
  })

  // CI runs each workspace's tests from its own directory, and some tests
  // resolve fixtures from it (pmtilesFixture.test.ts).
  it('starts each run in the directory its tests expect', () => {
    const { d, dirs } = deps([
      'frontend/a.ts',
      'packages/mcp-server/b.ts',
      'scripts/c.ts',
    ])
    expect(runPrePush(d)).toBe(0)
    expect(dirs).toEqual([
      '/repo/frontend',
      '/repo/packages/mcp-server',
      '/repo',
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
        '/repo/scripts/test-lock.sh',
        'npm',
        'run',
        'test:unit',
        '--workspace=frontend',
        '--',
        '--maxWorkers=2',
      ],
    ])
  })

  // `related` cannot follow an import of a file that is gone.
  it('runs a workspace in full when one of its source files is deleted', () => {
    const { d, commands } = deps([], 0, ['frontend/src/gone.ts'])
    expect(runPrePush(d)).toBe(0)
    expect(commands).toEqual([
      [
        'sh',
        '/repo/scripts/test-lock.sh',
        'npx',
        'vitest',
        '--run',
        '--project',
        'unit',
        '--maxWorkers=2',
      ],
    ])
  })

  it('runs that workspace once, and others by related files', () => {
    const { d, commands } = deps(['scripts/a.ts', 'frontend/src/b.ts'], 0, [
      'scripts/lib/gone.ts',
    ])
    expect(runPrePush(d)).toBe(0)
    expect(commands.map(c => c.slice(4))).toEqual([
      expect.arrayContaining(['related', '/repo/frontend/src/b.ts']),
      ['--run', '--config', 'scripts/vitest.config.ts', '--maxWorkers=2'],
    ])
  })

  it('runs nothing for a deleted test or a deleted document', () => {
    const { d, commands } = deps([], 0, [
      'frontend/src/a.test.tsx',
      'docs/x.json',
      'README.md',
    ])
    expect(runPrePush(d)).toBe(0)
    expect(commands).toEqual([])
  })

  it('asks git for both sides of a rename', () => {
    const seen: string[][] = []
    const { d } = deps([])
    runPrePush({
      ...d,
      git: args => {
        seen.push(args)
        return ''
      },
    })
    const deletions = seen.find(a => a.includes('--diff-filter=D'))
    expect(deletions).toContain('--no-renames')
    expect(deletions).toContain('-z')
  })
})

/** What the old hook's whole-unit-project run covered that `related` cannot. */
describe('what `vitest related` cannot reach (#3604)', () => {
  const unit = (files: string[], deleted: string[] = []) =>
    planRuns(files, deleted).find(r => r.name === 'frontend')

  it.each([
    'package.json',
    'package-lock.json',
    'packages/analytics-core/src/a.ts',
    'packages/shared-contracts/package.json',
  ])('runs the whole frontend unit project for %s', file => {
    expect(unit([file])?.all).toBe(true)
    expect(unit([], [file])?.all).toBe(true)
  })

  it('does not for a nested package.json or a package document', () => {
    expect(unit(['frontend/package.json'])?.all).toBe(false)
    expect(unit(['packages/mcp-server/README.md'])).toBeUndefined()
  })

  it.each([
    '.husky/pre-push',
    'scripts/pre-push-tests.ts',
    'scripts/lib/prePushSelection.ts',
    'scripts/test-lock.sh',
  ])("runs the hook's own tests when %s changes or goes", file => {
    for (const runs of [planRuns([file]), planRuns([], [file])]) {
      const hook = runs.find(r => r.name === 'hook')
      // A whole scripts run already includes them.
      if (runs.some(r => r.name === 'scripts' && r.all)) {
        expect(hook).toBeUndefined()
        continue
      }
      expect(hook?.dir).toBe('')
      expect(hook?.all).toBe(true)
      expect(hook?.vitestArgs).toEqual([
        '--config',
        'scripts/vitest.config.ts',
        'prePush',
        'huskyWorktreeHooks',
        'testLock',
      ])
    }
  })

  it('names filters that each match a real test file', () => {
    const tests = readdirSync(path.join(root, 'scripts/lib/__tests__'))
    for (const filter of ['prePush', 'huskyWorktreeHooks', 'testLock']) {
      expect(
        tests.some(t => t.includes(filter)),
        filter
      ).toBe(true)
    }
  })
})
