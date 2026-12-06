/**
 * scripts/prune-daily-snapshots.ts must not delete with an implied target
 * (#3487). Its `--target` default is `snapshots`, and that target classes
 * every month-end folder for deletion (the keeper dates are raw collection
 * dates, the folders are month-end dates). Until the mapping is fixed,
 * `--execute` needs `--target` on the command line.
 *
 * No GCS call is possible: STORAGE_EMULATOR_HOST points at a closed port and
 * the bucket name does not exist.
 */

import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'

const REPO = process.cwd()
const TSX = path.join(REPO, 'node_modules/.bin/tsx')
const CLI = path.join(REPO, 'scripts/prune-daily-snapshots.ts')

const MESSAGE =
  '--execute needs an explicit --target (raw-csv or snapshots). ' +
  '--target snapshots is unsafe until #3487 is fixed.'

const run = (args: string[]) =>
  spawnSync(TSX, [CLI, ...args], {
    cwd: REPO,
    encoding: 'utf-8',
    timeout: 60_000,
    env: {
      ...process.env,
      GCS_BUCKET: '',
      STORAGE_EMULATOR_HOST: 'http://127.0.0.1:1',
    },
  })

describe('prune-daily-snapshots --execute needs --target (#3487)', () => {
  it('refuses --execute with no --target before touching GCS', () => {
    const r = run(['--execute', '--bucket', 'ts-3487-no-such-bucket'])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain(MESSAGE)
    expect(r.stdout).not.toContain('Step 1')
  }, 60_000)

  const RAW_CSV_ONLY =
    '--execute supports only --target raw-csv until #3487 is fixed; ' +
    '--target snapshots would delete month-end snapshots.'
  const BUCKET = ['--bucket', 'ts-3487-no-such-bucket']

  it.each([
    [['--execute', '--target', 'snapshots']],
    [['--execute', '--target', 'both']],
    [['--target', 'raw-csv', '--target', 'snapshots', '--execute']],
    [['--execute', '--target=snapshots']],
    [['--execute', '--target=both']],
  ])(
    'refuses %j before touching GCS',
    args => {
      const r = run([...args, ...BUCKET])

      expect(r.status).not.toBe(0)
      expect(r.stderr).toContain(RAW_CSV_ONLY)
      expect(r.stdout).not.toContain('Step 1')
    },
    60_000
  )

  it('rejects an unknown --target=value', () => {
    const r = run(['--execute', '--target=bogus', ...BUCKET])

    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('Unknown --target value')
    expect(r.stdout).not.toContain('Step 1')
  }, 60_000)

  it('accepts --execute --target=raw-csv', () => {
    const r = run(['--execute', '--target=raw-csv', ...BUCKET])

    expect(r.stderr).not.toContain(MESSAGE)
    expect(r.stderr).not.toContain(RAW_CSV_ONLY)
    expect(r.stdout).toContain('Target: raw-csv')
  }, 60_000)

  it('its only caller passes --target raw-csv explicitly', () => {
    const src = fs.readFileSync(
      path.join(REPO, 'scripts/prune-month-end-pipeline.ts'),
      'utf-8'
    )
    const call = src.indexOf('scripts/prune-daily-snapshots.ts')
    expect(call).toBeGreaterThan(-1)
    expect(src.slice(call, call + 200)).toContain('`--target raw-csv`')
  })
})
