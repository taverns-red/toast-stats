/* Unified omni-search data layer (epic #1055 Sprint 1, #1056).

   A pure, React-free module: a typed in-memory index over the three
   globally-indexable entity types (districts, regions, clubs) plus a ranked
   substring/prefix matcher. The UI (header bar, modal palette) is built on top
   of this in later sprints — keep this file presentation-free.

   Laziness: the 1MB club index is only fetched when `loadSearchIndex()` is
   invoked, never at import / app boot. `buildSearchIndex` is pure (data in,
   index out) so it is trivially unit-testable without the network. */

import {
  fetchCdnRankings,
  fetchCdnClubIndex,
  fetchCdnDivisionsAreasIndex,
  fetchCdnSnapshotIndex,
} from './cdn'
import { getProgramYearForDate } from '../utils/programYear'
import { inDistrict } from '../utils/displayFormat'
import {
  normalizeClubId,
  type ClosedClubNameIndex,
  districtDisplayName,
  isUndistrictedId,
} from '@taverns-red/shared-contracts'

export type SearchEntityType =
  'district' | 'region' | 'club' | 'division' | 'area' | 'page'

/* Site pages (#2249) — the worldwide views where districts, regions and
   clubs are found. Static, so they cost no fetch; ranked last (TYPE_RANK)
   so a page never displaces a place on a shared term. */
const SITE_PAGES: ReadonlyArray<{
  label: string
  route: string
  aliases?: string[]
}> = [
  { label: 'Regions', route: '/regions' },
  { label: 'Clubs worldwide', route: '/clubs' },
  { label: 'Awards', route: '/awards' },
  { label: 'History', route: '/history' },
  // The page's old name still finds it (searchIndex.test.ts).
  { label: 'How it works', route: '/methodology', aliases: ['Methodology'] },
]

export interface SearchEntity {
  type: SearchEntityType
  /** Stable id: districtId | region string ("07") | clubId */
  id: string
  /** Primary display label, e.g. "District 61", "Region 7", "Toast of the Town" */
  label: string
  /** Disambiguation context shown beside the label, e.g. a club's "District 61" */
  context?: string
  /** Canonical route to navigate to */
  route: string
  /** Lowercased terms the query is matched against (id, name, aliases) */
  terms: string[]
  /** Lowercased combo terms matched ONLY by full equality (e.g. "61 c") —
      never by prefix/substring, so partial queries like "61" don't flood
      with every division/area of that district (#1135). */
  exactTerms?: string[]
  /** Districts only: the entity exists in the historical union but NOT in the
      current roster — it has been consolidated/realigned away (#1403). Set
      only when true, never to `false` (exactOptionalPropertyTypes). */
  inactive?: true
  /** Districts only: the most recent snapshot date this entity has data for.
      Present iff `inactive` — a live district's data is "now". */
  lastSnapshotDate?: string
}

export interface SearchIndex {
  entities: SearchEntity[]
}

export interface SearchResultGroup {
  type: SearchEntityType
  entities: SearchEntity[]
}

export interface SearchOptions {
  /** Maximum total results across all groups. */
  cap?: number
}

/** The three fields the index reads from a CDN rankings row. */
type RankingRow = {
  districtId: string
  districtName: string
  region: string
}

type ClubIndexEntry = { districtId: string; clubName: string }

const DEFAULT_CAP = 8

// Group display order: navigate-to-a-place entities (districts, regions) lead;
// clubs follow; divisions/areas trail (#1135 — Districts / Clubs / Divisions /
// Areas per epic #1101). The matcher also weights types so this order
// survives the cap.
const GROUP_ORDER: SearchEntityType[] = [
  'district',
  'region',
  'club',
  'division',
  'area',
  'page',
]

// Higher = ranked first among equal-strength matches, and weighted to survive
// the result cap (so a club merely containing "61" can't bury District 61).
const TYPE_RANK: Record<SearchEntityType, number> = {
  district: 4,
  region: 3,
  club: 2,
  division: 1,
  area: 0,
  page: -1,
}

