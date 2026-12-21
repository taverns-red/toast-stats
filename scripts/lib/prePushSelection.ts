/**
 * Which tests a push needs (#3604, ops ADR 0028 in taverns-red/ops): the
 * ones related to the pushed files, per workspace. CI runs the full suite.
 *
 * Git and the test command are injected; scripts/pre-push-tests.ts wires the
 * real ones. Pinned by prePushSelection.test.ts.
 */

/** Runs git with these arguments: its stdout, or null when it fails. */
export type Git = (args: string[]) => string | null

export interface Run {
  name: string
  vitestArgs: string[]
  files: string[]
}

export interface PrePushDeps {
  /** git's pre-push input, one `<ref> <sha> <remote ref> <remote sha>` a line */
  stdin: string
  git: Git
  /** Runs a command and returns its exit code. */
  run: (command: string[]) => number
  log: (message: string) => void
  /** The repo root. */
  cwd: string
}

const ZERO = /^0+$/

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
    // The integration project's page mounts run on CI only (#482).
    vitestArgs: ['--root', 'frontend', '--project', 'unit'],
  },
  ...PACKAGES.map(name => ({
    name,
    prefix: `packages/${name}/`,
    vitestArgs: ['--root', `packages/${name}`],
  })),
  {
    name: 'scripts',
    prefix: 'scripts/',
    vitestArgs: ['--config', 'scripts/vitest.config.ts'],
  },
]

/** Files vitest can follow through imports. */
const MODULE = /\.(m|c)?[jt]sx?$|\.(json|css)$/

/**
 * The files the push changes, deletions left out. An existing branch is
 * compared with its remote sha, a new one with where it left origin/main.
 * Null when neither base can be worked out.
 */
export function changedFiles(stdin: string, git: Git): string[] | null {
  const refs = stdin
    .split('\n')
    .map(line => line.trim().split(/\s+/))
    .filter(parts => parts.length === 4)
    .map(([, local, , remote]) => ({
      local: local as string,
      remote: remote as string,
    }))
  if (refs.length === 0) refs.push({ local: 'HEAD', remote: '' })

  const diff = (base: string, head: string) =>
    git(['diff', '--name-only', '--diff-filter=d', base, head])

  const files = new Set<string>()
  for (const { local, remote } of refs) {
    if (ZERO.test(local)) continue
    let out = remote && !ZERO.test(remote) ? diff(remote, local) : null
    if (out === null) {
      const base = git(['merge-base', 'origin/main', local])?.trim()
      out = base ? diff(base, local) : null
    }
    if (out === null) return null
    for (const file of out.split('\n')) if (file) files.add(file)
  }
  return [...files]
}

/** One `vitest related` run per workspace with changed modules. */
export function planRuns(files: string[]): Run[] {
  return WORKSPACES.map(({ name, prefix, vitestArgs }) => ({
    name,
    vitestArgs,
    files: files.filter(f => f.startsWith(prefix) && MODULE.test(f)),
  })).filter(run => run.files.length > 0)
}

const locked = (command: string[]) => ['sh', 'scripts/test-lock.sh', ...command]

/** Returns the hook's exit code. */
export function runPrePush(deps: PrePushDeps): number {
  const files = changedFiles(deps.stdin, deps.git)
  if (files === null) {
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
      ])
    )
  }

  const runs = planRuns(files)
  if (runs.length === 0) {
    deps.log(
      'pre-push: no testable files changed, so no tests to run here (CI runs the full suite).'
    )
    return 0
  }

  for (const run of runs) {
    deps.log(
      `pre-push: ${run.name}: tests related to ${run.files.length} changed file(s).`
    )
    const status = deps.run(
      locked([
        'npx',
        'vitest',
        'related',
        '--run',
        ...run.vitestArgs,
        // 2 workers: parallel pushes overloaded the shared machine (#3121).
        '--maxWorkers=2',
        // A changed file no test imports is a pass here. CI's full run keeps
        // passWithNoTests off (vitestZeroTestsGuard.test.ts).
        '--passWithNoTests',
        ...run.files.map(f => `${deps.cwd}/${f}`),
      ])
    )
    if (status !== 0) return status
  }
  return 0
}
