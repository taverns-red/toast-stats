/**
 * scripts/prune-daily-snapshots.ts must not delete with an implied target
 * (#3487). Its `--target` default is `snapshots`, which is not yet cleared
 * to execute: `--execute` needs `--target raw-csv` on the command line
 * until a dry run of the snapshots target has been reviewed.
 *
 * No GCS call is possible: STORAGE_EMULATOR_HOST points at a closed port and
 * the bucket name does not exist.
 */

import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..'
)
const TSX = path.join(REPO, 'node_modules/.bin/tsx')
const CLI = path.join(REPO, 'scripts/prune-daily-snapshots.ts')

const MESSAGE =
  '--execute needs an explicit --target (raw-csv or snapshots). ' +
  'Only --target raw-csv can execute until a dry run of the snapshots ' +
  'target has been reviewed.'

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
    '--execute supports only --target raw-csv until a dry run of the ' +
    'snapshots target has been reviewed.'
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

  it('finds the script from the test file, not from the working directory (#3549)', () => {
    const root = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../..'
    )
    const r = spawnSync(
      path.join(root, 'node_modules/.bin/vitest'),
      [
        '--run',
        '--root',
        root,
        '--config',
        path.join(root, 'scripts/vitest.config.ts'),
        '--maxWorkers=1',
        '-t',
        'its only caller passes',
        'pruneDailySnapshotsTarget',
      ],
      { cwd: os.tmpdir(), encoding: 'utf-8', timeout: 60_000 }
    )

    expect(r.stdout + r.stderr).toContain('1 passed')
    expect(r.status).toBe(0)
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
