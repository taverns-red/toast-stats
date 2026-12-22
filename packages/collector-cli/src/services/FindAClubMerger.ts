/**
 * FindAClubMerger — joins a district snapshot's \`clubPerformance\`
 * array with the FAC fetch output for that district, copying the
 * optional enrichment fields onto each matched club.
 *
 * Semantics (#429 follow-up):
 *
 *   - Snapshot is the spine. For every club in \`clubPerformance\`,
 *     look up the FAC record by \`Club Number\`, canonicalized through
 *     the shared \`normalizeClubId\` (#1440) on both sides of the join.
 *   - Matched: copy charterDate / coordinates / address / website / etc.
 *     Never the contact email/phone (#2026): the snapshot is promoted and
 *     served publicly, so they are stripped from every row, legacy ones too.
 *   - Snapshot-only: leave as-is. The FAC fields are all optional, so
 *     a missing match is a no-op. The ~410-1000 'missing from FAC'
 *     clubs land here — and leaving them untouched is CORRECT, not a
 *     gap. #490 resolved the pattern: 100% of Suspended clubs (TI hides
 *     suspended clubs from the public registry) plus corporate/private
 *     clubs closed to public members (Apple, Synopsys, TCS, …). Both
 *     are real performance entities that must stay in the analytics
 *     aggregates. See docs/investigations/490-*.md.
 *   - FAC-only (ATOs / prospective): NOT merged into clubPerformance —
 *     they have no membership / DCP / status, would break analytics.
 *     Captured separately in the merge result so callers can decide
 *     whether to surface them. See #489 for the UI-placement design.
 *
 * The merger is pure data: takes parsed objects in, returns a new
 * snapshot. No I/O. The CLI command in cli.ts handles file reads /
 * writes around it.
 */

import type { ProspectiveClub } from '@taverns-red/shared-contracts'
// One definition of "the same club" (#1440). This file used to own a THIRD
// convention — 8-char zero-padded — applied to the raw clubPerformance rows
// but not to the parsed clubs[] ids, so a form mismatch silently demoted a
// matched club to "snapshot-only".
import {
  meetsOnlyOnline,
  normalizeClubId,
  omitClubContactFields,
  parseCoordinates,
  resolveClubLocations,
} from '@taverns-red/shared-contracts'
import {
  TI_CLUB_NUMBER_KEY,
  type FacRawResponse,
  type DistrictSnapshot,
  type EnrichedClub,
  type MergeResult,
} from '../types/findAClub.js'
import { normaliseTiClub, type ClubEnrichment } from './FindAClubService.js'

/**
 * Merge a FAC fetch result into a district snapshot.
 *
 * Idempotent: running twice with the same inputs produces the same
 * output. Re-runs overwrite previously-merged fields with the latest
 * FAC values (which is what we want — TI's registry is the source of
 * truth for the enrichment fields).
 */
