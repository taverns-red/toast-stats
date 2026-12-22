import { describe, it, expect } from 'vitest'
import {
  ClubStatisticsFileSchema,
  ScrapedRecordSchema,
} from '@taverns-red/shared-contracts'
import { mergeFacIntoSnapshot } from '../FindAClubMerger.js'

/* Fixtures based on the real shapes — TI Find-A-Club response and a
   district snapshot's clubPerformance row. Kept minimal — only the
   fields the merger actually reads / writes. */

const ottawaFacClub = {
  Identification: { Id: { Value: '00000180' } },
  Address: {
    Street: '300 Ottawa Ave',
    City: 'Ottawa',
    PrimaryRegion: { Value: 'ON' },
    PostalCode: 'K1A 0A0',
    Coordinates: { Latitude: 45.42, Longitude: -75.69 },
  },
  CountryName: 'Canada',
  CharterDate: '/Date(197190000000)/',
  Email: 'club-180@example.com',
  Website: 'http://180.toastmastersclubs.org/',
  MeetingDay: 'Tuesday',
  MeetingTime: '7:00 pm',
  AllowsVirtualAttendance: false,
  IsProspective: false,
}

const ottawaSnapshotRow = {
  'Club Number': '00000180',
  'Club Name': 'Causeurs Ottawa Speakers Club',
  Division: 'A',
  Area: 'A1',
  'Club Status': 'Active',
  'Mem. Base': '20',
  'Active Members': '23',
  'Goals Met': '5',
}

const suspendedSnapshotOnly = {
  'Club Number': '00099999',
  'Club Name': 'Suspended Toastmasters',
  Division: 'B',
  Area: 'B1',
  'Club Status': 'Suspended',
  'Mem. Base': '15',
  'Active Members': '0',
}

const prospectiveFacOnlyClub = {
  Identification: { Id: { Value: '00088888' }, Name: 'New ATO Toastmasters' },
  Address: {
    Street: '12 New Way',
    City: 'Toronto',
    PrimaryRegion: { Value: 'ON' },
  },
  CharterDate: null,
  CountryName: 'Canada',
  IsProspective: true,
}

/**
 * #1440 — the merger used to own a THIRD club-id convention (8-char
 * zero-padded, `normaliseClubNumber`), applied to the raw clubPerformance
 * rows but NOT to the parsed `.clubs[]` ids, which were used as raw keys.
 * Every mismatch degraded to "snapshot-only" — indistinguishable from the
 * ~410-1000 clubs TI legitimately hides from the public registry. The join
 * now goes through the one shared `normalizeClubId`, on every side.
 */
