/**
 * Which tests a push needs (#3604, ops ADR 0028 in taverns-red/ops): the
 * ones related to the pushed files, per workspace. CI runs the full suite.
 *
 * What `related` cannot reach and no rule here adds (workflows, shell
 * scripts, snapshots, CSV fixtures, scripts/harness) is left to CI.
 *
 * Git and the test command are injected; scripts/pre-push-tests.ts wires the
 * real ones. Pinned by prePushSelection.test.ts.
 */

/** Runs git with these arguments: its stdout, or null when it fails. */
export type Git = (args: string[]) => string | null

export interface Run {
  name: string
  /** Where vitest runs, from the repo root: the directory CI runs it in. */
  dir: string
  vitestArgs: string[]
  files: string[]
  /** Run the whole suite: a source file of the workspace was deleted. */
  all: boolean
}

export interface PrePushDeps {
  /** git's pre-push input, one `<ref> <sha> <remote ref> <remote sha>` a line */
  stdin: string
  git: Git
  /** Runs a command in a directory and returns its exit code. */
  run: (command: string[], dir: string) => number
  log: (message: string) => void
  /** The repo root. */
  cwd: string
}

const ZERO = /^0+$/

import { isNonCodeFile } from './changedFilesGate.js'

const PACKAGES = [
  'analytics-core',
  'collector-cli',
  'mcp-server',
  'shared-contracts',
]

const WORKSPACES = [
  {
    name: 'frontend',
    prefix: 'frontend/',
    dir: 'frontend',
    // The integration project's page mounts run on CI only (#482).
    vitestArgs: ['--project', 'unit'],
  },
  ...PACKAGES.map(name => ({
    name,
    prefix: `packages/${name}/`,
    dir: `packages/${name}`,
    vitestArgs: [],
  })),
  {
    name: 'videos',
    prefix: 'videos/',
    dir: 'videos',
    vitestArgs: [],
  },
  {
    name: 'scripts',
    prefix: 'scripts/',
    dir: '',
    vitestArgs: ['--config', 'scripts/vitest.config.ts'],
  },
]

/** Files vitest can follow through imports. */
const MODULE = /\.(m|c)?[jt]sx?$|\.(json|css)$/

/**
 * The frontend reads packages through their built output, which `related`
 * cannot follow, so these run its whole unit project.
 */
const reachesFrontend = (file: string) =>
  file === 'package.json' ||
  file === 'package-lock.json' ||
  (file.startsWith('packages/') && !isNonCodeFile(file))

const HOOK_FILES = [
  '.husky/pre-push',
  'scripts/pre-push-tests.ts',
  'scripts/lib/prePushSelection.ts',
  'scripts/test-lock.sh',
]

/** Name filters for the hook's own tests in scripts/lib/__tests__. */
const HOOK_TESTS = ['prePush', 'huskyWorktreeHooks', 'testLock']

const TEST_FILE = /\.(test|spec|smoke)\.[^/]*$/

/**
 * The files the push changes, deletions left out. An existing branch is
 * compared with its remote sha, a new one with where it left origin/main.
 * Null when neither base can be worked out.
 */
export function changedFiles(stdin: string, git: Git): string[] | null {
  return diffFiles(stdin, git, ['--diff-filter=d'])
}

/** The files the push deletes, a rename's old path included. */
export function deletedFiles(stdin: string, git: Git): string[] | null {
  return diffFiles(stdin, git, ['--diff-filter=D', '--no-renames'])
}

function diffFiles(stdin: string, git: Git, filter: string[]): string[] | null {
  const refs = stdin
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .filter(parts => parts.length === 4)
    .map(([, local, , remote]) => ({
      local: local as string,
      remote: remote as string,
    }))
  if (refs.length === 0) refs.push({ local: 'HEAD', remote: '' })

  // -z: line output quotes non-ASCII names, which would then match nothing.
  // Pinned by the real-git case in prePushSelection.test.ts.
  const diff = (base: string, head: string) =>
    git(['diff', '-z', '--name-only', ...filter, base, head])

  const files = new Set<string>()
  for (const { local, remote } of refs) {
    if (ZERO.test(local)) continue
    let out = remote && !ZERO.test(remote) ? diff(remote, local) : null
    if (out === null) {
      const base = git(['merge-base', 'origin/main', local])?.trim()
      out = base ? diff(base, local) : null
    }
    if (out === null) return null
    for (const file of out.split('\0')) if (file) files.add(file)
  }
  return [...files]
}

/**
 * One run per workspace with changed or deleted modules, plus the hook's own
 * tests when the hook changes. `vitest related` cannot follow an import of a
 * deleted file, so a deleted source file runs the workspace's whole suite.
 */
export function planRuns(files: string[], deleted: string[] = []): Run[] {
  const touched = [...files, ...deleted]
  const runs = WORKSPACES.map(({ name, prefix, dir, vitestArgs }) => {
    const inWorkspace = (f: string) => f.startsWith(prefix) && MODULE.test(f)
    return {
      name,
      dir,
      vitestArgs,
      files: files.filter(inWorkspace),
      all:
        deleted.some(f => inWorkspace(f) && !TEST_FILE.test(f)) ||
        (name === 'frontend' && touched.some(reachesFrontend)),
    }
  }).filter(run => run.all || run.files.length > 0)

  if (
    touched.some(f => HOOK_FILES.includes(f)) &&
    !runs.some(run => run.name === 'scripts' && run.all)
  ) {
    runs.push({
      name: 'hook',
      dir: '',
      vitestArgs: ['--config', 'scripts/vitest.config.ts', ...HOOK_TESTS],
      files: [],
      all: true,
    })
  }
  return runs
}

/** Returns the hook's exit code. */
export function runPrePush(deps: PrePushDeps): number {
  const locked = (command: string[]) => [
    'sh',
    `${deps.cwd}/scripts/test-lock.sh`,
    ...command,
  ]
  const files = changedFiles(deps.stdin, deps.git)
  const deleted = deletedFiles(deps.stdin, deps.git)
  if (files === null || deleted === null) {
    deps.log(
      'pre-push: could not work out what changed, so running the frontend unit tests.'
    )
    return deps.run(
      locked([
        'npm',
        'run',
        'test:unit',
        '--workspace=frontend',
        '--',
        '--maxWorkers=2',
      ]),
      deps.cwd
    )
  }

  const runs = planRuns(files, deleted)
  if (runs.length === 0) {
    deps.log(
      'pre-push: no testable files changed, so no tests to run here (CI runs the full suite).'
    )
    return 0
  }

  for (const run of runs) {
    deps.log(
      run.all
        ? `pre-push: ${run.name}: running all of these tests (related files cannot reach this change).`
        : `pre-push: ${run.name}: tests related to ${run.files.length} changed file(s).`
    )
    // 2 workers: parallel pushes overloaded the shared machine (#3121).
    const workers = '--maxWorkers=2'
    const command = run.all
      ? ['--run', ...run.vitestArgs, workers]
      : [
          'related',
          '--run',
          ...run.vitestArgs,
          workers,
          // A changed file no test imports is a pass here. CI's full run keeps
          // passWithNoTests off (vitestZeroTestsGuard.test.ts).
          '--passWithNoTests',
          ...run.files.map(f => `${deps.cwd}/${f}`),
        ]
    const status = deps.run(
      locked(['npx', 'vitest', ...command]),
      // Tests resolve fixtures from the working directory.
      run.dir ? `${deps.cwd}/${run.dir}` : deps.cwd
    )
    if (status !== 0) return status
  }
  return 0
}
