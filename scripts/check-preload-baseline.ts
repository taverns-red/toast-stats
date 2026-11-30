#!/usr/bin/env tsx
/**
 * check-preload-baseline — fail when the chunks the district page loads move
 * against frontend/preload-baseline.json (#3393).
 *
 * Usage (after `npm run build:frontend`):
 *   npx tsx scripts/check-preload-baseline.ts [distDir] [--update]
 *
 * Prints the current lists as JSON on stdout (R4: diagnostics on stderr) and
 * exits 1 when either list moved by more than the baseline's tolerance.
 * `--update` rewrites the baseline from the build instead.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  compareToBaseline,
  indexPreloads,
  routeChunks,
  type PreloadBaseline,
} from './lib/preloadBaseline'

const args = process.argv.slice(2)
const update = args.includes('--update')
const dist = resolve(args.find(a => !a.startsWith('--')) ?? 'frontend/dist')
const baselinePath = resolve('frontend/preload-baseline.json')
const DISTRICT_ROUTE_CHUNK_PREFIX = 'DistrictDetailPage-'

const indexPath = join(dist, 'index.html')
if (!existsSync(indexPath)) {
  console.error(`check-preload-baseline: ${indexPath} not found; build first`)
  process.exit(2)
}
const html = readFileSync(indexPath, 'utf-8')
const read = (name: string): string | null => {
  const p = join(dist, 'assets', name)
  return existsSync(p) ? readFileSync(p, 'utf-8') : null
}
const routeChunk = readdirSync(join(dist, 'assets')).find(
  n => n.startsWith(DISTRICT_ROUTE_CHUNK_PREFIX) && n.endsWith('.js')
)
if (routeChunk === undefined) {
  console.error(
    `check-preload-baseline: no ${DISTRICT_ROUTE_CHUNK_PREFIX}*.js chunk; the district check would be vacuous`
  )
  process.exit(1)
}

const actual = {
  indexPreloads: indexPreloads(html),
  districtRoute: routeChunks(html, routeChunk, read),
}
process.stdout.write(JSON.stringify(actual, null, 2) + '\n')

const baseline = JSON.parse(
  readFileSync(baselinePath, 'utf-8')
) as PreloadBaseline

if (update) {
  const next: PreloadBaseline = { tolerance: baseline.tolerance, ...actual }
  writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n')
  console.error(`check-preload-baseline: wrote ${baselinePath}`)
  process.exit(0)
}

const { ok, failures } = compareToBaseline(baseline, actual)
for (const f of failures) console.error(`check-preload-baseline: ${f}`)
if (!ok) process.exit(1)
console.error(
  `check-preload-baseline: OK (${actual.indexPreloads.length} modulepreloads, ` +
    `${actual.districtRoute.length} district route chunks)`
)