describe('mergeFacIntoSnapshot — club-id form independence (#1440)', () => {
  function snapshotWith(clubNumber: string, parsedClubId: string) {
    return {
      districtId: '61',
      data: {
        clubPerformance: [{ ...ottawaSnapshotRow, 'Club Number': clubNumber }],
        clubs: [
          {
            clubId: parsedClubId,
            clubName: 'Causeurs Ottawa Speakers Club',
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
            clubStatus: 'Active',
          },
        ],
      },
    }
  }

  const facBare = {
    ...ottawaFacClub,
    Identification: { Id: { Value: '180' } },
  }

  it.each([
    ['snapshot padded, FAC padded', '00000180', '00000180', ottawaFacClub],
    ['snapshot bare, FAC padded', '180', '180', ottawaFacClub],
    ['snapshot padded, FAC bare', '00000180', '00000180', facBare],
    ['snapshot bare, FAC bare', '180', '180', facBare],
    ['mixed within the snapshot itself', '00000180', '180', ottawaFacClub],
    ['CSV import debris on the club number', "'180", '180', ottawaFacClub],
  ])('matches: %s', (_label, clubNumber, parsedClubId, facClub) => {
    const result = mergeFacIntoSnapshot(
      snapshotWith(clubNumber, parsedClubId),
      { Clubs: [facClub] }
    )

    expect(result.matched).toBe(1)
    expect(result.snapshotOnly).toBe(0)
    expect(result.facOnly).toBe(0)

    const rows = (result.snapshot.data?.['clubPerformance'] ?? []) as Array<
      Record<string, unknown>
    >
    expect(rows[0]?.['charterDate']).toBe('1976-04-01')

    const parsedClubs = (result.snapshot.data?.['clubs'] ?? []) as Array<
      Record<string, unknown>
    >
    expect(parsedClubs[0]?.['charterDate']).toBe('1976-04-01')
    expect(parsedClubs[0]?.['meetingDay']).toBe('Tuesday')
  })

  it('treats a row with no usable club number as snapshot-only', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [{ ...ottawaSnapshotRow, 'Club Number': '   ' }],
        },
      },
      { Clubs: [ottawaFacClub] }
    )

    expect(result.matched).toBe(0)
    expect(result.snapshotOnly).toBe(1)
  })

  it('writes the canonical club id onto the prospective (FAC-only) clubs', () => {
    const result = mergeFacIntoSnapshot(
      { districtId: '61', data: { clubPerformance: [] } },
      { Clubs: [prospectiveFacOnlyClub] }
    )

    const prospective = (result.snapshot.data?.['prospectiveClubs'] ??
      []) as Array<Record<string, unknown>>
    expect(prospective[0]?.['clubId']).toBe('88888')
  })
})