// A district that no longer exists ranks BELOW clubs and above divisions/areas
// (#1403). Match strength is compared first, so an exact/prefix id query
// ("27") still puts it on top — only weak partial queries ("2") demote it.
// This is what keeps current-year search unchanged: adding 68 historical
// districts cannot displace a live district, or evict a club from the cap.
const INACTIVE_DISTRICT_RANK = 1.5

function entityRank(entity: SearchEntity): number {
  if (entity.type === 'district' && entity.inactive) {
    return INACTIVE_DISTRICT_RANK
  }
  return TYPE_RANK[entity.type]
}

/**
 * Build the unified search index from already-loaded data. Pure — no network,
 * no React. Districts come from the UNION of the current roster (rankings) and
 * every district that has ever had a snapshot; regions from the rankings file;
 * clubs from the global club index.
 */
export function buildSearchIndex(
  rankings: ReadonlyArray<RankingRow>,
  clubs: Readonly<Record<string, ClubIndexEntry>>,
  /** districtId → divisionId → areaIds, from config/divisions-areas-index.json (#1134). */
  divisionsAreas: Readonly<Record<string, Record<string, string[]>>> = {},
  /** districtId → chronological snapshot dates, from
      config/district-snapshot-index.json. The historical union: 162 districts
      have ever existed against a current roster of 94, so 42% of everything
      searchable is reachable only through this map (#1403). */
  snapshotIndex: Readonly<Record<string, string[]>> = {}
): SearchIndex {
  const entities: SearchEntity[] = []

  // Districts — one per ranking row. This is the current roster and its output
  // is byte-identical to the pre-#1403 index: plain route, no context, no
  // flag. The common case must not move.
  const liveDistrictIds = new Set<string>()
  for (const r of rankings) {
    liveDistrictIds.add(r.districtId)
    entities.push({
      type: 'district',
      id: r.districtId,
      label: r.districtName,
      route: `/district/${r.districtId}`,
      terms: dedupeTerms([
        r.districtId,
        r.districtName,
        ...undistrictedTerms(r.districtId),
      ]),
      ...paddedDistrictExactTerms(r.districtId),
    })
  }

  // Districts that exist only in history (#1403). "Never existed" and "no
  // longer exists" must not look identical — a district leader searching a
  // consolidated district is usually doing so *because* they remember it.
  //
  // The union carries no names (the rankings file is the only name source, and
  // it is current-roster-only), so the id is the label — which is what the
  // rankings file itself carries in production (`districtName === districtId`)
  // and what `DistrictChipAndName` already renders as the "D27" chip.
  //
  // The route lands on the district's MOST RECENT snapshot — the last element
  // of its chronological array — so the result opens a page with real data
  // instead of an empty current-year view. `?py=` and `?date=` are BOTH set:
  // `useUrlProgramYear` reads them independently, and a `?date=` outside the
  // selected program year would leave the page self-inconsistent.
  //
  // Values are unvalidated CDN JSON: a non-array or empty array contributes
  // nothing rather than producing an entity with no date to land on.
  for (const [districtId, dates] of Object.entries(snapshotIndex)) {
    if (liveDistrictIds.has(districtId)) continue
    if (!Array.isArray(dates) || dates.length === 0) continue
    const lastDate = dates[dates.length - 1]
    if (typeof lastDate !== 'string' || lastDate === '') continue
    const py = getProgramYearForDate(lastDate)
    entities.push({
      type: 'district',
      id: districtId,
      label: districtId,
      context: `Last active ${lastDate}`,
      route: `/district/${districtId}?py=${py.year}&date=${lastDate}`,
      terms: dedupeTerms([districtId, ...undistrictedTerms(districtId)]),
      ...paddedDistrictExactTerms(districtId),
      inactive: true,
      lastSnapshotDate: lastDate,
    })
  }

  // Regions — one per distinct numeric region (rankings repeat it per district).
  const seenRegions = new Set<string>()
  for (const r of rankings) {
    if (!/^\d+$/.test(r.region) || seenRegions.has(r.region)) continue
    seenRegions.add(r.region)
    const n = Number(r.region)
    entities.push({
      type: 'region',
      id: r.region,
      label: `Region ${n}`,
      route: `/region/${r.region}`,
      // Match both padded ("07") and unpadded ("7") forms.
      terms: dedupeTerms([r.region, String(n), `region ${n}`]),
    })
  }

  // Clubs — resolve each to its district's club route.
  for (const [clubId, club] of Object.entries(clubs)) {
    entities.push({
      type: 'club',
      id: clubId,
      label: club.clubName,
      context: districtDisplayName(club.districtId),
      route: `/district/${club.districtId}/club/${clubId}`,
      terms: dedupeTerms([clubId, club.clubName]),
    })
  }

  // Divisions + areas — from the global divisions/areas index (#1134).
  // Labels are derivable (`Division {id}` / `Area {id}`, zero deviations
  // across 128 live districts) and areas nest under divisions because
  // areaIds are not district-unique. District-scoped combo shapes ("61 c")
  // match by full equality only (exactTerms), so a partial query like "61"
  // reaches these entities only at substring level — below clubs, which
  // TYPE_RANK keeps ahead. Values are unvalidated CDN JSON: junk shapes
  // must contribute nothing (a string is iterable — guard, don't iterate).
  for (const [districtId, divisions] of Object.entries(divisionsAreas)) {
    if (typeof divisions !== 'object' || divisions === null) continue
    const dist = districtId.toLowerCase()
    for (const [divisionId, areaIds] of Object.entries(divisions)) {
      const div = divisionId.toLowerCase()
      entities.push({
        type: 'division',
        id: `${districtId}/${divisionId}`,
        label: `Division ${divisionId}`,
        context: districtDisplayName(districtId),
        route: `/district/${districtId}/division/${divisionId}`,
        terms: dedupeTerms([`division ${div}`, `division ${div} ${dist}`]),
        exactTerms: dedupeTerms([
          `${dist} ${div}`,
          `${div} ${dist}`,
          `${dist} division ${div}`,
        ]),
      })
      for (const areaId of Array.isArray(areaIds) ? areaIds : []) {
        const area = areaId.toLowerCase()
        entities.push({
          type: 'area',
          id: `${districtId}/${divisionId}/${areaId}`,
          label: `Area ${areaId}`,
          context: `${districtDisplayName(districtId)} · Division ${divisionId}`,
          route: `/district/${districtId}/division/${divisionId}/area/${areaId}`,
          terms: dedupeTerms([`area ${area}`, `area ${area} ${dist}`]),
          exactTerms: dedupeTerms([
            `${dist} area ${area}`,
            `${area} ${dist}`,
            `${dist} ${area}`,
          ]),
        })
      }
    }
  }

  // A page matches on its label and each word longer than 3 letters. An
  // exact word outranks a club's prefix match, so "it" or "how" would put a
  // page in a capped result slot (searchIndex.test.ts, "no exact term").
  for (const page of SITE_PAGES) {
    entities.push({
      type: 'page',
      id: page.route,
      label: page.label,
      route: page.route,
      terms: dedupeTerms([
        page.label,
        ...page.label.split(' ').filter(word => word.length > 3),
        ...(page.aliases ?? []),
      ]),
    })
  }

  return { entities }
}

