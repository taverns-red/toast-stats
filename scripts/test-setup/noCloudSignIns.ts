/**
 * Setup for every script test file (#3593): no gcloud, gsutil, gh, firebase,
 * kubectl, vercel or supabase sign-in is in reach of a test or of a process
 * it starts.
 *
 * A test can put a stand-in first on PATH and still reach the real tool,
 * because a shell start-up file may reorder PATH. So the sign-ins go instead:
 * HOME and the tools' config folders are empty temporary folders, which also
 * means there are no start-up files, and token variables are removed.
 *
 * A test that builds a child's env from scratch gets the same folders unless
 * it names them itself; without HOME, bash and gcloud look up the real one.
 *
 * The limit: a child that wipes its own env and starts another process is not
 * covered, and nothing in the repo does that today.
 *
 * Guarded by scripts/lib/__tests__/scriptTestSignIns.test.ts.
 */
import childProcess from 'node:child_process'
import * as fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { promisify } from 'node:util'
import { afterAll } from 'vitest'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'script-tests-home-'))
const folders = {
  HOME: root,
  CLOUDSDK_CONFIG: path.join(root, 'gcloud'),
  GH_CONFIG_DIR: path.join(root, 'gh'),
  XDG_CONFIG_HOME: path.join(root, 'config'),
}
for (const [name, dir] of Object.entries(folders)) {
  fs.mkdirSync(dir, { recursive: true })
  process.env[name] = dir
}

// kubectl reads ~/.kube/config unless this names another file.
const files = { KUBECONFIG: path.join(root, 'kubeconfig') }
for (const [name, file] of Object.entries(files)) {
  fs.writeFileSync(file, '')
  process.env[name] = file
}

for (const name of [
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
  // The agent's keys would still push over SSH from an empty HOME.
  'SSH_AUTH_SOCK',
]) {
  delete process.env[name]
}

// Only the options object of a child_process call has an `env`.
function withFolders(arg: unknown): unknown {
  if (typeof arg !== 'object' || arg === null || !('env' in arg)) return arg
  const env = arg.env as NodeJS.ProcessEnv | undefined
  if (!env) return arg
  const named = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined)
  )
  return { ...arg, env: { ...folders, ...files, ...named } }
}

type Call = ((...args: unknown[]) => unknown) & {
  [promisify.custom]?: (...args: unknown[]) => unknown
}

const sealed =
  (real: (...args: unknown[]) => unknown): Call =>
  (...args) =>
    real(...args.map(withFolders))

const calls = childProcess as unknown as Record<string, Call>
for (const name of [
  'exec',
  'execFile',
  'execFileSync',
  'execSync',
  'fork',
  'spawn',
  'spawnSync',
]) {
  const real = calls[name]!
  const wrapped = sealed(real)
  const promised = real[promisify.custom]
  if (promised) wrapped[promisify.custom] = sealed(promised)
  calls[name] = wrapped
}
syncBuiltinESMExports()

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
