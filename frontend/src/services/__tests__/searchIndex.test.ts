import { describe, it, expect, beforeEach } from 'vitest'
import {
  buildSearchIndex,
  clubIdIndexMiss,
  closedClubEntity,
  closedClubNameEntities,
  isClubSearchMiss,
  searchEntities,
  withClosedClub,
  withClosedClubMatches,
  type SearchIndex,
  type SearchResultGroup,
} from '../searchIndex'
import { ClosedClubNameIndexSchema } from '@taverns-red/shared-contracts'
import closedNamesFixture from '../../__tests__/fixtures/closed-club-names.recorded.json'

// --- Fixtures (shapes mirror fetchCdnRankings().rankings + fetchCdnClubIndex().clubs) ---

type RankingRow = Parameters<typeof buildSearchIndex>[0][number]

function ranking(
  districtId: string,
  districtName: string,
  region: string
): RankingRow {
  // Only the three fields the index reads matter; the rest are padding so the
  // fixture matches the real CdnRankingsData['rankings'] row shape loosely.
  return { districtId, districtName, region } as RankingRow
}

const RANKINGS: RankingRow[] = [
  ranking('61', 'District 61', '07'),
  ranking('6', 'District 6', '07'),
  ranking('57', 'District 57 Carolinas', '08'),
  ranking('F', 'District F', '01'),
]

const CLUBS: Record<string, { districtId: string; clubName: string }> = {
  '00001234': { districtId: '61', clubName: 'Toast of the Town' },
  '00005678': { districtId: '57', clubName: 'Club 61 Speakers' },
  '00009999': { districtId: '6', clubName: 'Sunrise Communicators' },
}

// Shape mirrors fetchCdnDivisionsAreasIndex().districts (#1134):
// districtId → divisionId → sorted areaIds. AreaIds are NOT district-unique
// (61/C/23 and 57/C/23 coexist); 04/0D is a live pseudo-division shape.
const DIVISIONS_AREAS: Record<string, Record<string, string[]>> = {
  '61': { A: ['1', '12'], C: ['23'] },
  '57': { C: ['23'] },
  '04': { '0D': ['0A'] },
}

// Flatten grouped results into a single ranked list, preserving group order,
// so "above" assertions read naturally.
function flatten(groups: SearchResultGroup[]) {
  return groups.flatMap(g => g.entities)
}

describe('buildSearchIndex', () => {
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
  })

  it('creates one district entity per ranking row with the canonical route', () => {
    const d61 = index.entities.find(e => e.type === 'district' && e.id === '61')
    expect(d61).toBeDefined()
    expect(d61!.label).toBe('District 61')
    expect(d61!.route).toBe('/district/61')
  })

  it('derives one region entity per distinct numeric region, deduped', () => {
    const regions = index.entities.filter(e => e.type === 'region')
    // 07 and 08 and 01 → three regions (07 appears twice in rankings)
    expect(regions.map(r => r.id).sort()).toEqual(['01', '07', '08'])
    const r07 = regions.find(r => r.id === '07')!
    expect(r07.label).toBe('Region 7')
    expect(r07.route).toBe('/region/07')
  })

  it('creates a club entity resolving to /district/{districtId}/club/{clubId} with district context', () => {
    const club = index.entities.find(
      e => e.type === 'club' && e.id === '00001234'
    )
    expect(club).toBeDefined()
    expect(club!.label).toBe('Toast of the Town')
    expect(club!.context).toBe('District 61')
    expect(club!.route).toBe('/district/61/club/00001234')
  })

  // --- divisions/areas (#1135, epic #1101 Sprint 2) ---

  it('creates one division entity per (district, division) with the scoped route', () => {
    const divisions = index.entities.filter(e => e.type === 'division')
    expect(divisions).toHaveLength(4) // 61/A, 61/C, 57/C, 04/0D
    const d61c = divisions.find(e => e.id === '61/C')
    expect(d61c).toBeDefined()
    expect(d61c!.label).toBe('Division C')
    expect(d61c!.context).toBe('District 61')
    expect(d61c!.route).toBe('/district/61/division/C')
  })

  it('creates one area entity per (district, division, area) with the nested scoped route', () => {
    const areas = index.entities.filter(e => e.type === 'area')
    expect(areas).toHaveLength(5) // 61: 1, 12, 23 · 57: 23 · 04: 0A
    const a = areas.find(e => e.id === '61/C/23')
    expect(a).toBeDefined()
    expect(a!.label).toBe('Area 23')
    expect(a!.context).toBe('District 61 · Division C')
    expect(a!.route).toBe('/district/61/division/C/area/23')
  })

  it('skips malformed division/area values instead of throwing or indexing junk', () => {
    // A string is iterable — a naive for…of over a junk areaIds value would
    // index phantom one-character areas. Both junk shapes must contribute
    // nothing (review finding on #1135).
    const malformed = buildSearchIndex(RANKINGS, CLUBS, {
      '61': { C: 'junk' as unknown as string[] },
      '57': null as unknown as Record<string, string[]>,
    })
    expect(malformed.entities.some(e => e.type === 'area')).toBe(false)
    expect(
      malformed.entities.some(e => e.type === 'division' && e.id === '61/C')
    ).toBe(true)
    expect(malformed.entities.some(e => e.id.startsWith('57/'))).toBe(false)
  })

  it('indexes pseudo-divisions (e.g. 0D) verbatim — same source the division pages read', () => {
    const div = index.entities.find(
      e => e.type === 'division' && e.id === '04/0D'
    )
    expect(div).toBeDefined()
    expect(div!.label).toBe('Division 0D')
    expect(div!.route).toBe('/district/04/division/0D')
    const area = index.entities.find(
      e => e.type === 'area' && e.id === '04/0D/0A'
    )
    expect(area).toBeDefined()
    expect(area!.route).toBe('/district/04/division/0D/area/0A')
  })
})

