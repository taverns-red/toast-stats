/**
 * How the gap opened (#3593). Node's default stdin is a socket, and bash then
 * takes `bash -c` for a remote shell and reads ~/.bashrc, unless SHLVL already
 * counts an outer shell. So the same command can reach a developer's tools on
 * one launch path and not another. The developer here is made up.
 *
 * This file runs the setup a second time, so it cannot show that the configs
 * load it: scriptTestSignIns.test.ts does that.
 */
import { describe, it, expect, vi, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'

// Only system folders: nothing a cloud tool is installed in.
const OWN_ENV = { PATH: '/usr/bin:/bin' }

const developer = fs.mkdtempSync(path.join(os.tmpdir(), 'made-up-home-'))
fs.writeFileSync(
  path.join(developer, '.bashrc'),
  'export SIGN_IN_MARKER=read\n'
)

const marker = (env: NodeJS.ProcessEnv): string =>
  spawnSync('bash', ['-c', 'printf %s "${SIGN_IN_MARKER-}"'], {
    encoding: 'utf-8',
    env,
  }).stdout

const withoutShlvl = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => name !== 'SHLVL'))

// Before the setup: the developer's own HOME, named so it is left alone.
const before = {
  unset: marker({ ...OWN_ENV, HOME: developer }),
  set: marker({ ...OWN_ENV, HOME: developer, SHLVL: '1' }),
}

// The setup, run again in a shell whose HOME is the developer's.
process.env['HOME'] = developer
vi.resetModules()
await import('../../test-setup/noCloudSignIns.js')

afterAll(() => fs.rmSync(developer, { recursive: true, force: true }))

describe('a shell start-up file in the developer HOME (#3593)', () => {
  it('is read by bash -c when SHLVL is unset', () => {
    expect(before.unset).toBe('read')
  })

  it('is not read when SHLVL counts an outer shell', () => {
    expect(before.set).toBe('')
  })

  it.each<[string, () => NodeJS.ProcessEnv]>([
    ['the inherited environment', () => withoutShlvl(process.env)],
    ['an environment the test builds itself', () => ({ ...OWN_ENV })],
    ['SHLVL set', () => ({ ...process.env, SHLVL: '1' })],
  ])('is out of reach after the setup: %s', (_name, env) => {
    expect(marker(env())).toBe('')
  })
})