describe('mergeFacIntoSnapshot — clubs[] propagation (#503)', () => {
  // Critical regression: the merger originally only wrote onto
  // .data.clubPerformance[] (raw scraped records). But analytics-core
  // builds ClubTrend from .data.clubs[] (parsed ClubStatisticsFile),
  // so FAC enrichment never reached the analytics JSON the frontend
  // reads. The merger must update BOTH arrays.
  it('enriches the .data.clubs[] entry that matches by clubId', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [ottawaSnapshotRow],
          // parsed ClubStatisticsFile shape — what analytics-core reads
          clubs: [
            {
              clubId: '00000180',
              clubName: 'Causeurs Ottawa Speakers Club',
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
              clubStatus: 'Active',
            },
          ],
        },
      },
      { Clubs: [ottawaFacClub] }
    )

    expect(result.matched).toBe(1)
    const parsedClubs = (result.snapshot.data?.['clubs'] ?? []) as Array<
      Record<string, unknown>
    >
    expect(parsedClubs).toHaveLength(1)
    expect(parsedClubs[0]?.['clubId']).toBe('00000180')
    // Parsed snapshot fields preserved
    expect(parsedClubs[0]?.['clubName']).toBe('Causeurs Ottawa Speakers Club')
    expect(parsedClubs[0]?.['membershipCount']).toBe(23)
    // FAC enrichment landed on .clubs[]
    expect(parsedClubs[0]?.['charterDate']).toBe('1976-04-01')
    expect(parsedClubs[0]?.['coordinates']).toEqual({
      lat: 45.42,
      lng: -75.69,
    })
    // #2026: contact fields are never written into the snapshot.
    expect(parsedClubs[0]).not.toHaveProperty('email')
    expect(parsedClubs[0]?.['meetingDay']).toBe('Tuesday')
  })

  // #1789 — meetingSchedule goes onto .clubs[] (the analytics read path)
  // only: clubPerformance rows are ScrapedRecords, whose schema admits no
  // arrays, so a schedule there would fail the publish gate.
  // #3460 — the Location it is parsed from is written nowhere.
  it('writes meetingSchedule onto .clubs[] only, and location nowhere (#1789, #3460)', () => {
    const parsedClub = {
      clubId: '00000180',
      clubName: 'Causeurs Ottawa Speakers Club',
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
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow], clubs: [parsedClub] },
      },
      {
        Clubs: [
          {
            ...ottawaFacClub,
            MeetingDay: '1st & 3rd Tuesday',
            Location: 'Sandy Hill Community Center<br>Online - Hybrid',
          },
        ],
      }
    )

    const club = (result.snapshot.data?.['clubs'] as unknown[])[0]
    const parsed = ClubStatisticsFileSchema.safeParse(club)
    expect(parsed.success).toBe(true)
    const kept = parsed.data as Record<string, unknown>
    expect(kept).not.toHaveProperty('location')
    expect(kept['meetingSchedule']).toEqual([
      {
        day: 'Tuesday',
        cadence: 'monthly',
        weeksOfMonth: [1, 3],
        startTime: '19:00',
        mode: 'hybrid',
      },
    ])

    const row = result.snapshot.data?.clubPerformance?.[0] as Record<
      string,
      unknown
    >
    expect(row).not.toHaveProperty('meetingSchedule')
    expect(row).not.toHaveProperty('location')
    expect(ScrapedRecordSchema.safeParse(row).success).toBe(true)
  })

  // #3458 — a listing with no weekday has no schedule to carry its format.
  it('writes meetingFormat onto .clubs[] only (#3458)', () => {
    const parsedClub = {
      clubId: '99999901',
      clubName: 'Example Speakers Club',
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
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [
            { ...ottawaSnapshotRow, 'Club Number': '99999901' },
          ],
          clubs: [parsedClub],
        },
      },
      {
        Clubs: [
          {
            ...ottawaFacClub,
            Identification: { Id: { Value: '99999901' } },
            MeetingDay: 'Twice a month',
            Location: 'Online',
          },
        ],
      }
    )

    const club = (result.snapshot.data?.['clubs'] as unknown[])[0]
    const parsed = ClubStatisticsFileSchema.safeParse(club)
    expect(parsed.success).toBe(true)
    expect(parsed.data?.meetingFormat).toBe('online')
    expect(result.snapshot.data?.clubPerformance?.[0]).not.toHaveProperty(
      'meetingFormat'
    )
  })

  // #3472 — defence in depth: a stale location already on the target row
  // (an older writer, a hand-edited file) is dropped by the merge.
  it('drops a stale location from a matched row in .clubs[] (#3472)', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [ottawaSnapshotRow],
          clubs: [{ clubId: '00000180', location: 'Stale text' }],
        },
      },
      { Clubs: [ottawaFacClub] }
    )
    const club = (result.snapshot.data?.['clubs'] as unknown[])[0]
    expect(club).not.toHaveProperty('location')
    expect(club).toHaveProperty('charterDate')
  })

  it('drops a stale location from unmatched rows in clubs[] and clubPerformance[] (#3472)', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [
            { ...suspendedSnapshotOnly, location: 'Stale text' },
          ],
          clubs: [{ clubId: '00099999', location: 'Stale text' }],
        },
      },
      { Clubs: [ottawaFacClub] }
    )
    expect(result.snapshot.data?.['clubs']?.[0]).not.toHaveProperty('location')
    expect(result.snapshot.data?.clubPerformance?.[0]).not.toHaveProperty(
      'location'
    )
  })

  it('leaves .data.clubs[] alone for snapshot-only clubs (no FAC match)', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [ottawaSnapshotRow, suspendedSnapshotOnly],
          clubs: [
            {
              clubId: '00000180',
              clubName: 'Causeurs',
              divisionId: 'A',
              divisionName: 'A',
              areaId: 'A1',
              areaName: 'A1',
              membershipCount: 23,
              membershipBase: 20,
              paymentsCount: 5,
              dcpGoals: 5,
              status: 'Distinguished',
              octoberRenewals: 3,
              aprilRenewals: 2,
              newMembers: 1,
            },
            {
              clubId: '00099999',
              clubName: 'Suspended',
              divisionId: 'B',
              divisionName: 'B',
              areaId: 'B1',
              areaName: 'B1',
              membershipCount: 0,
              membershipBase: 15,
              paymentsCount: 0,
              dcpGoals: 0,
              status: 'Suspended',
              octoberRenewals: 0,
              aprilRenewals: 0,
              newMembers: 0,
            },
          ],
        },
      },
      { Clubs: [ottawaFacClub] }
    )
    const parsedClubs = (result.snapshot.data?.['clubs'] ?? []) as Array<
      Record<string, unknown>
    >
    // Suspended club must NOT acquire FAC fields
    expect(parsedClubs[1]?.['clubId']).toBe('00099999')
    expect(parsedClubs[1]?.['charterDate']).toBeUndefined()
  })

  it('handles snapshots without a .clubs[] array (defensive)', () => {
    // Older snapshots may only have .clubPerformance — merger must
    // still work and not throw.
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow] },
      },
      { Clubs: [ottawaFacClub] }
    )
    expect(result.matched).toBe(1)
    // .clubs[] absent → nothing to update → no crash
    expect(result.snapshot.data?.['clubs']).toBeUndefined()
  })
})