describe('searchEntities', () => {
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
  })

  it('returns no results for an empty or whitespace query', () => {
    expect(searchEntities('', index)).toEqual([])
    expect(searchEntities('   ', index)).toEqual([])
  })

  it('ranks an exact-id district above a club that merely contains the query', () => {
    const flat = flatten(searchEntities('61', index))
    const ids = flat.map(e => `${e.type}:${e.id}`)
    expect(ids).toContain('district:61')
    expect(ids).toContain('club:00005678') // "Club 61 Speakers"
    expect(ids.indexOf('district:61')).toBeLessThan(
      ids.indexOf('club:00005678')
    )
  })

  it('matches a region by its number (padded or unpadded) and ranks it above clubs', () => {
    const flat = flatten(searchEntities('7', index))
    const ids = flat.map(e => `${e.type}:${e.id}`)
    expect(ids).toContain('region:07')
    // Region must outrank any club that only substring-matches "7".
    const regionIdx = ids.indexOf('region:07')
    const firstClubIdx = ids.findIndex(id => id.startsWith('club:'))
    // clubId "00005678" substring-matches "7", so a club is present — the
    // ordering assertion is not vacuous.
    expect(firstClubIdx).not.toBe(-1)
    expect(regionIdx).toBeLessThan(firstClubIdx)
    // Padded form also matches.
    const paddedIds = flatten(searchEntities('07', index)).map(
      e => `${e.type}:${e.id}`
    )
    expect(paddedIds).toContain('region:07')
  })

  it('is case-insensitive and matches club names by substring', () => {
    const flat = flatten(searchEntities('toast', index))
    expect(flat.some(e => e.id === '00001234')).toBe(true)
    const upper = flatten(searchEntities('TOAST', index))
    expect(upper.some(e => e.id === '00001234')).toBe(true)
  })

  it('ranks exact > prefix > substring at the same type weight', () => {
    // Among clubs: "Club 61 Speakers" prefix-matches "club", exact none.
    const flat = flatten(searchEntities('sun', index))
    // "Sunrise Communicators" prefix-matches "sun".
    expect(flat[0]?.id).toBe('00009999')
  })

  it('groups results by type in district → region → club → division → area order', () => {
    const groups = searchEntities('6', index)
    const types = groups.map(g => g.type)
    // Every present group respects the canonical order.
    const order = ['district', 'region', 'club', 'division', 'area']
    const indices = types.map(t => order.indexOf(t))
    expect(indices).not.toContain(-1)
    expect(indices).toEqual([...indices].sort((a, b) => a - b))
  })

  it('caps the total result count', () => {
    const many: Record<string, { districtId: string; clubName: string }> = {}
    for (let i = 0; i < 50; i++) {
      many[`club${i}`] = { districtId: '61', clubName: `Sixty One Club ${i}` }
    }
    const bigIndex = buildSearchIndex(RANKINGS, many)
    const total = flatten(searchEntities('six', bigIndex, { cap: 8 })).length
    expect(total).toBeLessThanOrEqual(8)
  })

  it('keeps a weighted district above the cap when a club flood would crowd it out', () => {
    // 50 clubs all substring-matching "61" — without the type weighting,
    // a global sort→cap could evict District 61 entirely.
    const flood: Record<string, { districtId: string; clubName: string }> = {}
    for (let i = 0; i < 50; i++) {
      flood[`club${i}`] = { districtId: '61', clubName: `Club 61 #${i}` }
    }
    const bigIndex = buildSearchIndex(RANKINGS, flood)
    const groups = searchEntities('61', bigIndex, { cap: 8 })
    const flat = flatten(groups)
    expect(flat.length).toBeLessThanOrEqual(8)
    // The exact-id district must survive the cap and lead the results.
    expect(flat[0]).toMatchObject({ type: 'district', id: '61' })
  })
})

