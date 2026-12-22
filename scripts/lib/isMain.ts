/**
 * Whether the module at `metaUrl` is the script node was started with. Both
 * sides are resolved: node resolves symlinks for the module and not for
 * argv, so a plain comparison skips main and exits 0.
 * Enforced by streetRewriteGuards.test.ts.
 */

import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export function isMain(metaUrl: string): boolean {
  const started = process.argv[1]
  if (!started) return false
  return realpathSync(started) === realpathSync(fileURLToPath(metaUrl))
}