/* A zero-padded numeric district id ("03") also matches its unpadded number
   and the "d"/"district" shapes a leader types (#2481): "3", "d3", "d03",
   "district 3". Exact-only, so "3" lifts D03 to the top without "30"
   promoting D03 over D30. Unpadded and non-numeric ids get nothing. */
function paddedDistrictExactTerms(districtId: string): {
  exactTerms?: string[]
} {
  if (!/^0\d+$/.test(districtId)) return {}
  const n = String(Number(districtId))
  return {
    exactTerms: dedupeTerms([
      n,
      `d${n}`,
      `d${districtId}`,
      `district ${n}`,
      `district ${districtId}`,
    ]),
  }
}

/* U is shown as "Undistricted" (#3335), so that word has to find it. */
function undistrictedTerms(districtId: string): string[] {
  return isUndistrictedId(districtId) ? ['undistricted'] : []
}

function dedupeTerms(raw: string[]): string[] {
  return Array.from(new Set(raw.map(t => t.toLowerCase())))
}

// Match strength of a single entity against the query: 3 exact, 2 prefix,
// 1 substring, 0 no match (best over all of the entity's terms).
// `exactTerms` count only at full equality — never prefix/substring.
function matchLevel(entity: SearchEntity, q: string): number {
  if (entity.exactTerms?.includes(q)) return 3
  let best = 0
  for (const term of entity.terms) {
    if (term === q) return 3
    if (term.startsWith(q)) best = Math.max(best, 2)
    else if (term.includes(q)) best = Math.max(best, 1)
  }
  return best
}

