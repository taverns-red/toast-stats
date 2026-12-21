/**
 * `compute-analytics` writes `snapshots/{date}/club-standing.json` (#3595)
 * in the same step as `global-club-race.json`, whose worldwide spreads it
 * reads, so the two files describe the same clubs on the same day.
 *
 * Real on-disk cache directory, never the network.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  CLUB_STANDING_FILE_NAME,
  ClubStandingSchema,
  GlobalClubRaceSchema,
  type AllDistrictsRankingsData,
} from '@taverns-red/shared-contracts'
import type { ClubStatistics } from '@taverns-red/analytics-core'
import { AnalyticsComputeService } from '../services/AnalyticsComputeService.js'
import { determineComputeAnalyticsExitCode } from '../cliHelpers.js'
import { ExitCode } from '../types/index.js'
import type { ComputeAnalyticsResult } from '../types/index.js'

const DATE = '2026-08-12'

function club(overrides: Partial<ClubStatistics> = {}): ClubStatistics {
  return {
    clubId: '00003045',
    clubName: 'Limestone City Club',
    divisionId: 'A',
    areaId: '01',
    membershipCount: 22,
    paymentsCount: 40,
    dcpGoals: 5,
    status: 'Active',
    divisionName: 'Division A',
    areaName: 'Area 01',
    octoberRenewals: 20,
    aprilRenewals: 22,
    newMembers: 2,
    membershipBase: 20,
    cspSubmitted: true,
    address: { street: '1 Secret Street', city: 'Kingston' },
    website: 'https://example.org/secret-club',
    ...overrides,
  }
}

function districtSnapshot(districtId: string, clubs: ClubStatistics[]) {
  return {
    districtId,
    districtName: `District ${districtId}`,
    collectedAt: `${DATE}T10:00:00.000Z`,
    status: 'success',
    data: {
      districtId,
      snapshotDate: DATE,
      clubs,
      divisions: [],
      areas: [],
      totals: {
        totalClubs: clubs.length,
        totalMembership: 0,
        totalPayments: 0,
        distinguishedClubs: 0,
        selectDistinguishedClubs: 0,
        presidentDistinguishedClubs: 0,
      },
      clubPerformance: [],
      districtPerformance: [],
    },
  }
}

function rankingsFile(districtIds: string[]): AllDistrictsRankingsData {
  return {
    metadata: {
      snapshotId: DATE,
      calculatedAt: `${DATE}T10:00:00.000Z`,
      schemaVersion: '1.0.0',
      calculationVersion: '2.0',
      rankingVersion: '2.0',
      sourceCsvDate: DATE,
      csvFetchedAt: `${DATE}T10:00:00.000Z`,
      totalDistricts: districtIds.length,
      fromCache: false,
    },
    rankings: districtIds.map((districtId, index) => ({
      districtId,
      districtName: `District ${districtId}`,
      region: '07',
      paidClubs: 50,
      paidClubBase: 50,
      clubGrowthPercent: 0,
      totalPayments: 0,
      paymentBase: 0,
      paymentGrowthPercent: 0,
      activeClubs: 50,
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

describe('AnalyticsComputeService: club-standing.json (#3595)', () => {
  let cacheDir: string
  let service: AnalyticsComputeService

  const dirOf = () => path.join(cacheDir, 'snapshots', DATE)
  const standingPath = () => path.join(dirOf(), CLUB_STANDING_FILE_NAME)

  const writeDate = async (withRankings = true) => {
    await fs.mkdir(dirOf(), { recursive: true })
    await fs.writeFile(
      path.join(dirOf(), 'district_61.json'),
      JSON.stringify(
        districtSnapshot('61', [
          club(),
          club({ clubId: '9', clubName: 'Nine', membershipCount: 30 }),
        ])
      )
    )
    if (withRankings) {
      await fs.writeFile(
        path.join(dirOf(), 'all-districts-rankings.json'),
        JSON.stringify(rankingsFile(['61']))
      )
    }
  }

  beforeEach(async () => {
    cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'club-standing-'))
    service = new AnalyticsComputeService({ cacheDir })
  })

  afterEach(async () => {
    await fs.rm(cacheDir, { recursive: true, force: true })
  })

  it('writes a file that validates, beside the worldwide race it reads', async () => {
    await writeDate()

    const result = await service.compute({ date: DATE, districts: ['61'] })

    expect(result.clubStandingPath).toBe(standingPath())
    expect(result.clubStandingFailed).toBe(false)
    const text = await fs.readFile(standingPath(), 'utf-8')
    const file = ClubStandingSchema.parse(JSON.parse(text))
    expect(file.date).toBe(DATE)
    expect(Object.keys(file.clubs).sort()).toEqual(['3045', '9'])
    expect(file.clubs['3045']!.standing.members.district).toEqual({
      rank: 2,
      of: 2,
      tied: false,
    })
    // The worldwide wording is placed in the race file's own spreads.
    const race = GlobalClubRaceSchema.parse(
      JSON.parse(
        await fs.readFile(path.join(dirOf(), 'global-club-race.json'), 'utf-8')
      )
    )
    expect(
      file.clubs['3045']!.standing.members.worldwide?.clubsWithFigure
    ).toBe(race.scope.clubsScanned)
    // No contact or place data reaches the published file (#3593).
    expect(text).not.toContain('Secret')
    expect(text).not.toContain('Kingston')
  })

  // #3593: the prior year's district file, and a re-derived date's own, can
  // predate the collector dropping the street.
  it('writes no output holding a club street, from older district files', async () => {
    await writeDate()
    const priorYear = path.join(cacheDir, 'snapshots', '2025-08-12')
    await fs.mkdir(priorYear, { recursive: true })
    await fs.copyFile(
      path.join(dirOf(), 'district_61.json'),
      path.join(priorYear, 'district_61.json')
    )

    await service.compute({ date: DATE, districts: ['61'] })

    const written = (
      await fs.readdir(cacheDir, { recursive: true, withFileTypes: true })
    )
      .filter(e => e.isFile() && !/^district_[A-Z0-9]+\.json$/.test(e.name))
      .map(e => path.join(e.parentPath, e.name))
    expect(written.some(f => f.includes('analytics'))).toBe(true)
    for (const file of written) {
      expect(await fs.readFile(file, 'utf-8'), file).not.toContain('Secret')
    }
  })

  it('writes no file, without failing, when the date has no rankings file', async () => {
    await writeDate(false)

    const result = await service.compute({ date: DATE, districts: ['61'] })

    expect(result.clubStandingPath).toBeUndefined()
    expect(result.clubStandingFailed).toBe(false)
    await expect(fs.access(standingPath())).rejects.toThrow()
  })

  it('writes no file when the race it reads failed, and says so without blocking the publish', async () => {
    await writeDate()
    // Breaks the crossing store, so the worldwide race is not written.
    await fs.writeFile(path.join(cacheDir, 'club-race'), 'not a directory')

    const result = await service.compute({ date: DATE, districts: ['61'] })

    expect(result.globalClubRaceFailed).toBe(true)
    expect(result.clubStandingPath).toBeUndefined()
    expect(result.clubStandingFailed).toBe(true)
    expect(
      result.errors.some(e => e.error.includes(CLUB_STANDING_FILE_NAME))
    ).toBe(true)
    await expect(fs.access(standingPath())).rejects.toThrow()
    const cli: ComputeAnalyticsResult = {
      ...result,
      districtsProcessed: ['61'],
      districtsSucceeded: ['61'],
      districtsFailed: [],
    }
    expect(determineComputeAnalyticsExitCode(cli)).toBe(ExitCode.SUCCESS)
  })

  it('refuses a file that fails its own schema: no file, an error, the race file still written', async () => {
    await writeDate()
    // A club row with no name: the district file reads, the standing file cannot.
    await fs.writeFile(
      path.join(dirOf(), 'district_61.json'),
      JSON.stringify(
        districtSnapshot('61', [
          club(),
          club({ clubId: '9', clubName: undefined as unknown as string }),
        ])
      )
    )

    const result = await service.compute({ date: DATE, districts: ['61'] })

    expect(result.globalClubRaceFailed).toBe(false)
    expect(result.clubStandingPath).toBeUndefined()
    expect(result.clubStandingFailed).toBe(true)
    expect(
      result.errors.some(
        e =>
          e.error.includes(CLUB_STANDING_FILE_NAME) &&
          e.error.includes('refused')
      )
    ).toBe(true)
    await expect(fs.access(standingPath())).rejects.toThrow()
    await expect(
      fs.access(path.join(dirOf(), 'global-club-race.json'))
    ).resolves.toBeUndefined()
  })
})
