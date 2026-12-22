import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { writeStubExecutable } from './stubExecutable.js'

/**
 * scripts/pre-push-tests.ts wires git and the test command to
 * prePushSelection (#3604). These run the real script with a stub `git` and a
 * stub test-lock.sh, so no failure can come out as a passing push.
 */

const root = path.resolve(__dirname, '../../..')
const SCRIPT = path.join(root, 'scripts/pre-push-tests.ts')
const STDIN = `refs/heads/x ${'a'.repeat(40)} refs/heads/x ${'b'.repeat(40)}\n`

const WORKING_GIT = `case "$*" in
  *--diff-filter=D*) ;;
  diff*) printf 'scripts/a.ts\\0' ;;
  *) echo base ;;
esac`

describe('scripts/pre-push-tests.ts (#3604)', () => {
  let dir: string
  let log: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'prepush-run-3604-'))
    log = path.join(dir, 'calls.log')
    mkdirSync(path.join(dir, 'bin'))
    mkdirSync(path.join(dir, 'scripts'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function run(git: string, runner: string) {
    writeStubExecutable(path.join(dir, 'bin/git'), `${git}\n`)
    writeStubExecutable(
      path.join(dir, 'scripts/test-lock.sh'),
      `echo "$*" >> "${log}"\n${runner}\n`
    )
    const result = spawnSync(
      path.join(root, 'node_modules/.bin/tsx'),
      [SCRIPT],
      {
        cwd: dir,
        input: STDIN,
        encoding: 'utf-8',
        env: {
          PATH: `${path.join(dir, 'bin')}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
          HOME: dir,
        },
      }
    )
    let calls: string[] = []
    try {
      calls = readFileSync(log, 'utf-8').trim().split('\n')
    } catch {
      // nothing ran
    }
    return { status: result.status, calls }
  }

  it('exits 0 when the related tests pass', () => {
    const r = run(WORKING_GIT, 'exit 0')
    expect(r.status).toBe(0)
    expect(r.calls).toHaveLength(1)
    expect(r.calls[0]).toMatch(/^npx vitest related /)
  })

  it("exits with a failing runner's code", () => {
    expect(run(WORKING_GIT, 'exit 3').status).toBe(3)
  })

  it('fails when the runner is killed by a signal (no exit status)', () => {
    const r = run(WORKING_GIT, 'kill -9 $$')
    expect(r.status).toBe(1)
    expect(r.calls).toHaveLength(1)
  })

  it('runs the unit suite, never a skip, when git fails', () => {
    const r = run('exit 128', 'exit 0')
    expect(r.calls).toEqual([
      'npm run test:unit --workspace=frontend -- --maxWorkers=2',
    ])
  })

  it('fails when git fails and the fallback run fails', () => {
    expect(run('exit 128', 'exit 1').status).toBe(1)
  })
})
