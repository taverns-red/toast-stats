/**
 * #3460 — Find a Club's free-text Location is never published.
 *
 * Clubs type a contact person there ("ask <name>"), so no published file
 * carries it: not the district snapshot's clubs[], not a snapshot rebuilt by
 * carry-forward, not the reports sidecar. The collector still reads the raw
 * Location for the meeting schedule, and that output is unchanged.
 *
 * The name below is fictional.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  DistrictReportsDatasetSchema,
  type DistrictReportsDataset,
} from '@taverns-red/shared-contracts'

import { carryForwardFac } from '../FindAClubCarryForward.js'
import { mergeFacIntoSnapshot } from '../FindAClubMerger.js'
import { normaliseTiClub } from '../FindAClubService.js'
import { parseMeetingSchedule } from '../FacMeetingSchedule.js'
import {
  buildDistrictReports,
  REPORT_GUIDS,
} from '../DistrictReportsBuilder.js'
import { writeDistrictReports } from '../DistrictReportsWriter.js'
import type { DistrictSnapshot } from '../../types/findAClub.js'

const NAME = 'Jane Example'
const LOCATION = `Hybrid - Library room 2<br>ask ${NAME}`

const facClub = {
  Identification: { Id: { Value: '00000180' }, Name: 'Example Speakers' },
  Address: {
    Street: '300 Example Ave',
    City: 'Ottawa',
    PrimaryRegion: { Value: 'ON' },
    PostalCode: 'K1A 0A0',
    Coordinates: { Latitude: 45.42, Longitude: -75.69 },
  },
  CountryName: 'Canada',
  MeetingDay: '1st & 3rd Tuesday',
  MeetingTime: '7:00 pm',
  Location: LOCATION,
  AllowsVirtualAttendance: true,
  IsProspective: false,
}

const parsedClub = {
  clubId: '00000180',
  clubName: 'Example Speakers',
  divisionId: 'A',
  divisionName: 'Division A',
  areaId: 'A1',
  areaName: 'Area A1',
  membershipCount: 23,
  membershipBase: 20,
  paymentsCount: 5,
  dcpGoals: 5,
  status: 'Distinguished',
  octoberRenewals: 3,
  aprilRenewals: 2,
  newMembers: 1,
}

const perfRow = {
  'Club Number': '00000180',
  'Club Name': 'Example Speakers',
  Division: 'A',
  Area: 'A1',
  'Club Status': 'Active',
}

const merge = () =>
  mergeFacIntoSnapshot(
    {
      districtId: '61',
      data: { clubPerformance: [perfRow], clubs: [parsedClub] },
    },
    { Clubs: [facClub] }
  )

describe('the district snapshot carries no Location (#3460)', () => {
  it('the merged snapshot has no location key and no name', () => {
    const { snapshot } = merge()
    const clubs = snapshot.data?.['clubs'] as Record<string, unknown>[]
    expect(clubs[0]).not.toHaveProperty('location')
    expect(snapshot.data?.clubPerformance?.[0]).not.toHaveProperty('location')
    expect(JSON.stringify(snapshot)).not.toContain(NAME)
  })

  it('still derives the meeting schedule from the raw Location', () => {
    const expected = parseMeetingSchedule({
      meetingDay: facClub.MeetingDay,
      meetingTime: facClub.MeetingTime,
      location: LOCATION,
      street: facClub.Address.Street,
    })
    expect(expected).toEqual([
      {
        day: 'Tuesday',
        cadence: 'monthly',
        weeksOfMonth: [1, 3],
        startTime: '19:00',
        mode: 'hybrid',
      },
    ])
    const clubs = merge().snapshot.data?.['clubs'] as Record<string, unknown>[]
    expect(clubs[0]?.['meetingSchedule']).toEqual(expected)
  })

  it('the FAC enrichment keeps no Location either', () => {
    const enriched = normaliseTiClub(
      facClub as Parameters<typeof normaliseTiClub>[0]
    )
    expect(enriched).not.toHaveProperty('location')
    expect(JSON.stringify(enriched)).not.toContain(NAME)
  })

  it('a rebuild does not carry a Location forward from an older snapshot', () => {
    const prior = merge().snapshot as DistrictSnapshot
    const priorClubs = (prior.data as Record<string, unknown>)[
      'clubs'
    ] as Record<string, unknown>[]
    priorClubs[0]!['location'] = `Library room 2\nask ${NAME}`
    const rebuilt: DistrictSnapshot = {
      districtId: '61',
      data: {
        clubPerformance: [{ ...perfRow }],
        clubs: [{ ...parsedClub }],
      },
    } as DistrictSnapshot
    const out = carryForwardFac(rebuilt, prior).snapshot
    const clubs = (out.data as Record<string, unknown>)['clubs'] as Record<
      string,
      unknown
    >[]
    expect(clubs[0]).not.toHaveProperty('location')
    expect(clubs[0]?.['meetingSchedule']).toBeDefined()
    expect(JSON.stringify(out)).not.toContain(NAME)
  })
})

const FIXTURE_DIR = fileURLToPath(
  new URL('../../__tests__/fixtures/daily-reports/', import.meta.url)
)
const readFixture = (name: string): string =>
  readFileSync(join(FIXTURE_DIR, name), 'utf-8')

/** Replace the `from` cell with `to` in every row of `club`. */
const placeIn = (html: string, club: string, from: string, to: string) =>
  html.replace(/<tr>([\s\S]*?)<\/tr>/g, (row, cells: string) =>
    cells.includes(`>${club}</td>`)
      ? row.split(`>${from}</td>`).join(`>${to}</td>`)
      : row
  )

