/**
 * compute-analytics with no district list covers the date's rankings, not
 * whatever district files sit in the folder (#3322).
 *
 * 2026-06-30 held district_201..231.json, PY 2026-27 files those districts
 * only had from 2026-07-26. Folder discovery computed analytics for them on
 * every rebuild of the date, and promotion copied them to prod (#2439).
 *
 * Real on-disk cache directory, never the network.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { AllDistrictsRankingsData } from '@taverns-red/shared-contracts'
import { AnalyticsComputeService } from '../services/AnalyticsComputeService.js'

const DATE = '2026-06-30'
const RANKED = ['2', '20', '21', '22', '23', '24', '25', '26', '27', '28', '29']
const OUT_OF_RANGE = '201'

function districtSnapshot(districtId: string) {
  return {
    districtId,
    districtName: `District ${districtId}`,
    collectedAt: '2026-07-02T00:00:00.000Z',
    status: 'success',
    data: {
      districtId,
      snapshotDate: DATE,
      clubs: [{ clubId: '00000011', address: { country: 'Canada' } }],
      divisions: [],
      areas: [],
      totals: {
        totalClubs: 1,
        totalMembership: 20,
        totalPayments: 30,
        distinguishedClubs: 0,
        selectDistinguishedClubs: 0,
        presidentDistinguishedClubs: 0,
      },
      clubPerformance: [{ 'Club Number': '00000011', 'Active Members': '20' }],
      districtPerformance: [
        {
          Club: '00000011',
          'Total to Date': '30',
          'Charter Date/Suspend Date': '',
        },
      ],
    },
  }
}

function rankingsFile(districtIds: string[]): AllDistrictsRankingsData {
  return {
    metadata: {
      snapshotId: DATE,
      calculatedAt: '2026-07-02T00:00:00.000Z',
      schemaVersion: '1.0.0',
      calculationVersion: '2.0',
      rankingVersion: '2.0',
      sourceCsvDate: DATE,
      csvFetchedAt: '2026-07-02T00:00:00.000Z',
      totalDistricts: districtIds.length,
      fromCache: false,
    },
    rankings: districtIds.map((districtId, index) => ({
      districtId,
      districtName: `District ${districtId}`,
      region: 'I',
      paidClubs: 1,
      paidClubBase: 1,
      clubGrowthPercent: 0,
      totalPayments: 30,
      paymentBase: 30,
      paymentGrowthPercent: 0,
      activeClubs: 1,
      distinguishedClubs: 0,
      selectDistinguished: 0,
      presidentsDistinguished: 0,
      smedleyDistinguished: 0,
      distinguishedPercent: 0,
      clubsRank: index + 1,
      paymentsRank: index + 1,
      distinguishedRank: index + 1,
      aggregateScore: 1,
      overallRank: index + 1,
    })),
  }
}

describe('AnalyticsComputeService — district set comes from the date’s rankings (#3322)', () => {
  let cacheDir: string
  let service: AnalyticsComputeService
  const snapshotDir = () => path.join(cacheDir, 'snapshots', DATE)

  beforeEach(async () => {
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'acs-rankings-scope-'))
    await fs.mkdir(snapshotDir(), { recursive: true })
    for (const id of [...RANKED, OUT_OF_RANGE]) {
      await fs.writeFile(
        path.join(snapshotDir(), `district_${id}.json`),
        JSON.stringify(districtSnapshot(id))
      )
    }
    service = new AnalyticsComputeService({ cacheDir })
  })

  afterEach(async () => {
    await fs.rm(cacheDir, { recursive: true, force: true })
  })

  it('skips a district file the rankings do not name, matched by exact id', async () => {
    await fs.writeFile(
      path.join(snapshotDir(), 'all-districts-rankings.json'),
      JSON.stringify(rankingsFile(RANKED))
    )

    const result = await service.compute({ date: DATE })

    expect(result.districtsProcessed).toEqual(RANKED)
    const analytics = await fs.readdir(path.join(snapshotDir(), 'analytics'))
    expect(analytics.filter(f => f.startsWith('district_201_'))).toEqual([])
    for (const id of RANKED) {
      expect(analytics).toContain(`district_${id}_analytics.json`)
    }
  })

  it('matches zero-padded rankings ids to the file ids', async () => {
    await fs.writeFile(
      path.join(snapshotDir(), 'all-districts-rankings.json'),
      JSON.stringify(rankingsFile(['02', ...RANKED.slice(1)]))
    )

    const result = await service.compute({ date: DATE })

    expect(result.districtsProcessed).toEqual(RANKED)
  })

  it('takes every district file when the rankings name no district (#3331)', async () => {
    await fs.writeFile(
      path.join(snapshotDir(), 'all-districts-rankings.json'),
      JSON.stringify(rankingsFile([]))
    )

    const result = await service.compute({ date: DATE })

    expect(result.districtsProcessed).toEqual([...RANKED, OUT_OF_RANGE])
  })

  it('keeps a ranked letter id and skips an unranked one (#3331)', async () => {
    for (const id of ['F', 'U']) {
      await fs.writeFile(
        path.join(snapshotDir(), `district_${id}.json`),
        JSON.stringify(districtSnapshot(id))
      )
    }
    await fs.writeFile(
      path.join(snapshotDir(), 'all-districts-rankings.json'),
      JSON.stringify(rankingsFile([...RANKED, 'F']))
    )

    const result = await service.compute({ date: DATE })

    expect([...result.districtsProcessed].sort()).toEqual(
      [...RANKED, 'F'].sort()
    )
  })

  it('takes every district file when the date has no rankings file', async () => {
    const result = await service.compute({ date: DATE })

    expect(result.districtsProcessed).toEqual([...RANKED, OUT_OF_RANGE])
  })
})