describe('searchEntities — division/area query shapes (#1135)', () => {
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
  })

  it('resolves "61 c" to District 61 Division C, district-scoped', () => {
    const flat = flatten(searchEntities('61 c', index))
    expect(flat[0]).toMatchObject({ type: 'division', id: '61/C' })
    // The SAME division letter in another district must not match.
    expect(flat.some(e => e.id === '57/C')).toBe(false)
  })

  it('resolves "c 61" (division-first word order) to the same division', () => {
    const flat = flatten(searchEntities('c 61', index))
    expect(flat.some(e => e.type === 'division' && e.id === '61/C')).toBe(true)
  })

  it('resolves "division c 61" and "61 division c" to District 61 Division C', () => {
    for (const q of ['division c 61', '61 division c']) {
      const flat = flatten(searchEntities(q, index))
      expect(flat[0]).toMatchObject({ type: 'division', id: '61/C' })
      expect(flat.some(e => e.id === '57/C')).toBe(false)
    }
  })

  it('is case-insensitive for division queries ("Division C 61")', () => {
    const flat = flatten(searchEntities('Division C 61', index))
    expect(flat[0]).toMatchObject({ type: 'division', id: '61/C' })
  })

  it('matches "division c" (no district) in every district that has one', () => {
    const ids = flatten(searchEntities('division c', index))
      .filter(e => e.type === 'division')
      .map(e => e.id)
    expect(ids).toContain('61/C')
    expect(ids).toContain('57/C')
  })

  it('resolves "area 23 61" to District 61 Area 23, district-scoped', () => {
    const flat = flatten(searchEntities('area 23 61', index))
    expect(flat[0]).toMatchObject({ type: 'area', id: '61/C/23' })
    expect(flat.some(e => e.id === '57/C/23')).toBe(false)
  })

  it('resolves "61 area 23" and the terse "61 23" to the same area', () => {
    for (const q of ['61 area 23', '61 23']) {
      const flat = flatten(searchEntities(q, index))
      expect(flat[0]).toMatchObject({ type: 'area', id: '61/C/23' })
    }
  })

  it('matches "area 23" (no district) in every district that has one', () => {
    const ids = flatten(searchEntities('area 23', index))
      .filter(e => e.type === 'area')
      .map(e => e.id)
    expect(ids).toContain('61/C/23')
    expect(ids).toContain('57/C/23')
  })

  it('keeps bare "61" district-first and clubs above divisions (no flood regression)', () => {
    const flat = flatten(searchEntities('61', index))
    expect(flat[0]).toMatchObject({ type: 'district', id: '61' })
    const firstClub = flat.findIndex(e => e.type === 'club')
    const firstDivision = flat.findIndex(e => e.type === 'division')
    expect(firstClub).not.toBe(-1)
    // Clubs outrank divisions for ambiguous queries (canonical group order).
    if (firstDivision !== -1) {
      expect(firstClub).toBeLessThan(firstDivision)
    }
  })

  it('orders the Clubs group before the Areas group when a query spans both', () => {
    // "23" substring-matches club id 00001234 and the Area 23 entities.
    const types = searchEntities('23', index).map(g => g.type)
    expect(types).toContain('club')
    expect(types).toContain('area')
    expect(types.indexOf('club')).toBeLessThan(types.indexOf('area'))
  })
})