export function mergeFacIntoSnapshot(
  snapshot: DistrictSnapshot,
  fac: FacRawResponse
): MergeResult {
  const cp = snapshot.data?.clubPerformance
  if (!Array.isArray(cp)) {
    return {
      snapshot,
      matched: 0,
      snapshotOnly: 0,
      facOnly: 0,
      facOnlyClubs: [],
    }
  }

  // Build the FAC lookup keyed by the canonical club id (#1440).
  const facByClubId = new Map<string, ReturnType<typeof normaliseTiClub>>()
  const facClubs = Array.isArray(fac?.Clubs) ? fac.Clubs : []
  for (const raw of facClubs) {
    if (typeof raw !== 'object' || raw === null) continue
    // normaliseTiClub takes a parsed TiClub (Zod-validated); at runtime
    // it tolerates the unknown shape because every field is optional
    // and it bails on missing Id. The cast keeps TS happy without
    // re-validating shape we already trust from the fetch step.
    const enriched = normaliseTiClub(
      raw as Parameters<typeof normaliseTiClub>[0]
    )
    const facClubId = normalizeClubId(enriched?.clubId)
    if (enriched && facClubId) {
      facByClubId.set(facClubId, enriched)
    }
  }

  // #2160 — the one club-location decision, made over the whole district
  // (the outlier test judges each point against its peers): geocodes far
  // from their district/country peers get no point. Fully online clubs are
  // flagged `meetsOnline` and keep theirs until the frontend hides them.
  const locations = resolveClubLocations(
    [...facByClubId.values()].filter(
      (c): c is ClubEnrichment => c !== null && c !== undefined
    )
  )

  let matched = 0
  let snapshotOnly = 0
  const matchedIds = new Set<string>()

  // Build a flat enrichment-by-clubId map. The same enrichment object is
  // applied to BOTH .data.clubPerformance[] (raw scraped records keyed
  // by 'Club Number') and .data.clubs[] (parsed ClubStatisticsFile
  // keyed by clubId). analytics-core reads from .clubs, so the latter
  // is what reaches the frontend (#503).
  const enrichmentByClubId = new Map<string, Record<string, unknown>>()
  const parsedEnrichmentByClubId = new Map<string, Record<string, unknown>>()
  for (const [clubId, facHit] of facByClubId) {
    if (!facHit) continue
    const enrichment: Record<string, unknown> = {}
    if (facHit.charterDate) enrichment['charterDate'] = facHit.charterDate
    const location = locations.get(facHit.clubId)
    if (location?.mapped) enrichment['coordinates'] = location.coordinates
    if (meetsOnlyOnline(facHit)) enrichment['meetsOnline'] = true
    if (facHit.address) enrichment['address'] = facHit.address
    if (facHit.website) enrichment['website'] = facHit.website
    if (facHit.facebookLink) enrichment['facebookLink'] = facHit.facebookLink
    if (facHit.twitterLink) enrichment['twitterLink'] = facHit.twitterLink
    if (facHit.meetingDay) enrichment['meetingDay'] = facHit.meetingDay
    if (facHit.meetingTime) enrichment['meetingTime'] = facHit.meetingTime
    if (typeof facHit.allowsVirtualAttendance === 'boolean') {
      enrichment['allowsVirtualAttendance'] = facHit.allowsVirtualAttendance
    }
    if (typeof facHit.isProspective === 'boolean') {
      enrichment['isProspective'] = facHit.isProspective
    }
    if (typeof facHit.restrictedMembership === 'boolean') {
      enrichment['restrictedMembership'] = facHit.restrictedMembership
    }
    enrichmentByClubId.set(clubId, enrichment)
    // #1789 — clubs[] only. clubPerformance rows are ScrapedRecords, whose
    // schema admits no arrays; clubs[] is what analytics-core reads.
    const parsedOnly: Record<string, unknown> = { ...enrichment }
    if (facHit.meetingSchedule) {
      parsedOnly['meetingSchedule'] = facHit.meetingSchedule
    }
    if (typeof facHit.namesMeetingPlace === 'boolean') {
      parsedOnly['namesMeetingPlace'] = facHit.namesMeetingPlace
    }
    parsedEnrichmentByClubId.set(clubId, parsedOnly)
  }

  // Mutating the snapshot in-place would couple us to JSON.parse'd
  // shapes; clone the array so callers can hold onto the original
  // for diffing.
  const enrichedClubs: EnrichedClub[] = cp.map(rawRow => {
    if (typeof rawRow !== 'object' || rawRow === null) {
      snapshotOnly += 1
      return rawRow as EnrichedClub
    }
    const row = rawRow as Record<string, unknown>
    const clubId = normalizeClubId(row[TI_CLUB_NUMBER_KEY])
    if (!clubId) {
      snapshotOnly += 1
      return rawRow as EnrichedClub
    }
    const facHit = facByClubId.get(clubId)
    if (!facHit) {
      snapshotOnly += 1
      return rawRow as EnrichedClub
    }
    matched += 1
    matchedIds.add(clubId)
    const enrichment = enrichmentByClubId.get(clubId) ?? {}
    // Spread the FAC enrichment alongside the existing snapshot fields.
    // Snapshot fields win on collision — TI dashboard is canonical for
    // DCP / payments / status; FAC is only authoritative for the
    // optional enrichment fields it adds.
    return withoutStalePoint({ ...row, ...enrichment }, enrichment)
  })

  // Also enrich the parsed .data.clubs[] array if present. This is the
  // array analytics-core reads to build ClubTrend, so it's the path
  // by which charterDate etc. reach the frontend Club hero (#503).
  const parsedClubsRaw = (
    snapshot.data as Record<string, unknown> | undefined
  )?.['clubs']
  let enrichedParsedClubs: unknown[] | undefined
  if (Array.isArray(parsedClubsRaw)) {
    enrichedParsedClubs = parsedClubsRaw.map(raw => {
      if (typeof raw !== 'object' || raw === null) return raw
      const parsed = raw as Record<string, unknown>
      // Canonicalized (#1440): the enrichment map is keyed canonically, and
      // the parsed clubs[] id is not guaranteed to be in the same lexical
      // form as the FAC id. A raw key here missed silently.
      const clubId = normalizeClubId(parsed['clubId'])
      if (!clubId) return raw
      const enrichment = parsedEnrichmentByClubId.get(clubId)
      return enrichment
        ? withoutStalePoint({ ...parsed, ...enrichment }, enrichment)
        : raw
    })
  }

  // FAC-only clubs: in FAC but not in snapshot. These are typically
  // ATOs / prospective (#489). We don't merge them into clubPerformance
  // (would corrupt analytics), but we do return them so callers can
  // surface them separately or log the count.
  const facOnlyClubs: NonNullable<ReturnType<typeof normaliseTiClub>>[] = []
  for (const [clubId, enriched] of facByClubId) {
    if (!matchedIds.has(clubId) && enriched) {
      facOnlyClubs.push(enriched)
    }
  }

  // #489 — persist the FAC-only clubs into the snapshot as a compact
  // ProspectiveClub[] so downstream consumers (analytics-core, the
  // frontend prospective panel) can render them without a second
  // FAC fetch. Always write the field (even when empty) — if we
  // skipped on empty, a prior merge's stale prospectiveClubs would
  // survive the `...snapshot.data` spread and ship to the frontend
  // forever. The field must always reflect the CURRENT FAC delta.
  const prospectiveClubs = facOnlyClubs.map(projectProspectiveClub)

  return {
    snapshot: {
      ...snapshot,
      data: {
        ...snapshot.data,
        // No row keeps a contact email/phone, a free-text location or a
        // street, matched or not, a legacy one included. Enforced by
        // FindAClubMerger.test.ts and streetNotPublished.test.ts.
        clubPerformance: enrichedClubs.map(r =>
          withRoundedPoint(withoutPlaceText(omitClubContactFields(r)))
        ),
        // Only spread .clubs[] back when we actually had one to enrich.
        // Undefined when the snapshot lacked the parsed array (older
        // shape) so we don't fabricate it.
        ...(enrichedParsedClubs !== undefined && {
          clubs: enrichedParsedClubs.map(r =>
            withRoundedPoint(withoutPlaceText(omitClubContactFields(r)))
          ),
        }),
        prospectiveClubs,
      },
    },
    matched,
    snapshotOnly,
    facOnly: facOnlyClubs.length,
    facOnlyClubs,
  }
}

