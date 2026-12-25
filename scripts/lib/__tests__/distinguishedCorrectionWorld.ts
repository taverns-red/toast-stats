/**
 * Made-up districts and clubs for the Distinguished correction tests. The real
 * pipeline runs on them twice: once with no April renewals (the state the old pipeline
 * published) and once with the true renewals (what a correct run produces).
 * The fake bucket holds the first, plus the true raw CSVs.
 */

import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { AnalyticsComputeService } from '../../../packages/collector-cli/src/services/AnalyticsComputeService.js'
import { TransformService } from '../../../packages/collector-cli/src/services/TransformService.js'
import { buildRankHistory } from '../../manifests/rankHistory.js'
import type { StoredObjectMeta, WriteMetadata } from '../stripClubContact.js'

export const STAGING = 'toast-stats-data-staging'

export interface ClubSpec {
  id: string
  goals: number
  base: number
  april: number
  csp?: 'Y' | 'N'
}

export interface DistrictSpec {
  id: string
  paidClubBase: number
  paidClubs: number
  paymentBase: number
  payments: number
  clubs: ClubSpec[]
}

export interface WorldSpec {
  /** Snapshot date. */
  date: string
  /** Raw CSV (collection) date. */
  collected: string
  /** False drops the CSP column, as before 2025-26. */
  cspColumn: boolean
  districts: DistrictSpec[]
}

const club = (
  id: string,
  goals: number,
  base: number,
  april: number,
  csp: 'Y' | 'N' = 'Y'
): ClubSpec => ({ id, goals, base, april, csp })

/** 91 can reach a district tier; 92 and 93 tie; U is the undistricted row. */
export function districts(): DistrictSpec[] {
  return [
    {
      id: '92',
      paidClubBase: 20,
      paidClubs: 20,
      paymentBase: 400,
      payments: 390,
      clubs: [club('00009201', 3, 20, 25), club('00009202', 2, 20, 30)],
    },
    {
      id: '91',
      paidClubBase: 6,
      paidClubs: 7,
      paymentBase: 100,
      payments: 110,
      clubs: [
        club('00009101', 7, 15, 26),
        club('00009102', 8, 30, 38),
        club('00009103', 9, 18, 21),
        club('00009104', 3, 10, 30),
        club('00009105', 10, 24, 27),
      ],
    },
    {
      id: '93',
      paidClubBase: 20,
      paidClubs: 20,
      paymentBase: 400,
      payments: 390,
      clubs: [club('00009301', 5, 20, 8), club('00009302', 1, 20, 22)],
    },
    {
      id: '94',
      paidClubBase: 30,
      paidClubs: 28,
      paymentBase: 600,
      payments: 500,
      clubs: [club('00009401', 6, 20, 22), club('00009402', 6, 20, 23, 'N')],
    },
    {
      id: 'U',
      paidClubBase: 5,
      paidClubs: 4,
      paymentBase: 90,
      payments: 60,
      clubs: [club('00009901', 2, 20, 21)],
    },
  ]
}

export const OLD_WORLD: WorldSpec = {
  date: '2025-03-31',
  collected: '2025-04-11',
  cspColumn: false,
  districts: districts(),
}

export const CSP_WORLD: WorldSpec = {
  date: '2026-09-04',
  collected: '2026-09-04',
  cspColumn: true,
  districts: districts(),
}

const csvLine = (cells: (string | number)[]): string =>
  cells.map(c => `"${c}"`).join(',')

const pct = (now: number, base: number): string =>
  `${(((now - base) / base) * 100).toFixed(2)}%`

function allDistrictsCsv(spec: WorldSpec): string {
  const header = [
    'REGION',
    'DISTRICT',
    'DSP',
    'Training',
    'Market Analysis',
    'Communication Plan',
    'Region Advisor Visit',
    'New Payments',
    'April Payments',
    'October Payments',
    'Late Payments',
    'Charter Payments',
    'Total YTD Payments',
    'Payment Base',
    '% Payment Growth',
    'Paid Club Base',
    'Paid Clubs',
    '% Club Growth',
    'Active Clubs',
    'Distinguished Clubs',
    'Select Distinguished Clubs',
    'Presidents Distinguished Clubs',
    'Smedley Distinguished Clubs',
    'Total Distinguished Clubs',
    '% Distinguished Clubs',
  ]
  const rows = spec.districts.map(d =>
    csvLine([
      '01',
      d.id,
      'Y',
      'Y',
      'Y',
      'Y',
      'Y',
      10,
      20,
      30,
      0,
      0,
      d.payments,
      d.paymentBase,
      pct(d.payments, d.paymentBase),
      d.paidClubBase,
      d.paidClubs,
      pct(d.paidClubs, d.paidClubBase),
      d.paidClubs,
      0,
      0,
      0,
      0,
      0,
      '0%',
    ])
  )
  return [csvLine(header), ...rows].join('\n')
}