// --- Union of all rosters: past-only districts (#1403) ---
//
// The index used to be built from the CURRENT roster only, so a district that
// has been consolidated away (D27: 151 snapshots, last 2026-06-30, absent from
// today's 94-district rankings) was unfindable at any year. The union comes
// from `config/district-snapshot-index.json` — districtId → chronological
// snapshot dates — which the app already fetches.

// districtId → chronological snapshot dates. '27' is past-only (its last
// snapshot predates the current program year); the rest are live.
const SNAPSHOT_INDEX: Record<string, string[]> = {
  '61': ['2025-06-30', '2026-06-30', '2026-07-31'],
  '6': ['2026-07-31'],
  '57': ['2026-07-31'],
  F: ['2026-07-31'],
  '27': ['2024-07-15', '2025-06-30', '2026-06-30'],
  '113': ['2019-05-31', '2020-06-30'],
  // Alphabetically ahead of live D57 on a '5' query — the tiebreak trap.
  '50': ['2018-06-30'],
}

describe('buildSearchIndex — union of all rosters (#1403)', () => {
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS, SNAPSHOT_INDEX)
  })

  it('indexes a district that exists only in the snapshot index', () => {
    const d27 = index.entities.find(e => e.type === 'district' && e.id === '27')
    expect(d27).toBeDefined()
    expect(d27!.terms).toContain('27')
  })

  it('lands a past-only district on its MOST RECENT snapshot date and that date’s program year', () => {
    const d27 = index.entities.find(
      e => e.type === 'district' && e.id === '27'
    )!
    // 2026-06-30 is the last element of D27's chronological array, and June
    // 2026 belongs to the 2025-26 program year.
    expect(d27.route).toBe('/district/27?py=2025&date=2026-06-30')
    expect(d27.inactive).toBe(true)
    expect(d27.lastSnapshotDate).toBe('2026-06-30')
  })

  it('marks past-only districts inactive with a last-active context', () => {
    const d113 = index.entities.find(
      e => e.type === 'district' && e.id === '113'
    )!
    expect(d113.inactive).toBe(true)
    expect(d113.route).toBe('/district/113?py=2019&date=2020-06-30')
    expect(d113.context).toBe('Last active 2020-06-30')
  })

  it('leaves live districts byte-identical — plain route, not inactive, no context', () => {
    const d61 = index.entities.find(
      e => e.type === 'district' && e.id === '61'
    )!
    expect(d61.route).toBe('/district/61')
    expect(d61.inactive).toBeFalsy()
    expect(d61.context).toBeUndefined()
    // ...and the district entities from the current roster are still emitted
    // in rankings order, ahead of any past-only ones.
    const districtIds = index.entities
      .filter(e => e.type === 'district')
      .map(e => e.id)
    expect(districtIds.slice(0, RANKINGS.length)).toEqual(
      RANKINGS.map(r => r.districtId)
    )
  })

  it('omitting the snapshot index reproduces the pre-#1403 index exactly', () => {
    const legacy = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
    expect(
      legacy.entities.filter(e => e.type === 'district').map(e => e.id)
    ).toEqual(RANKINGS.map(r => r.districtId))
  })

  it('contributes nothing for malformed or empty snapshot-index values', () => {
    const malformed = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS, {
      '27': [],
      '113': 'junk' as unknown as string[],
      '999': null as unknown as string[],
    })
    const ids = malformed.entities
      .filter(e => e.type === 'district')
      .map(e => e.id)
    expect(ids).toEqual(RANKINGS.map(r => r.districtId))
  })
})