/**
 * Rank entities matching `query`, grouped by type. Case-insensitive
 * substring/prefix match; ranked exact > prefix > substring, with
 * districts/regions weighted above clubs and shorter labels preferred. The
 * total result count is capped (default 8) before grouping. An empty or
 * whitespace-only query returns no results.
 */
export function searchEntities(
  query: string,
  index: SearchIndex,
  options: SearchOptions = {}
): SearchResultGroup[] {
  const q = query.trim().toLowerCase()
  if (!q) return []

  const cap = options.cap ?? DEFAULT_CAP

  const scored = index.entities
    .map(entity => ({ entity, level: matchLevel(entity, q) }))
    .filter(s => s.level > 0)
    .sort((a, b) => {
      // 1) stronger match first
      if (a.level !== b.level) return b.level - a.level
      // 2) districts/regions above clubs; districts that no longer exist
      //    below clubs (#1403)
      const at = entityRank(a.entity)
      const bt = entityRank(b.entity)
      if (at !== bt) return bt - at
      // 3) shorter label first
      if (a.entity.label.length !== b.entity.label.length) {
        return a.entity.label.length - b.entity.label.length
      }
      // 4) stable alphabetical
      return a.entity.label.localeCompare(b.entity.label)
    })
    .slice(0, cap)
    .map(s => s.entity)

  // Group the survivors by type in canonical order; drop empty groups.
  return GROUP_ORDER.map(type => ({
    type,
    entities: scored.filter(e => e.type === type),
  })).filter(g => g.entities.length > 0)
}

/* Closed clubs (#1806). `club-index.json` is the current roster only, so a
   closed club is unsearchable through it. The club-district history (#1782)
   keeps closed clubs, but it is sharded by club id — reachable by NUMBER,
   not by name, without loading all 100 shards. So the fallback is a
   club-number query that club-index misses: the caller fetches that one
   shard and, if the club closed, adds it via `withClosedClub`. club-index
   stays the primary source; nothing here touches `buildSearchIndex`. */

/** A search entity for a closed club: "closed 2024 · last in District 39". */
export function closedClubEntity(
  clubId: string,
  club: {
    name: string
    lastDistrictId: string
    lastSeen: string
    closedYear: number
  }
): SearchEntity {
  // Land on the club's last program year in its last district, where its
  // page still has data.
  const py = getProgramYearForDate(club.lastSeen)
  return {
    type: 'club',
    id: clubId,
    label: club.name,
    context: `closed ${club.closedYear} · last ${inDistrict(club.lastDistrictId)}`,
    route: `/district/${club.lastDistrictId}/club/${clubId}?py=${py.year}`,
    terms: dedupeTerms([clubId, club.name]),
  }
}

/**
 * The canonical club id a query names when it is a club number that no
 * indexed club carries; null for a name query, an empty query, or a hit.
 */
export function clubIdIndexMiss(
  query: string,
  index: SearchIndex
): string | null {
  const q = query.trim()
  if (!/^\d+$/.test(q)) return null
  const clubId = normalizeClubId(q)
  if (!clubId) return null
  const hit = index.entities.some(
    e => e.type === 'club' && normalizeClubId(e.id) === clubId
  )
  return hit ? null : clubId
}

/** Put a closed club at the head of the Clubs group (creating it if needed),
    keeping the canonical group order. An exact club-number match outranks
    a club that merely contains the digits. */
export function withClosedClub(
  groups: SearchResultGroup[],
  entity: SearchEntity
): SearchResultGroup[] {
  const others = groups.filter(g => g.type !== 'club')
  const clubs = groups.find(g => g.type === 'club')?.entities ?? []
  const merged = [
    ...others,
    { type: 'club' as const, entities: [entity, ...clubs] },
  ]
  return GROUP_ORDER.flatMap(type => merged.filter(g => g.type === type))
}

