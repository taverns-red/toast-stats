/**
 * Read-only dry run of mergeSnapshotIndexAndRankings (#3322) against the
 * published index and rankings on the public CDN. No credentials, no writes
 * outside a temp dir. Prints counts, district ids and dates only.
 *
 * Usage: tsx scripts/manifests/dry-run-snapshot-index.ts [--base <url>]
 *        [--index-file <path>] [--rankings-dir <dir>]
 * With --index-file and --rankings-dir it reads local files (fixture check).
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeSnapshotIndexAndRankings } from './snapshotIndex.js'

type Districts = Record<string, string[]>

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

async function getText(url: string): Promise<string | undefined> {
  const res = await fetch(url)
  if (res.status === 404) return undefined
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`)
  return res.text()
}

function districtsOf(text: string): Districts {
  const raw = JSON.parse(text)
  return raw.districts && !Array.isArray(raw.districts) ? raw.districts : raw
}

async function main(): Promise<void> {
  const base = arg('--base') ?? 'https://cdn.taverns.red'
  const indexFile = arg('--index-file')
  let rankingsDir = arg('--rankings-dir')

  const indexText = indexFile
    ? readFileSync(indexFile, 'utf-8')
    : await getText(`${base}/config/district-snapshot-index.json`)
  if (!indexText) throw new Error('district-snapshot-index.json not found')
  const before = districtsOf(indexText)
  const dates = [...new Set(Object.values(before).flat())].sort()

  if (!rankingsDir) {
    rankingsDir = mkdtempSync(join(tmpdir(), 'rankings-'))
    const missing: string[] = []
    let next = 0
    const worker = async (): Promise<void> => {
      while (next < dates.length) {
        const date = dates[next++]!
        const text = await getText(
          `${base}/snapshots/${date}/all-districts-rankings.json`
        )
        if (text === undefined) {
          missing.push(date)
          continue
        }
        mkdirSync(join(rankingsDir!, date))
        writeFileSync(
          join(rankingsDir!, date, 'all-districts-rankings.json'),
          text
        )
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    console.log(
      `index dates: ${dates.length}; rankings files fetched: ${
        dates.length - missing.length
      }; dates with no rankings file (kept unscoped): ${missing.length}`
    )
    if (missing.length) console.log(`no rankings: ${missing.sort().join(' ')}`)
  }

  const latest = dates[dates.length - 1]!
  const idsOnLatest = Object.keys(before).filter(id =>
    before[id]!.includes(latest)
  )
  const result = mergeSnapshotIndexAndRankings(
    indexText,
    latest,
    idsOnLatest.join(','),
    new Date().toISOString(),
    rankingsDir
  )
  const after = districtsOf(result.json)

  console.log(`mode: ${result.mode}`)
  console.log(`merge date: ${latest} (no-op add for ${idsOnLatest.length} ids)`)
  console.log(
    `districts before: ${Object.keys(before).length}; after: ${
      Object.keys(after).length
    }`
  )

  const dropped: Record<string, string[]> = {}
  const zero: string[] = []
  for (const [id, ds] of Object.entries(before)) {
    const kept = new Set(after[id] ?? [])
    const gone = ds.filter(d => !kept.has(d))
    if (gone.length) dropped[id] = gone
    if (!after[id]) zero.push(id)
  }
  const num = (id: string): number => Number(id)
  const group = Object.keys(dropped).filter(
    id => num(id) >= 201 && num(id) <= 231
  )
  const others = Object.keys(dropped).filter(id => !group.includes(id))
  const groupDates = new Set(group.flatMap(id => dropped[id]!))
  console.log(
    `districts 201-231 with drops: ${group.length}; distinct dates dropped: ${[
      ...groupDates,
    ]
      .sort()
      .join(' ')}`
  )
  console.log(`districts outside 201-231 with drops: ${others.length}`)
  for (const id of others.sort())
    console.log(`  ${id}: ${dropped[id]!.join(' ')}`)
  console.log('per-district drops, 201-231 group:')
  for (const id of group.sort())
    console.log(`  ${id}: ${dropped[id]!.join(' ')}`)
  console.log(
    `districts left with zero dates: ${zero.length}${
      zero.length ? ' -> ' + zero.sort().join(' ') : ''
    }`
  )
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