describe('searchEntities — past-only districts (#1403)', () => {
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS, SNAPSHOT_INDEX)
  })

  it('finds District 27 — the load-bearing case: it returns nothing today', () => {
    const flat = flatten(searchEntities('27', index))
    expect(flat.some(e => e.type === 'district' && e.id === '27')).toBe(true)
  })

  it('still yields a clean empty state for a district that never existed', () => {
    // '999' is in neither roster, so no DISTRICT entity is produced for it
    // (the fixture club id 00009999 still substring-matches — that is the
    // pre-existing behaviour, unrelated to the union), and a query matching
    // nothing at all still returns no groups at all.
    const nineNineNine = flatten(searchEntities('999', index))
    expect(nineNineNine.some(e => e.type === 'district')).toBe(false)
    expect(searchEntities('8842', index)).toEqual([])
    // ...which is what makes "exists but not this year" distinguishable from
    // "never existed": D27 answers, D999 does not.
    expect(searchEntities('27', index)).not.toEqual([])
  })

  it('ranks live districts above past-only ones at the same match level', () => {
    // '5' prefix-matches live D57 and past-only D50, both at level 2. The
    // shorter-label / alphabetical tiebreaks would put '50' FIRST, so this
    // fails without the inactive demotion — the current-year common case
    // must not be pushed down by history.
    const flat = flatten(searchEntities('5', index))
    const live = flat.findIndex(e => e.type === 'district' && e.id === '57')
    const past = flat.findIndex(e => e.type === 'district' && e.id === '50')
    expect(live).not.toBe(-1)
    expect(past).not.toBe(-1)
    expect(live).toBeLessThan(past)
  })

  it('does not let a past-only district evict a club from the result cap', () => {
    // Both prefix-match '12': the club by name, the district by id — same
    // match level, so the type weight decides who survives the cap (the cap
    // is applied to the SCORED list, before grouping). Without the inactive
    // demotion TYPE_RANK puts every district above every club, and 68
    // historical districts would start pushing clubs out of the results.
    const mini = buildSearchIndex(
      [ranking('61', 'District 61', '07')],
      { '00001111': { districtId: '61', clubName: '12 Angry Speakers' } },
      {},
      { '120': ['2019-06-30'] }
    )
    const capped = flatten(searchEntities('12', mini, { cap: 1 }))
    expect(capped).toHaveLength(1)
    expect(capped[0]!.type).toBe('club')
    // Uncapped, both are returned — the district in its own (leading) group,
    // which is display order, not rank.
    const all = flatten(searchEntities('12', mini))
    expect(all.map(e => `${e.type}:${e.id}`)).toEqual([
      'district:120',
      'club:00001111',
    ])
  })

  it('keeps an exact id match on top regardless of the demotion', () => {
    const flat = flatten(searchEntities('27', index))
    expect(flat[0]).toMatchObject({ type: 'district', id: '27' })
  })
})

describe('closed clubs from the club-district history (#1806)', () => {
  const index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
  // Club 377 as the live prod shard 77 records it (asOf 2026-10-13).
  const closed = closedClubEntity('377', {
    name: 'Traveling Toastmasters Club',
    lastDistrictId: '39',
    lastSeen: '2024-03-31',
    closedYear: 2024,
  })

  it('builds a club entity with "closed YYYY · last in District N" context', () => {
    expect(closed).toEqual({
      type: 'club',
      id: '377',
      label: 'Traveling Toastmasters Club',
      context: 'closed 2024 · last in District 39',
      // Lands on the club's last program year in its last district.
      route: '/district/39/club/377?py=2023',
      terms: ['377', 'traveling toastmasters club'],
    })
  })

  it('says "last undistricted" for a club that closed in U (#3335)', () => {
    const inU = closedClubEntity('377', {
      name: 'Traveling Toastmasters Club',
      lastDistrictId: 'U',
      lastSeen: '2024-03-31',
      closedYear: 2024,
    })
    expect(inU.context).toBe('closed 2024 · last undistricted')
  })

  it('a numeric query that no indexed club carries is a club-index miss', () => {
    expect(clubIdIndexMiss('377', index)).toBe('377')
    expect(clubIdIndexMiss(' 000377 ', index)).toBe('377')
  })

  it('an indexed club id, or a non-numeric query, is not a miss', () => {
    // CLUBS holds 00001234 — padding must not turn a hit into a miss.
    expect(clubIdIndexMiss('1234', index)).toBeNull()
    expect(clubIdIndexMiss('toast', index)).toBeNull()
    expect(clubIdIndexMiss('', index)).toBeNull()
  })

  it('adds the closed club to the Clubs group, keeping group order', () => {
    const before = searchEntities('61', index)
    expect(before.map(g => g.type)).toContain('club')
    const groups = withClosedClub(before, closed)
    expect(groups.map(g => g.type)).toEqual(before.map(g => g.type))
    const clubs = groups.find(g => g.type === 'club')!.entities
    expect(clubs[0]).toBe(closed)
    // The current club that matched stays, after the exact closed match.
    expect(clubs.slice(1)).toEqual(
      before.find(g => g.type === 'club')!.entities
    )
  })

  it('creates the Clubs group when the query matched no current club', () => {
    const groups = withClosedClub([], closed)
    expect(groups).toEqual([{ type: 'club', entities: [closed] }])
  })
})