function clubCsv(spec: WorldSpec, d: DistrictSpec): string {
  const header = [
    'District',
    'Division',
    'Area',
    'Club Number',
    'Club Name',
    'Club Status',
    ...(spec.cspColumn ? ['CSP'] : []),
    'Mem. Base',
    'Active Members',
    'Net Growth',
    'Goals Met',
    'Level 1s',
    'Level 2s',
    'Add. Level 2s',
    'Level 3s',
    'Level 4s, Path Completions, or DTM Awards',
    'Add. Level 4s, Path Completions, or DTM award',
    'New Members',
    'Add. New Members',
    'Off. Trained Round 1',
    'Off. Trained Round 2',
    'Mem. dues on time Oct',
    'Mem. dues on time Apr',
    'Off. List On Time',
    'Club Distinguished Status',
  ]
  const rows = d.clubs.map(c =>
    csvLine([
      d.id,
      'A',
      '01',
      c.id,
      `Example Club ${c.id}`,
      'Active',
      ...(spec.cspColumn ? [c.csp ?? 'Y'] : []),
      c.base,
      c.april,
      c.april - c.base,
      c.goals,
      1,
      1,
      1,
      1,
      1,
      1,
      4,
      5,
      4,
      4,
      1,
      1,
      1,
      '',
    ])
  )
  return [csvLine(header), ...rows].join('\n')
}

function districtCsv(d: DistrictSpec, renewals: boolean): string {
  const header = [
    'District',
    'Division',
    'Area',
    'Club',
    'Club Name',
    'New',
    'Late Ren.',
    'Oct. Ren.',
    'Apr. Ren.',
    'Total Ren.',
    'Total Chart',
    'Total to Date',
    'Distinguished Status',
    'Charter Date/Suspend Date',
  ]
  const rows = d.clubs.map(c => {
    const april = renewals ? c.april : 0
    return csvLine([
      d.id,
      'A',
      '01',
      c.id,
      `Example Club ${c.id}`,
      0,
      0,
      c.base,
      april,
      c.base + c.april,
      0,
      c.base + c.april,
      '',
      '',
    ])
  })
  return [csvLine(header), ...rows].join('\n')
}

export function rawFiles(
  spec: WorldSpec,
  renewals = true
): Record<string, string> {
  const root = `raw-csv/${spec.collected}`
  const files: Record<string, string> = {
    [`${root}/all-districts.csv`]: allDistrictsCsv(spec),
  }
  if (spec.collected !== spec.date) {
    files[`${root}/metadata.json`] = JSON.stringify({
      date: spec.collected,
      isClosingPeriod: true,
      dataMonth: spec.date.slice(0, 7),
    })
  }
  for (const d of spec.districts) {
    files[`${root}/district-${d.id}/club-performance.csv`] = clubCsv(spec, d)
    files[`${root}/district-${d.id}/district-performance.csv`] = districtCsv(
      d,
      renewals
    )
  }
  return files
}

async function walk(dir: string, prefix: string): Promise<[string, Buffer][]> {
  const out: [string, Buffer][] = []
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    const name = `${prefix}${e.name}`
    if (e.isDirectory()) out.push(...(await walk(full, `${name}/`)))
    else out.push([name, await fs.readFile(full)])
  }
  return out
}

const plain = (b: Buffer): Buffer =>
  b[0] === 0x1f && b[1] === 0x8b ? gunzipSync(b) : b

/** Every published file the real pipeline writes for this world. */
export async function runPipeline(
  spec: WorldSpec,
  renewals: boolean
): Promise<Record<string, string>> {
  const cache = await fs.mkdtemp(path.join(os.tmpdir(), 'world-3650-'))
  try {
    for (const [name, text] of Object.entries(rawFiles(spec, renewals))) {
      await fs.mkdir(path.dirname(path.join(cache, name)), { recursive: true })
      await fs.writeFile(path.join(cache, name), text)
    }
    const transformed = await new TransformService({
      cacheDir: cache,
    }).transform({ date: spec.collected, force: true })
    if (!transformed.success) throw new Error('fixture transform failed')
    const computed = await new AnalyticsComputeService({
      cacheDir: cache,
    }).compute({ date: spec.collected, force: true })
    if (!computed.success) throw new Error('fixture compute failed')

    const files: Record<string, string> = {}
    const snapshots = path.join(cache, 'snapshots', spec.date)
    for (const [name, bytes] of await walk(
      snapshots,
      `snapshots/${spec.date}/`
    )) {
      files[name] = plain(bytes).toString('utf-8')
    }
    const history = buildRankHistory(
      [
        {
          name: `${spec.date}.json`,
          read: () =>
            files[`snapshots/${spec.date}/all-districts-rankings.json`]!,
        },
      ],
      () => {}
    )
    for (const e of history.entries) {
      files[`v1/rank-history/${e.districtId}.json`] = e.json
    }
    return files
  } finally {
    await fs.rm(cache, { recursive: true, force: true })
  }
}

