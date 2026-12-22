import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { writeStubExecutable } from './stubExecutable.js'

/**
 * The pre-push hook hands the push to scripts/pre-push-tests.ts, which runs
 * only the related tests (#3604, ops ADR 0028). What it runs, the worker cap
 * (#3121) and the test lock (#3142, #3172) are pinned in
 * prePushSelection.test.ts. These run the real hook against a stub `npx`.
 */

const root = path.resolve(__dirname, '../../..')
const STDIN = 'refs/heads/x aaa refs/heads/x bbb\n'

describe('.husky/pre-push (#3604)', () => {
  let dir: string
  let log: string

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'prepush-3604-'))
    log = path.join(dir, 'calls.log')
    mkdirSync(path.join(dir, 'node_modules'))
    mkdirSync(path.join(dir, 'bin'))
    stub('npm', `echo "npm $*" >> "${log}"`)
    stub('npx', `echo "npx $*" >> "${log}"\ncat >> "${log}"\nexit $STUB_EXIT`)
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  function stub(name: string, body: string): void {
    writeStubExecutable(path.join(dir, 'bin', name), `${body}\n`)
  }

  function runHook(exit = '0') {
    return spawnSync('sh', ['-e', path.join(root, '.husky/pre-push')], {
      cwd: dir,
      input: STDIN,
      encoding: 'utf-8',
      env: {
        PATH: `${path.join(dir, 'bin')}:/usr/bin:/bin`,
        HOME: dir,
        STUB_EXIT: exit,
      },
    })
  }

  function calls(): string[] {
    try {
      return readFileSync(log, 'utf-8').trim().split('\n')
    } catch {
      return []
    }
  }

  it('passes the pushed refs to the related-test runner, never the whole suite', () => {
    const result = runHook()

    expect(result.status).toBe(0)
    expect(calls()).toEqual(['npx tsx scripts/pre-push-tests.ts', STDIN.trim()])
  })

  it("fails the push with the runner's exit code", () => {
    expect(runHook('75').status).toBe(75)
  })

  it('still stops with the npm install message when node_modules is missing', () => {
    rmSync(path.join(dir, 'node_modules'), { recursive: true })

    const result = runHook()

    expect(result.status).toBe(1)
    expect(result.stderr).toContain("Run 'npm install' here")
    expect(calls()).toEqual([])
  })
})