describe('closed clubs by name (#2062)', () => {
  const index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
  // The pipeline-built index over the recorded prod history (2026-10-15).
  const closedNames = ClosedClubNameIndexSchema.parse(closedNamesFixture)
  const closedIndex = {
    entities: closedClubNameEntities(closedNames),
  }

  it('builds one entity per row, labelled and routed like the number fallback (#1806)', () => {
    expect(closedIndex.entities).toHaveLength(closedNames.totalClubs)
    expect(closedIndex.entities).toContainEqual(
      closedClubEntity('377', {
        name: 'Traveling Toastmasters Club',
        lastDistrictId: '39',
        lastSeen: '2024-03-31',
        closedYear: 2024,
      })
    )
  })

  it('a query with no current club match is a miss; a club hit or a short query is not', () => {
    expect(
      isClubSearchMiss('eloquentia', searchEntities('eloquentia', index))
    ).toBe(true)
    expect(isClubSearchMiss('toast', searchEntities('toast', index))).toBe(
      false
    )
    expect(isClubSearchMiss('zz', [])).toBe(false)
    expect(isClubSearchMiss('   ', [])).toBe(false)
  })

  it('a partial name finds the closed club: "closed YYYY · last in District N"', () => {
    const groups = withClosedClubMatches([], 'eloquent', closedIndex)
    expect(groups).toEqual([
      {
        type: 'club',
        entities: [
          expect.objectContaining({
            id: '3679',
            label: 'Club Toastmasters Eloquentia',
            context: 'closed 2024 · last in District 61',
            route: '/district/61/club/3679?py=2023',
          }),
        ],
      },
    ])
  })

  it('appends closed clubs after current clubs, within the cap, keeping group order', () => {
    const before = searchEntities('toast', index)
    const current = before.flatMap(g => g.entities).length
    const groups = withClosedClubMatches(before, 'toast', closedIndex)
    expect(groups.map(g => g.type)).toEqual(before.map(g => g.type))
    const clubs = groups.find(g => g.type === 'club')!.entities
    const beforeClubs = before.find(g => g.type === 'club')!.entities
    expect(clubs.slice(0, beforeClubs.length)).toEqual(beforeClubs)
    expect(clubs.length).toBeGreaterThan(beforeClubs.length)
    expect(groups.flatMap(g => g.entities)).toHaveLength(8)
    expect(current).toBeLessThan(8)
  })

  it('never duplicates a club already in the results (the number fallback)', () => {
    const closed = closedClubEntity('377', {
      name: 'Traveling Toastmasters Club',
      lastDistrictId: '39',
      lastSeen: '2024-03-31',
      closedYear: 2024,
    })
    const groups = withClosedClubMatches(
      withClosedClub([], closed),
      '377',
      closedIndex
    )
    const ids = groups.flatMap(g => g.entities).map(e => e.id)
    expect(ids.filter(id => id === '377')).toHaveLength(1)
    expect(ids[0]).toBe('377')
  })

  it('adds nothing when the results are already at the cap', () => {
    const full = [
      {
        type: 'club' as const,
        entities: Array.from({ length: 8 }, (_, i) => ({
          ...closedIndex.entities[0]!,
          id: `x${i}`,
        })),
      },
    ]
    expect(withClosedClubMatches(full, 'toast', closedIndex)).toBe(full)
  })
})

