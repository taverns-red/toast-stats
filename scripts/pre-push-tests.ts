/**
 * The pre-push hook's test run (#3604). Reads git's ref lines on stdin and
 * runs the tests related to what they push. The logic is in
 * ./lib/prePushSelection.ts.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { runPrePush } from './lib/prePushSelection.js'

// git exports GIT_DIR and friends to hooks; a test that spawns git must not
// inherit them, or it works on this repository instead of its own.
const testEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
)

process.exit(
  runPrePush({
    stdin: readFileSync(0, 'utf8'),
    git: args => {
      const r = spawnSync('git', args, {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
      return r.status === 0 ? r.stdout : null
    },
    run: ([command, ...args], dir) =>
      spawnSync(command as string, args, {
        cwd: dir,
        stdio: 'inherit',
        env: testEnv,
      }).status ?? 1,
    log: message => console.error(message),
    cwd: process.cwd(),
  })
)
