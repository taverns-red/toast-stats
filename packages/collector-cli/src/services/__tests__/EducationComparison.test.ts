import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ClubEducationFileSchema } from '@taverns-red/shared-contracts'

import { collectEducationComparison } from '../ClubEducationBuilder'
import { DailyReportFetcher } from '../DailyReportFetcher'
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

const collect = (
  body: (district: string) => string,
  districts: string[] = ['61']
) =>
  collectEducationComparison({
    cacheDir,
    programYear: '2025-2026',
    districts,
    fetcher: fetcherFor(body),
    fetchSummaryCsv: async () => null,
    rateMs: 0,
    sleep: async () => {},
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

  it.each([
    ['an empty body', ''],
    ['a table with no rows', table([])],
  ])('reads %s as no-data, not as zero awards', async (_label, body) => {
    const r = await collect(d => (d === '61' ? FIXTURE : body), ['61', '99'])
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