describe('site pages (#2249)', () => {
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(RANKINGS, CLUBS, DIVISIONS_AREAS)
  })

  it('indexes the worldwide pages so "find anything" includes where things live', () => {
    const pages = index.entities.filter(e => e.type === 'page')
    expect(pages.map(p => [p.label, p.route])).toEqual([
      ['Regions', '/regions'],
      ['Clubs worldwide', '/clubs'],
      ['Awards', '/awards'],
      ['History', '/history'],
      ['How it works', '/methodology'],
    ])
  })

  it('finds How it works by its name and by its old name, Methodology', () => {
    for (const q of ['how it works', 'works', 'methodology']) {
      const flat = flatten(searchEntities(q, index))
      expect(
        flat.map(e => e.route),
        q
      ).toContain('/methodology')
    }
  })

  it('gives a page no exact term for a short word of its name, such as "it"', () => {
    // An exact word match outranks a club's prefix match, so a page would
    // take one of the capped result slots on common short queries. A
    // substring match on the full label still ranks last, which is fine.
    const page = index.entities.find(e => e.route === '/methodology')!
    expect(page.terms).not.toContain('it')
    expect(page.terms).not.toContain('how')
  })

  it('finds a page by a word of its name, in a trailing Pages group', () => {
    const groups = searchEntities('method', index)
    expect(groups.map(g => g.type)).toEqual(['page'])
    expect(groups[0].entities[0].route).toBe('/methodology')
  })

  it('never lets a page outrank a district or club on a shared term', () => {
    // "clubs" is in the "Clubs worldwide" page label and in a club name.
    const flat = flatten(searchEntities('club', index))
    const firstPage = flat.findIndex(e => e.type === 'page')
    const lastNonPage = flat.map(e => e.type).lastIndexOf('club')
    expect(firstPage).toBeGreaterThan(lastNonPage)
  })
})

describe('zero-padded district ids match their unpadded number (#2481)', () => {
  // Production rankings carry `districtName === districtId`, so D03's only
  // terms were "03" — "3" was a mere substring, outranked by Region 3 (exact)
  // and D30/D31/D34 plus clubs numbered 3… (prefix), then cut by the cap.
  const rankings = [
    ranking('03', '03', '03'),
    ranking('30', '30', '03'),
    ranking('31', '31', '03'),
    ranking('34', '34', '03'),
    ranking('61', '61', '07'),
    ranking('U', 'U', '07'),
  ]
  const clubs: Record<string, { districtId: string; clubName: string }> = {
    '3001': { districtId: '30', clubName: '3 Rivers Toastmasters' },
    '3002': { districtId: '31', clubName: '3rd Street Speakers' },
    '3003': { districtId: '34', clubName: '30 Minute Speakers' },
    '3004': { districtId: '34', clubName: '360 Communicators' },
  }
  let index: SearchIndex
  beforeEach(() => {
    index = buildSearchIndex(rankings, clubs)
  })

  function districts(query: string) {
    return flatten(searchEntities(query, index)).filter(
      e => e.type === 'district'
    )
  }

  it('"3" returns D03 as the first district', () => {
    expect(districts('3')[0]?.id).toBe('03')
  })

  it('"3" ranks D03 above Region 3 and every prefix match', () => {
    const results = flatten(searchEntities('3', index))
    expect(results[0]).toMatchObject({ type: 'district', id: '03' })
  })

  it.each(['d3', 'd03', 'district 3', 'D3', 'District 3'])(
    '"%s" finds D03',
    query => {
      expect(districts(query)[0]?.id).toBe('03')
    }
  )

  it('"30" still ranks D30 first — the unpadded number is exact-only', () => {
    expect(districts('30')[0]?.id).toBe('30')
  })

  it('applies to past-only zero-padded districts too', () => {
    const withHistory = buildSearchIndex(
      rankings,
      {},
      {},
      {
        '09': ['2019-06-30'],
      }
    )
    const found = flatten(searchEntities('9', withHistory)).filter(
      e => e.type === 'district'
    )
    expect(found[0]?.id).toBe('09')
  })

  it('leaves two-digit and non-numeric ids untouched', () => {
    const d61 = index.entities.find(e => e.type === 'district' && e.id === '61')
    const dU = index.entities.find(e => e.type === 'district' && e.id === 'U')
    expect(d61?.terms).toEqual(['61'])
    expect(d61?.exactTerms).toBeUndefined()
    // "undistricted" is the name U is shown under (#3335).
    expect(dU?.terms).toEqual(['u', 'undistricted'])
    expect(dU?.exactTerms).toBeUndefined()
  })

  it('"undistricted" finds the U entry (#3335)', () => {
    expect(districts('undistricted')[0]?.id).toBe('U')
    expect(districts('Undistricted')[0]?.id).toBe('U')
  })
})
