import { readFileSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  ClubEducationFileSchema,
  EDUCATION_LEDGER_HISTORY_VERSION,
} from '@taverns-red/shared-contracts'

import { collectEducationComparison } from '../ClubEducationBuilder'
import { DailyReportFetcher } from '../DailyReportFetcher'
import { EDUCATION_ARCHIVE_GUID } from '../EducationArchiveBackfill'
import { runEducationLedgerHistoryBackfill } from '../EducationLedgerHistory'

/**
 * #3619 — last year's awards, collected once into their own raw folder and
 * reduced to counts per club per month. The daily rollup prefers
 * raw-education-ledger/ over the daily reports, so nothing here may write it.
 */

const FIXTURE = readFileSync(
  fileURLToPath(
    new URL(
      '../../__tests__/fixtures/daily-reports/education-ledger-d61-2018-2019.html',
      import.meta.url
    )
  ),
  'utf8'
)

const HEADERS = [
  'Club',
  'Division',
  'Area',
  'Award',
  'Date',
  'Name',
  'Location',
]
const table = (rows: string[][]): string =>
  `<table><tr>${HEADERS.map(h => `<th>${h}</th>`).join('')}</tr>${rows
    .map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`)
    .join('')}</table>`
const row = (club: string, date: string, award = 'PM1Level 1'): string[] => [
  club,
  'A',
  '1',
  award,
  date,
  'Sample Club',
  'Sample Town',
]

const fetcherFor = (body: (district: string) => string) =>
  new DailyReportFetcher({
    fetchImpl: async url => {
      const district = new URL(url).searchParams.get('district') ?? ''
      return { ok: true, status: 200, text: async () => body(district) }
    },
    requestIntervalMs: 0,
    maxRetries: 0,
    sleepImpl: async () => {},
  })

let cacheDir: string
beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'edu-comparison-'))
})
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

type Reply = string | { status: number }
type Source = (district: string) => Reply

/** A fetch with a clock only `sleep` advances, so spacing is exact. */
function network(source: Source) {
  let now = 0
  const starts: number[] = []
  const sleep = async (ms: number): Promise<void> => {
    now += ms
  }
  const fetchImpl = async (url: string) => {
    starts.push(now)
    const district = new URL(url).searchParams.get('district') ?? ''
    const reply = source(district)
    return typeof reply === 'string'
      ? { ok: true, status: 200, text: async () => reply }
      : { ok: false, status: reply.status, text: async () => '' }
  }
  return { fetchImpl, sleep, starts }
}

const collect = (
  source: Source,
  districts: string[] | undefined = ['61'],
  net = network(source)
) =>
  collectEducationComparison({
    cacheDir,
    programYear: '2025-2026',
    districts,
    fetchImpl: net.fetchImpl,
    rateMs: 1100,
    sleep: net.sleep,
    fetchedAt: '2026-12-22T15:00:00.000Z',
  })

const published = async (district: string) =>
  ClubEducationFileSchema.parse(
    JSON.parse(
      await readFile(
        join(
          cacheDir,
          'derived/club-education/2025-2026',
          `district_${district}.json`
        ),
        'utf8'
      )
    )
  )

describe('collectEducationComparison (#3619)', () => {
  it('writes the raw files and the public files, never raw-education-ledger/', async () => {
    const r = await collect(() => FIXTURE, ['61', 'F', 'U'])
    expect(r.built).toBe(3)
    expect((await readdir(cacheDir)).sort()).toEqual([
      'derived',
      'raw-education-comparison',
    ])
    for (const dir of [
      'raw-education-comparison/2025-2026',
      'derived/club-education/2025-2026',
    ]) {
      expect((await readdir(join(cacheDir, dir))).sort()).toEqual([
        'district_61.json',
        'district_F.json',
        'district_U.json',
      ])
    }
  })

  it('counts awards per club and month, keeping months outside July to June', async () => {
    await collect(() =>
      table([
        row('00001234', '07/01/2025'),
        row('1234', '07/28/2025', 'DTMDistinguished Toastmaster'),
        row('1234', '08/02/2026'),
        row('1234', '06/30/2025'),
        row('5678', '01/15/2026'),
        row('5678', '01/15/2026', ''),
      ])
    )
    expect((await published('61')).clubs).toEqual({
      '1234': { '2025-06': 1, '2025-07': 2, '2026-08': 1 },
      '5678': { '2026-01': 1 },
    })
  })

  it('publishes no name, location, member or day-level date', async () => {
    await collect(() => FIXTURE)
    const text = await readFile(
      join(cacheDir, 'derived/club-education/2025-2026/district_61.json'),
      'utf8'
    )
    expect(text).not.toMatch(/name|location|member|award|division|area/i)
    expect(Object.keys(JSON.parse(text)).sort()).toEqual([
      'clubs',
      'districtId',
      'generatedAt',
      'programYear',
      'schemaVersion',
      'status',
    ])
    expect((await published('61')).generatedAt).toBe('2026-12-22T15:00:00.000Z')
  })

  it('reads a district with only blank awards as no-data, not zero', async () => {
    const r = await collect(
      d => (d === '61' ? FIXTURE : table([row('5678', '01/15/2026', '')])),
      ['61', '99']
    )
    expect(r.notAvailable).toBe(1)
    expect(await published('99')).toMatchObject({
      status: 'no-data',
      clubs: {},
    })
    expect(await published('61')).toMatchObject({ status: 'ok' })
  })

  it('rebuilds byte-identical files from the stored raw files', async () => {
    const path = join(
      cacheDir,
      'derived/club-education/2025-2026/district_61.json'
    )
    await collect(() => FIXTURE)
    const first = await readFile(path, 'utf8')
    await rm(join(cacheDir, 'derived'), { recursive: true })
    const again = await collect(() => '')
    expect(again.requests).toBe(0)
    expect(again.built).toBe(1)
    expect(await readFile(path, 'utf8')).toBe(first)
  })

  it('builds nothing when any district failed', async () => {
    const r = await collect(
      d => (d === '61' ? FIXTURE : '<html>error</html>'),
      ['61', '62']
    )
    expect(r.failed).toBe(1)
    expect(r.built).toBe(0)
    expect(await readdir(cacheDir)).toEqual(['raw-education-comparison'])
  })

  it('refuses a district id that is not a district id', async () => {
    const r = await collect(() => FIXTURE, ['../x'])
    expect(r.failed).toBe(1)
    expect(r.requests).toBe(0)
    expect(await readdir(cacheDir)).toEqual([])
  })
})

describe('an empty reply is never a finished file (#3619)', () => {
  const rawDir = () => join(cacheDir, 'raw-education-comparison/2025-2026')

  it.each([
    ['a 0-byte body', ''],
    ['a table with no rows', table([])],
  ])('asks again for %s, then saves nothing', async (_label, body) => {
    const r = await collect(d => (d === '61' ? FIXTURE : body), ['61', '99'])
    expect(r.failedDistricts).toEqual(['99'])
    expect(r.emptyDistricts).toEqual(['99'])
    expect(r.built).toBe(0)
    expect(r.requests).toBe(4)
    expect(await readdir(rawDir())).toEqual(['district_61.json'])
  })

  it('requests it again on a re-run and takes the good reply', async () => {
    await collect(() => '')
    const again = await collect(() => FIXTURE)
    expect(again.requests).toBe(1)
    expect(again.built).toBe(1)
    expect(await published('61')).toMatchObject({ status: 'ok' })
  })

  it('takes a good reply that follows an empty one in the same run', async () => {
    let calls = 0
    const r = await collect(() => (calls++ === 0 ? '' : FIXTURE))
    expect(r).toMatchObject({ failed: 0, built: 1, requests: 2 })
  })

  it('requests a stored no-data raw file again', async () => {
    await mkdir(rawDir(), { recursive: true })
    await writeFile(
      join(rawDir(), 'district_61.json'),
      JSON.stringify({
        schemaVersion: EDUCATION_LEDGER_HISTORY_VERSION,
        districtId: '61',
        programYear: '2025-2026',
        fetchedAt: '2026-12-22T15:00:00.000Z',
        source: {
          reportType: 'education-archive',
          tableId: EDUCATION_ARCHIVE_GUID,
        },
        status: 'no-data',
        records: [],
      })
    )
    const r = await collect(() => FIXTURE)
    expect(r).toMatchObject({ requests: 1, built: 1, notAvailable: 0 })
  })
})

describe('a site outage stops the collection (#3619)', () => {
  const ids = ['01', '02', '03', '04', '05', '06']
  const rawDir = () => join(cacheDir, 'raw-education-comparison/2025-2026')

  it('stops after 3 empty districts in a row, keeping what was saved', async () => {
    const r = await collect(d => (d === '01' ? FIXTURE : ''), ids)
    expect(r.requests).toBe(10)
    expect(r.emptyDistricts).toEqual(['02', '03', '04'])
    expect(r.stopped).toMatch(/3 districts in a row.*2 districts not requested/)
    expect(r.built).toBe(0)
    expect(await readdir(rawDir())).toEqual(['district_01.json'])
  })

  it('carries on when a good reply breaks the run of empty ones', async () => {
    const r = await collect(
      d => (['01', '02', '04', '05'].includes(d) ? '' : FIXTURE),
      ids
    )
    expect(r.emptyDistricts).toEqual(['01', '02', '04', '05'])
    expect(r.totalPairs).toBe(6)
    expect(r.stopped).toBeUndefined()
  })
})

describe('request pacing for the collection (#3619)', () => {
  it('spaces every request, retries included, and counts them all', async () => {
    let calls = 0
    // HTTP error, empty reply, then good: then the second district.
    const net = network(() => {
      calls += 1
      if (calls === 1) return { status: 503 }
      if (calls === 2) return ''
      return FIXTURE
    })
    const r = await collect(() => FIXTURE, ['61', '62'], net)
    expect(r).toMatchObject({ failed: 0, requests: 4 })
    expect(net.starts).toHaveLength(4)
    const gaps = net.starts.slice(1).map((t, i) => t - net.starts[i]!)
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(1100)
  })

  it('counts and spaces the district list request too', async () => {
    const summary = 'DISTRICT,REGION\n61,06\n'
    let now = 0
    const starts: number[] = []
    const r = await collectEducationComparison({
      cacheDir,
      programYear: '2025-2026',
      fetchImpl: async url => {
        starts.push(now)
        const body = url.includes('export.aspx') ? summary : FIXTURE
        return { ok: true, status: 200, text: async () => body }
      },
      rateMs: 1100,
      sleep: async ms => {
        now += ms
      },
    })
    expect(r).toMatchObject({ requests: 2, built: 1 })
    expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1100)
  })
})

describe('the ledger history refuses the comparison years (#3619)', () => {
  it.each(['2025-2026', '2026-2027'])(
    'makes no request and writes nothing for %s',
    async programYear => {
      const r = await runEducationLedgerHistoryBackfill({
        cacheDir,
        programYears: [programYear],
        districts: ['61'],
        fetcher: fetcherFor(() => FIXTURE),
        fetchSummaryCsv: async () => null,
        rateMs: 0,
        sleep: async () => {},
      })
      expect(r.failed).toBeGreaterThan(0)
      expect(r.requests).toBe(0)
      expect(await readdir(cacheDir)).toEqual([])
    }
  )
})

describe('the ledger history keeps its own no-data rule (#3619)', () => {
  it('still saves a 0-byte reply as no-data', async () => {
    const r = await runEducationLedgerHistoryBackfill({
      cacheDir,
      programYears: ['2018-2019'],
      districts: ['99'],
      fetcher: fetcherFor(() => ''),
      fetchSummaryCsv: async () => null,
      rateMs: 0,
      sleep: async () => {},
    })
    expect(r.results[0]).toMatchObject({ ok: true, action: 'no-data' })
    expect(r.requests).toBe(1)
  })

  it('does not stop after several no-data districts', async () => {
    const r = await runEducationLedgerHistoryBackfill({
      cacheDir,
      programYears: ['2018-2019'],
      districts: ['97', '98', '99', '100'],
      fetcher: fetcherFor(() => ''),
      fetchSummaryCsv: async () => null,
      rateMs: 0,
      sleep: async () => {},
    })
    expect(r.totalPairs).toBe(4)
  })
})