/** Every place value in every section of a reports dataset. */
const placeValues = (ds: DistrictReportsDataset): string[] =>
  Object.values(ds.sections).flatMap(body =>
    ((body as { records?: Array<{ location?: string }> }).records ?? [])
      .filter(r => 'location' in r)
      .map(r => r.location ?? '')
  )

describe('the reports sidecar carries no Location (#3460)', () => {
  // `location` is required by the reports contract (ADR 0019: the previous
  // frontend still validates it), so the key stays and the value is ''.
  it('the builder publishes every location as an empty string', () => {
    const ds = buildDistrictReports({
      districtId: '61',
      programYear: '2025-2026',
      generatedAt: '2026-06-01T00:00:00.000Z',
      reports: [
        {
          tableId: REPORT_GUIDS.aprilDues,
          html: placeIn(
            readFixture('april-dues-renewal.html'),
            '1009147',
            'Ottawa',
            `ask ${NAME}`
          ),
        },
        {
          tableId: REPORT_GUIDS.education,
          html: readFixture('education-achievements.html'),
        },
        {
          tableId: REPORT_GUIDS.newClubs,
          html: readFixture('new-clubs.html'),
        },
        {
          tableId: REPORT_GUIDS.prospective,
          html: readFixture('prospective-clubs.html'),
        },
      ],
    })
    const values = placeValues(ds)
    expect(values.length).toBeGreaterThan(0)
    expect(values.filter(v => v !== '')).toEqual([])
    expect(JSON.stringify(ds)).not.toContain(NAME)
    expect(DistrictReportsDatasetSchema.safeParse(ds).success).toBe(true)
  })

  it('the writer writes every location as an empty string', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reports-3460-'))
    try {
      const ds: DistrictReportsDataset = {
        districtId: '61',
        programYear: '2025-2026',
        generatedAt: '2026-06-01T00:00:00.000Z',
        sections: {
          aprilDuesRenewal: {
            sources: [],
            records: [
              {
                club: '9000001',
                division: 'A',
                area: '12',
                renewalStatus: 'Renewed',
                name: 'Club 9000001',
                location: `ask ${NAME}`,
              },
            ],
          },
          educationAchievements: {
            sources: [],
            records: [
              {
                club: '9000002',
                division: 'A',
                area: '12',
                name: 'Club 9000002',
                location: `(${NAME})`,
                award: 'PM1Presentation Mastery Level 1',
                achievementCount: 1,
              },
            ],
          },
          prospectiveClubs: {
            sources: [],
            records: [
              {
                division: 'A',
                area: '12',
                club: '9000003',
                status: 'Prospective',
                name: 'Club 9000003',
                location: `see ${NAME}`,
                prospect: 'Yes',
              },
            ],
          },
        },
      }
      const path = await writeDistrictReports(dir, '2026-06-01', ds)
      const text = await readFile(path, 'utf8')
      expect(text).not.toContain(NAME)
      const written = DistrictReportsDatasetSchema.parse(JSON.parse(text))
      expect(placeValues(written)).toEqual(['', '', ''])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