/** A history point on a date the tool must never touch. */
export const OTHER_POINT = {
  date: '2025-12-31',
  aggregateScore: 7,
  clubsRank: 2,
  paymentsRank: 3,
  distinguishedRank: 1,
  totalDistricts: 5,
  overallRank: 2,
  distinguishedTied: true,
}

export interface FakeObject {
  bytes: Buffer
  generation: number
  /** Headers and custom metadata, as the last write set them. */
  meta: WriteMetadata
}

/** How the pipeline uploads; `put` uses it for a new object. */
const UPLOADED: WriteMetadata = {
  contentType: 'application/json',
  contentEncoding: 'gzip',
}

export class FakeBucket {
  readonly objects = new Map<string, FakeObject>()
  readonly writes: string[] = []
  /** Names whose next write fails, as a lost generation would. */
  readonly failWrites = new Set<string>()

  constructor(readonly bucket: string = STAGING) {}

  put(name: string, text: string): void {
    this.objects.set(name, {
      bytes: gzipSync(Buffer.from(text), { level: 9 }),
      generation: (this.objects.get(name)?.generation ?? 0) + 1,
      meta: this.objects.get(name)?.meta ?? UPLOADED,
    })
  }

  text(name: string): string {
    const o = this.objects.get(name)
    if (!o) throw new Error(`no object ${name}`)
    // The run manifest and backup index are stored uncompressed.
    return plain(o.bytes).toString('utf-8')
  }

  json<T = Record<string, unknown>>(name: string): T {
    return JSON.parse(this.text(name)) as T
  }

  private meta(name: string): StoredObjectMeta {
    const o = this.objects.get(name)!
    return { name, generation: String(o.generation), ...o.meta }
  }

  async list(prefix: string): Promise<StoredObjectMeta[]> {
    return [...this.objects.keys()]
      .filter(n => n.startsWith(prefix))
      .sort()
      .map(n => this.meta(n))
  }

  async read(name: string, generation: string): Promise<Buffer> {
    const o = this.objects.get(name)
    if (!o || String(o.generation) !== generation) throw new Error('404')
    return o.bytes
  }

  async write(
    name: string,
    bytes: Buffer,
    metadata: WriteMetadata,
    ifGenerationMatch: string
  ): Promise<StoredObjectMeta> {
    const o = this.objects.get(name)
    if (this.failWrites.has(name)) throw new Error('412')
    // '0' creates only, as GCS does.
    if (String(o?.generation ?? 0) !== ifGenerationMatch) {
      throw new Error('412')
    }
    this.writes.push(name)
    this.objects.set(name, {
      bytes,
      generation: (o?.generation ?? 0) + 1,
      meta: structuredClone(metadata),
    })
    return this.meta(name)
  }

  /** Name to stored bytes and headers, to compare before and after. */
  dump(): Map<string, string> {
    return new Map(
      [...this.objects].map(([n, o]) => [
        n,
        `${o.bytes.toString('base64')} ${JSON.stringify(o.meta)}`,
      ])
    )
  }
}

/**
 * The bucket as the old pipeline left it: the pipeline's output without renewals, the
 * true raw CSVs, and each rank history holding one other date too.
 */
export function publishedBucket(
  spec: WorldSpec,
  published: Record<string, string>,
  bucket = new FakeBucket()
): FakeBucket {
  for (const [name, text] of Object.entries(published)) {
    if (name.startsWith('v1/rank-history/')) {
      const doc = JSON.parse(text) as { history: unknown[] }
      doc.history.push(OTHER_POINT)
      bucket.put(name, JSON.stringify(doc))
    } else {
      bucket.put(name, text)
    }
  }
  for (const [name, text] of Object.entries(rawFiles(spec))) {
    bucket.put(name, text)
  }
  return bucket
}
