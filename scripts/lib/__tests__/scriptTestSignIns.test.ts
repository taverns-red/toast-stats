/**
 * Guard (#3593): a process started by a script test has no cloud sign-in in
 * reach. It never calls a cloud tool; it only prints its own environment.
 * The setup that makes this true is scripts/test-setup/noCloudSignIns.ts.
 */
import { describe, it, expect } from 'vitest'
import {
  exec,
  execFile,
  execFileSync,
  spawn,
  spawnSync,
} from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'

const FOLDERS = [
  'HOME',
  'CLOUDSDK_CONFIG',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
] as const

const REMOVED = [
  'GOOGLE_APPLICATION_CREDENTIALS',
  'CLOUDSDK_AUTH_ACCESS_TOKEN',
  'CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE',
  'BOTO_CONFIG',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'FIREBASE_TOKEN',
  'BASH_ENV',
  'ZDOTDIR',
  'VERCEL_TOKEN',
  'SUPABASE_ACCESS_TOKEN',
  'CLOUDSDK_AUTH_ACCESS_TOKEN_FILE',
  'google_application_credentials',
  'GH_ENTERPRISE_TOKEN',
  'GITHUB_ENTERPRISE_TOKEN',
  'BOTO_PATH',
  'SSH_AUTH_SOCK',
]

const PRINT = [...FOLDERS, 'KUBECONFIG', ...REMOVED]
  .map(name => `printf '%s=%s\\n' ${name} "\${${name}-}"`)
  .join('; ')

// Only system folders: nothing a cloud tool is installed in.
const OWN_ENV = { PATH: '/usr/bin:/bin' }

const parse = (out: string): Record<string, string> =>
  Object.fromEntries(
    out
      .split('\n')
      .filter(line => line.includes('='))
      .map(line => {
        const at = line.indexOf('=')
        return [line.slice(0, at), line.slice(at + 1)]
      })
  )

const filesUnder = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => !entry.isDirectory())
    .map(entry => entry.name)

function expectNoSignIns(seen: Record<string, string>): void {
  for (const name of FOLDERS) {
    const dir = seen[name] ?? ''
    expect(dir, name).toContain(`${path.sep}script-tests-home-`)
    expect(
      filesUnder(dir).filter(file => file !== 'kubeconfig'),
      name
    ).toEqual([])
  }
  const kubeconfig = seen['KUBECONFIG'] ?? ''
  expect(kubeconfig).toContain(`${path.sep}script-tests-home-`)
  expect(fs.readFileSync(kubeconfig, 'utf-8')).toBe('')
  for (const name of REMOVED) expect(seen[name], name).toBe('')
}

const ways: Record<string, (env?: NodeJS.ProcessEnv) => Promise<string>> = {
  spawnSync: async env =>
    spawnSync('bash', ['-c', PRINT], { encoding: 'utf-8', env }).stdout,
  execFileSync: async env =>
    execFileSync('bash', ['-c', PRINT], { encoding: 'utf-8', env }),
  spawn: env =>
    new Promise((resolve, reject) => {
      const child = spawn('bash', ['-c', PRINT], { env })
      let out = ''
      child.stdout.on('data', chunk => (out += String(chunk)))
      child.on('error', reject)
      child.on('close', () => resolve(out))
    }),
  execFile: env =>
    new Promise((resolve, reject) => {
      execFile('bash', ['-c', PRINT], { env }, (error, out) =>
        error ? reject(error) : resolve(String(out))
      )
    }),
  'promisified execFile': async env =>
    (await promisify(execFile)('bash', ['-c', PRINT], { env })).stdout,
  'promisified exec': async env =>
    (await promisify(exec)(PRINT, { env })).stdout,
}

describe('script tests have no cloud sign-in in reach (#3593)', () => {
  describe.each(Object.entries(ways))('%s', (_name, run) => {
    it('with the inherited environment', async () => {
      expectNoSignIns(parse(await run()))
    })

    it('with an environment the test builds itself', async () => {
      expectNoSignIns(parse(await run({ ...OWN_ENV })))
    })
  })

  it('keeps a folder a test sets on purpose', () => {
    const own = fs.mkdtempSync(path.join(os.tmpdir(), 'own-home-'))
    const out = spawnSync('bash', ['-c', PRINT], {
      encoding: 'utf-8',
      env: { ...OWN_ENV, HOME: own },
    }).stdout
    expect(parse(out)['HOME']).toBe(own)
    fs.rmSync(own, { recursive: true, force: true })
  })

  it.each(['scripts/vitest.config.ts', 'scripts/harness/vitest.config.ts'])(
    '%s loads the setup',
    config => {
      expect(fs.readFileSync(config, 'utf-8')).toContain(
        "setupFiles: ['scripts/test-setup/noCloudSignIns.ts']"
      )
    }
  )

  it('vitest run from the repo root loads the setup too', async () => {
    const config = path.resolve('vitest.config.ts')
    const { default: root } = await import(config)
    expect(root.test.setupFiles).toEqual([
      'scripts/test-setup/noCloudSignIns.ts',
    ])
  })
})
