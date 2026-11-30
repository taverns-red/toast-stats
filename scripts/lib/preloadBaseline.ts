/**
 * preloadBaseline — catch a chunk split that tips in the PR that tips it (#3393).
 *
 * On PR #3392 one 8-line shared-contracts module made rolldown stop folding
 * about 24 small shared modules into the entry chunk. index.html went from 21
 * to 44 modulepreloads and the district page failed its Lighthouse size
 * budget, with nothing in the diff to say why. This compares the built
 * chunk lists, by name without the content hash, to a checked-in baseline
 * (`frontend/preload-baseline.json`), so the PR shows which chunks moved.
 */
import { htmlCriticalRoots, staticImports } from './criticalPath'

/** The checked-in shape of `frontend/preload-baseline.json`. */
export interface PreloadBaseline {
  /** Chunks a list may gain or lose, in total, before the check fails. */
  tolerance: number
  /** `<link rel="modulepreload">` chunks in index.html. */
  indexPreloads: string[]
  /** Chunks `/district/:id` loads over static imports before it renders. */
  districtRoute: string[]
}

export type PreloadLists = Omit<PreloadBaseline, 'tolerance'>

const PRELOAD_RE =
  /<link\b[^>]*\brel=["']modulepreload["'][^>]*\bhref=["']([^"']+)["']/gi

/** `vendor-Cxr5PN3I.js` -> `vendor`. Rolldown hashes are 8 url-safe chars. */
export function stripChunkHash(fileName: string): string {
  const base = fileName.slice(fileName.lastIndexOf('/') + 1)
  return base.replace(/-[A-Za-z0-9_-]{8}\.js$/, '').replace(/\.js$/, '')
}

/** index.html's modulepreload chunks, hash-free and sorted. */
export function indexPreloads(indexHtml: string): string[] {
  const out: string[] = []
  for (const m of indexHtml.matchAll(PRELOAD_RE)) {
    if (m[1] && m[1].endsWith('.js')) out.push(stripChunkHash(m[1]))
  }
  return out.sort()
}

/**
 * Every chunk a lazy route needs before it renders: the html roots, the
 * route's own chunk, and all they reach over static imports. Hash-free and
 * sorted; two chunks that share a name both appear.
 */
export function routeChunks(
  indexHtml: string,
  routeChunk: string,
  readChunk: (name: string) => string | null
): string[] {
  const seen = new Set<string>()
  const queue = [...htmlCriticalRoots(indexHtml), routeChunk]
  while (queue.length > 0) {
    const name = queue.shift() as string
    if (seen.has(name)) continue
    seen.add(name)
    const src = readChunk(name)
    if (src === null) continue
    for (const dep of staticImports(src)) if (!seen.has(dep)) queue.push(dep)
  }
  return [...seen].map(stripChunkHash).sort()
}

/** Multiset difference: what `actual` has beyond `baseline`, and short of it. */
export function diffChunkLists(
  baseline: readonly string[],
  actual: readonly string[]
): { added: string[]; removed: string[] } {
  const counts = new Map<string, number>()
  for (const n of baseline) counts.set(n, (counts.get(n) ?? 0) + 1)
  const added: string[] = []
  for (const n of actual) {
    const left = counts.get(n) ?? 0
    if (left > 0) counts.set(n, left - 1)
    else added.push(n)
  }
  const removed: string[] = []
  for (const [n, left] of counts) for (let i = 0; i < left; i++) removed.push(n)
  return { added: added.sort(), removed: removed.sort() }
}

const LIST_LABELS: Record<keyof PreloadLists, string> = {
  indexPreloads: 'index.html modulepreloads',
  districtRoute: 'district route (/district/:id) chunks',
}

/** One failure message per list that moved by more than the tolerance. */
export function compareToBaseline(
  baseline: PreloadBaseline,
  actual: PreloadLists
): { ok: boolean; failures: string[] } {
  const failures: string[] = []
  for (const key of Object.keys(LIST_LABELS) as (keyof PreloadLists)[]) {
    const { added, removed } = diffChunkLists(baseline[key], actual[key])
    if (added.length + removed.length <= baseline.tolerance) continue
    failures.push(
      [
        `${LIST_LABELS[key]}: ${baseline[key].length} -> ${actual[key].length} ` +
          `(${added.length} added, ${removed.length} removed; tolerance ${baseline.tolerance})`,
        ...added.map(n => `  + ${n}`),
        ...removed.map(n => `  - ${n}`),
        'A change this size usually means the chunk split tipped, not that the ' +
          'page needs more code (#3393). If it is intended, run ' +
          '`npm run check:preloads -- --update` after `npm run build:frontend` ' +
          'and commit frontend/preload-baseline.json.',
      ].join('\n')
    )
  }
  return { ok: failures.length === 0, failures }
}