/**
 * FAC is authoritative for a matched club's point (#2160): when the location
 * rule withheld it, a point left on the row by an earlier merge is removed
 * too, so the club is unmapped rather than pinned at a stale place.
 */
function withoutStalePoint<T extends Record<string, unknown>>(
  merged: T,
  enrichment: Record<string, unknown>
): T {
  if ('coordinates' in enrichment || !('coordinates' in merged)) return merged
  const rest: Record<string, unknown> = { ...merged }
  delete rest['coordinates']
  return rest as T
}

/**
 * The row's point at the published precision. A row with no FAC match keeps
 * the point an earlier merge left, which may be finer. Enforced by
 * FindAClubMerger.location.test.ts (#3593).
 */
function withRoundedPoint<T>(row: T): T {
  if (typeof row !== 'object' || row === null || !('coordinates' in row)) {
    return row
  }
  const rest: Record<string, unknown> = { ...row }
  const at = parseCoordinates(rest['coordinates'])
  if (at) rest['coordinates'] = at
  else delete rest['coordinates']
  return rest as T
}

/** `row` without its free-text `location` (#3460) or street (#3593). */
function withoutPlaceText<T>(row: T): T {
  if (typeof row !== 'object' || row === null) return row
  const rest = { ...(row as Record<string, unknown>) }
  delete rest['location']
  const address = rest['address']
  if (typeof address === 'object' && address !== null && 'street' in address) {
    const kept: Record<string, unknown> = { ...address }
    delete kept['street']
    if (Object.keys(kept).length > 0) rest['address'] = kept
    else delete rest['address']
  }
  return rest as T
}

/**
 * Compact projection of a FAC-only club enrichment into the
 * ProspectiveClub shape served to the frontend (#489).
 */
function projectProspectiveClub(enriched: ClubEnrichment): ProspectiveClub {
  // TI's FAC occasionally returns a club with no Identification.Name
  // (rare; mostly fresh ATOs that haven't picked a final name yet).
  // Fall back to a synthetic "Club <id>" label at the projection layer
  // so the schema's clubName invariant stays meaningful and the UI
  // doesn't need a parallel fallback.
  const club: ProspectiveClub = {
    // Canonical form — this id is WRITTEN into the snapshot (#1440).
    clubId: normalizeClubId(enriched.clubId),
    clubName: enriched.clubName ?? `Club ${normalizeClubId(enriched.clubId)}`,
  }
  if (enriched.charterDate) club.charterDate = enriched.charterDate
  if (enriched.address?.city) club.city = enriched.address.city
  if (enriched.address?.region) club.region = enriched.address.region
  if (enriched.address?.country) club.country = enriched.address.country
  if (enriched.meetingDay) club.meetingDay = enriched.meetingDay
  if (enriched.meetingTime) club.meetingTime = enriched.meetingTime
  if (enriched.website) club.website = enriched.website
  if (typeof enriched.isProspective === 'boolean') {
    club.isProspective = enriched.isProspective
  }
  return club
}