/**
 * #3511 — Find-a-Club's `Restriction` flag: `[[]]` for a club with
 * restricted membership, `[]` for one open to all. TI sends no detail with
 * it. Missing or null means we don't know, so the key is left off.
 */
describe('mergeFacIntoSnapshot — restrictedMembership (#3511)', () => {
  const parsedClub = {
    clubId: '00000180',
    clubName: 'Causeurs Ottawa Speakers Club',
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

  function mergeWith(restriction: Record<string, unknown>) {
    const { snapshot } = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow], clubs: [parsedClub] },
      },
      { Clubs: [{ ...ottawaFacClub, ...restriction }] }
    )
    const club = (
      snapshot.data?.['clubs'] as Array<Record<string, unknown>>
    )[0]!
    const row = snapshot.data?.clubPerformance?.[0] as Record<string, unknown>
    return { club, row }
  }

  it.each([
    ['[[]] (restricted)', true, [[]]],
    ['[] (open to all)', false, []],
  ])('Restriction %s gives restrictedMembership %s', (_label, want, value) => {
    const { club, row } = mergeWith({ Restriction: value })
    expect(club['restrictedMembership']).toBe(want)
    expect(row['restrictedMembership']).toBe(want)
    // The writer schemas keep it rather than silently stripping it.
    const parsed = ClubStatisticsFileSchema.safeParse(club)
    expect(parsed.success).toBe(true)
    expect(
      (parsed.data as Record<string, unknown>)['restrictedMembership']
    ).toBe(want)
    expect(ScrapedRecordSchema.safeParse(row).success).toBe(true)
  })

  it.each([
    ['missing', {}],
    ['null', { Restriction: null }],
  ])('a %s Restriction leaves restrictedMembership undefined', (_l, extra) => {
    const { club, row } = mergeWith(extra)
    expect(club).not.toHaveProperty('restrictedMembership')
    expect(row).not.toHaveProperty('restrictedMembership')
  })
})