/* Closed clubs by name (#2062). The number fallback above reaches one shard;
   a name needs the whole closed set, so the pipeline publishes a compact
   name index (config/closed-club-names.json, ~190 KB gzip). The hook loads
   it only after a search misses, and closed matches only ever fill the
   space the current results leave under the cap — a live club always ranks
   first. */

/** One search entity per closed club, built like the number fallback's. */
export function closedClubNameEntities(
  index: ClosedClubNameIndex
): SearchEntity[] {
  const entities: SearchEntity[] = []
  for (const byDistrict of Object.values(index.programYears)) {
    for (const [lastDistrictId, rows] of Object.entries(byDistrict)) {
      for (const [clubId, name, lastSeen] of rows) {
        entities.push(
          closedClubEntity(clubId, {
            name,
            lastDistrictId,
            lastSeen,
            closedYear: Number(lastSeen.slice(0, 4)),
          })
        )
      }
    }
  }
  return entities
}

/** Shortest query that may trigger the closed-club name load. */
const MIN_MISS_QUERY = 3

/** A query long enough to mean something that matched no current club. */
export function isClubSearchMiss(
  query: string,
  groups: readonly SearchResultGroup[]
): boolean {
  if (query.trim().length < MIN_MISS_QUERY) return false
  return !groups.some(g => g.type === 'club' && g.entities.length > 0)
}

/**
 * Append the closed clubs matching `query` to the Clubs group, after the
 * current clubs, only into the room left under the cap, and never a club
 * already shown (e.g. by the number fallback).
 */
export function withClosedClubMatches(
  groups: SearchResultGroup[],
  query: string,
  closed: SearchIndex,
  options: SearchOptions = {}
): SearchResultGroup[] {
  const cap = options.cap ?? DEFAULT_CAP
  const shown = groups.flatMap(g => g.entities)
  const room = cap - shown.length
  if (room <= 0) return groups
  const ids = new Set(
    shown.filter(e => e.type === 'club').map(e => normalizeClubId(e.id))
  )
  const extra = searchEntities(query, closed, { cap: cap + ids.size })
    .flatMap(g => g.entities)
    .filter(e => !ids.has(normalizeClubId(e.id)))
    .slice(0, room)
  if (extra.length === 0) return groups
  const others = groups.filter(g => g.type !== 'club')
  const clubs = groups.find(g => g.type === 'club')?.entities ?? []
  const merged = [
    ...others,
    { type: 'club' as const, entities: [...clubs, ...extra] },
  ]
  return GROUP_ORDER.flatMap(type => merged.filter(g => g.type === type))
}

/**
 * Load and build the unified index from the CDN. The club index (~1MB) is only
 * fetched here — never at import — so it does not regress cold app-load.
 *
 * ATOMIC ON PURPOSE (#1403, learning from #1398/#1401): every source resolves
 * in one `Promise.all` and the index is published once. There is deliberately
 * NO window in which search answers from the current roster and then silently
 * changes its answer as the historical union lands. Search is a typeahead —
 * results reordering or appearing under a moving cursor is worse than the
 * existing "Searching…" state, and a user who typed `27`, saw nothing, and
 * gave up would never see the late correction. The pre-resolution behaviour is
 * therefore unchanged from before this issue: the palette shows "Searching…"
 * until the whole index is ready.
 */
export async function loadSearchIndex(): Promise<SearchIndex> {
  const [rankings, clubIndex, divisionsAreas, snapshotIndex] =
    await Promise.all([
      fetchCdnRankings(),
      fetchCdnClubIndex(),
      // Fail-soft (#1135): the divisions/areas artifact only lands via the
      // scheduled pipeline (#1134) — a missing, failed, or malformed index
      // must not take district/region/club search down with it.
      fetchCdnDivisionsAreasIndex().then(
        idx => idx.districts ?? {},
        () => ({})
      ),
      // Fail-soft on the same principle: losing the historical union degrades
      // search to the current roster (the pre-#1403 behaviour), it does not
      // break it.
      fetchCdnSnapshotIndex().then(
        idx => (idx && typeof idx === 'object' ? idx : {}),
        () => ({})
      ),
    ])
  return buildSearchIndex(
    rankings.rankings,
    clubIndex.clubs,
    divisionsAreas,
    snapshotIndex
  )
}