describe('mergeFacIntoSnapshot', () => {
  it('enriches a matched club with FAC fields without losing snapshot fields', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow] },
      },
      { Clubs: [ottawaFacClub] }
    )

    expect(result.matched).toBe(1)
    expect(result.snapshotOnly).toBe(0)
    expect(result.facOnly).toBe(0)

    const merged = (result.snapshot.data?.clubPerformance ?? [])[0] as Record<
      string,
      unknown
    >
    // Snapshot fields preserved
    expect(merged['Club Number']).toBe('00000180')
    expect(merged['Club Name']).toBe('Causeurs Ottawa Speakers Club')
    expect(merged['Club Status']).toBe('Active')
    expect(merged['Goals Met']).toBe('5')
    // FAC fields layered on
    expect(merged['charterDate']).toBe('1976-04-01')
    expect(merged['coordinates']).toEqual({ lat: 45.42, lng: -75.69 })
    expect(merged['address']).toEqual({
      city: 'Ottawa',
      region: 'ON',
      postalCode: 'K1A 0A0',
      country: 'Canada',
    })
    // #2026: contact fields are never written into the snapshot.
    expect(merged).not.toHaveProperty('email')
    expect(merged['meetingDay']).toBe('Tuesday')
  })

  it('leaves snapshot-only rows untouched and counts them', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [ottawaSnapshotRow, suspendedSnapshotOnly],
        },
      },
      { Clubs: [ottawaFacClub] }
    )

    expect(result.matched).toBe(1)
    expect(result.snapshotOnly).toBe(1)
    expect(result.facOnly).toBe(0)

    const suspended = (result.snapshot.data?.clubPerformance ??
      [])[1] as Record<string, unknown>
    expect(suspended).toEqual(suspendedSnapshotOnly)
    expect(suspended['charterDate']).toBeUndefined()
  })

  it('captures FAC-only clubs (ATOs / prospective) separately, not in clubPerformance', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow] },
      },
      { Clubs: [ottawaFacClub, prospectiveFacOnlyClub] }
    )

    expect(result.matched).toBe(1)
    expect(result.facOnly).toBe(1)
    expect(result.facOnlyClubs).toHaveLength(1)
    expect(result.facOnlyClubs[0]?.clubId).toBe('00088888')
    expect(result.facOnlyClubs[0]?.isProspective).toBe(true)
    // The prospective club must NOT have been merged into clubPerformance
    expect(result.snapshot.data?.clubPerformance).toHaveLength(1)
  })

  // #489 — the merger must now persist FAC-only clubs into the
  // snapshot as a compact prospectiveClubs[] so downstream services
  // (analytics-core, the frontend) can surface them without a second
  // FAC fetch.
  it('writes FAC-only clubs into snapshot.data.prospectiveClubs (#489)', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow] },
        // pretend the previous merge already added something; the new
        // merge replaces it (TI registry is the source of truth).
      },
      { Clubs: [ottawaFacClub, prospectiveFacOnlyClub] }
    )

    const dataRecord = result.snapshot.data as
      Record<string, unknown> | undefined
    const prospectiveClubs = dataRecord?.['prospectiveClubs'] as
      Array<Record<string, unknown>> | undefined
    expect(prospectiveClubs).toHaveLength(1)
    const club = prospectiveClubs?.[0]
    // Canonical (bare) club id — this is a WRITE into the snapshot, so it
    // uses the same form as every other id we write (#1440).
    expect(club?.['clubId']).toBe('88888')
    expect(club?.['clubName']).toBe('New ATO Toastmasters')
    expect(club?.['city']).toBe('Toronto')
    expect(club?.['region']).toBe('ON')
    expect(club?.['country']).toBe('Canada')
    expect(club?.['isProspective']).toBe(true)
    // We deliberately drop coordinates / phone / social — the panel
    // doesn't render them, and keeping the payload small matters when
    // the array ships in the analytics file every district every day.
    expect(club?.['coordinates']).toBeUndefined()
    expect(club?.['phone']).toBeUndefined()
  })

  it('writes an empty prospectiveClubs array when no FAC-only clubs are found (#489)', () => {
    const result = mergeFacIntoSnapshot(
      { districtId: '61', data: { clubPerformance: [ottawaSnapshotRow] } },
      { Clubs: [ottawaFacClub] }
    )
    const dataRecord = result.snapshot.data as Record<string, unknown>
    // Always materialize the field — see "clears stale prospectiveClubs"
    // below for the regression that drove this decision.
    expect(dataRecord['prospectiveClubs']).toEqual([])
  })

  // Regression: if a previous merge left a prospectiveClubs entry in
  // the snapshot and today's FAC has none (the ATO chartered), the
  // merger must NOT carry the stale entry forward via `...snapshot.data`.
  it('clears stale prospectiveClubs when the current FAC produces none (#489)', () => {
    const staleSnapshot = {
      districtId: '61',
      data: {
        clubPerformance: [ottawaSnapshotRow],
        prospectiveClubs: [
          {
            clubId: '00088888',
            clubName: 'Yesterday ATO',
            isProspective: true,
          },
        ],
      },
    }
    const result = mergeFacIntoSnapshot(staleSnapshot, {
      Clubs: [ottawaFacClub],
    })
    const dataRecord = result.snapshot.data as Record<string, unknown>
    expect(dataRecord['prospectiveClubs']).toEqual([])
  })

  // The projection layer must produce a meaningful clubName even when
  // TI's FAC entry omits Identification.Name — schema declares
  // clubName as required, and an empty string would break the
  // 'has a name' invariant the panel relies on.
  it('falls back to "Club <id>" when the FAC entry has no Name (#489)', () => {
    const namelessFacClub = {
      Identification: { Id: { Value: '00077777' } },
      Address: { City: 'Nowhere' },
      IsProspective: true,
    }
    const result = mergeFacIntoSnapshot(
      { districtId: '61', data: { clubPerformance: [ottawaSnapshotRow] } },
      { Clubs: [ottawaFacClub, namelessFacClub] }
    )
    const dataRecord = result.snapshot.data as Record<string, unknown>
    const prospectiveClubs = dataRecord['prospectiveClubs'] as Array<
      Record<string, unknown>
    >
    expect(prospectiveClubs).toHaveLength(1)
    // The synthetic label uses the canonical club id, same as the stored
    // clubId next to it (#1440).
    expect(prospectiveClubs[0]?.['clubName']).toBe('Club 77777')
  })

  it('is idempotent — merging twice produces the same enriched output', () => {
    const input = {
      districtId: '61',
      data: { clubPerformance: [ottawaSnapshotRow] },
    }
    const fac = { Clubs: [ottawaFacClub] }
    const once = mergeFacIntoSnapshot(input, fac)
    const twice = mergeFacIntoSnapshot(once.snapshot, fac)
    expect(twice.snapshot.data?.clubPerformance).toEqual(
      once.snapshot.data?.clubPerformance
    )
    expect(twice.matched).toBe(1)
  })

  it('handles FAC = null (TI returned no clubs) by leaving snapshot untouched', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: { clubPerformance: [ottawaSnapshotRow] },
      },
      { Clubs: null }
    )

    expect(result.matched).toBe(0)
    expect(result.snapshotOnly).toBe(1)
    expect(result.facOnly).toBe(0)
    expect((result.snapshot.data?.clubPerformance ?? [])[0]).toEqual(
      ottawaSnapshotRow
    )
  })

  it('handles snapshot with no clubPerformance array (defensive)', () => {
    const result = mergeFacIntoSnapshot(
      { districtId: '61', data: {} },
      { Clubs: [ottawaFacClub] }
    )
    expect(result.matched).toBe(0)
    expect(result.snapshotOnly).toBe(0)
    // FAC-only counting requires the matched-id set to know what was
    // joined; when there's no snapshot side, EVERY FAC club is
    // technically unmatched. But the contract is 'FAC-only = clubs
    // we DELIBERATELY chose not to merge into clubPerformance', so
    // this case returns 0 (defensive: don't surprise callers by
    // creating a prospective-clubs list for a clubPerformance-less
    // snapshot).
    expect(result.facOnly).toBe(0)
  })

  it('matches across CSV-quoting variants of Club Number (suspended/active rows)', () => {
    const result = mergeFacIntoSnapshot(
      {
        districtId: '61',
        data: {
          clubPerformance: [
            { ...ottawaSnapshotRow, 'Club Number': '180' }, // unpadded
            { ...ottawaSnapshotRow, 'Club Number': "'00000180" }, // leading apostrophe
          ],
        },
      },
      { Clubs: [ottawaFacClub] }
    )
    // Both rows are the same club; both should match.
    expect(result.matched).toBe(2)
  })
})
