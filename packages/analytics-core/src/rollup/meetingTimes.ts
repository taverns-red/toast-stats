/**
 * `snapshots/{date}/meeting-times.json` — weekday × start-hour counts of the
 * clubs' parsed meeting schedules, per district, for the region and world
 * meeting-time heatmaps (#1814, epic #1781). See the shared-contracts schema
 * for the shape.
 *
 * The rules this module holds:
 *
 * 1. **The same entity set as region-rollups.json and the club shards.**
 *    District files are scoped by the date's own `all-districts-rankings.json`,
 *    read in sorted order, and a club in two files is kept in the first. So a
 *    region's grid (Σ its districts) counts each club once.
 * 2. **Each program year's own regions**, from the snapshot's logical date,
 *    via {@link resolveRegionMembership} (the region-rollups helper).
 * 3. **One counting rule**, {@link countMeetingSlots} from shared-contracts,
 *    which the district page uses too: per district and mode, the grids are
 *    exactly what `/district/:id/meetings` shows.
 * 4. **Seasonal clubs count in the snapshot's month only** (#3389), as on
 *    the district page (#3377). The month is the logical date's, so a June
 *    close collected in July counts June's clubs.
 * 5. **Counts only.** No club id, name, free text, link or place is
 *    written; only `meetingSchedule[]` (#1789) and two
 *    yes-or-no flags (#3458) are read.
 * 6. **Deterministic bytes**: districts are keyed in sorted order.
 *
 * Pure. Its filesystem door, `readMeetingTimesInput`, lives in `snapshotReaders.ts`
 * (node-only `./node` entry, #2447).
 *
 * @module @taverns-red/analytics-core/rollup
 */

import {
  MEETING_TIMES_FORMAT,
  MEETING_TIMES_MODES,
  countMeetingSlots,
  normalizeClubId,
  type DistrictRanking,
  type DistrictRegionHistory,
  type MeetingSlotClub,
  type MeetingTimes,
  type MeetingTimesDistrict,
  type MeetingTimesGrid,
  type MeetingTimesMode,
} from '@taverns-red/shared-contracts'
import { canonicalDistrictId } from './globalRollup.js'
import { programYearForSnapshotDate } from './globalTotals.js'
import { resolveRegionMembership } from './regionRollups.js'

export interface MeetingTimesDistrictInput {
  readonly districtId: string
  readonly clubs: readonly MeetingSlotClub[]
}

export interface MeetingTimesInput {
  /** The snapshot's logical date (YYYY-MM-DD). */
  readonly snapshotDate: string
  /** The date's own rankings rows — the district set. */
  readonly rankings: readonly Pick<DistrictRanking, 'districtId'>[]
  readonly districts: readonly MeetingTimesDistrictInput[]
  /** null when the pipeline had no history to read. */
  readonly regionHistory: DistrictRegionHistory | null
  readonly regionHistoryNote?: string
  readonly generatedAt?: string
}

export interface MeetingTimesResult {
  readonly meetingTimes: MeetingTimes
  /** Rankings districts with no district file: the writer must refuse. */
  readonly missingDistricts: string[]
}

const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export function buildMeetingTimes(
  input: MeetingTimesInput
): MeetingTimesResult {
  const { snapshotDate } = input
  const programYear = programYearForSnapshotDate(snapshotDate)
  const seasonMonth = Number(snapshotDate.slice(5, 7))
  const { regionOf, note, membership } = resolveRegionMembership(
    input.regionHistory,
    programYear,
    input.regionHistoryNote
  )

  const scope = new Set(
    input.rankings.map(r => canonicalDistrictId(r.districtId))
  )
  const sorted = [...input.districts].sort((a, b) =>
    byString(a.districtId, b.districtId)
  )

  const seenDistricts = new Set<string>()
  const seenClubs = new Set<string>()
  const districts: Record<string, MeetingTimesDistrict> = {}
  let clubs = 0
  let scheduled = 0
  for (const district of sorted) {
    const key = canonicalDistrictId(district.districtId)
    if (!scope.has(key) || seenDistricts.has(key)) continue
    seenDistricts.add(key)

    const own: MeetingSlotClub[] = []
    for (const club of district.clubs) {
      const id = normalizeClubId(club.clubId)
      if (seenClubs.has(id)) continue
      seenClubs.add(id)
      own.push({ ...club, clubId: id })
    }

    const modes = {} as Record<MeetingTimesMode, MeetingTimesGrid>
    let row: Omit<MeetingTimesDistrict, 'modes' | 'region'> | null = null
    let place: MeetingTimesDistrict['placeMaybeOnline']
    for (const mode of MEETING_TIMES_MODES) {
      const c = countMeetingSlots(own, mode, seasonMonth)
      place = c.place
      modes[mode] = {
        counts: c.counts,
        noTime: c.noTime,
        modeNotStated: c.modeNotStated,
      }
      row ??= {
        clubs: c.clubs,
        scheduled: c.scheduled,
        inPerson: c.inPerson,
        onlineCapable: c.onlineCapable,
      }
    }
    districts[district.districtId] = {
      region: regionOf ? regionOf(district.districtId) : null,
      ...row!,
      ...(place && { placeMaybeOnline: place }),
      modes,
    }
    clubs += row!.clubs
    scheduled += row!.scheduled
  }

  const missingDistricts = input.rankings
    .map(r => r.districtId)
    .filter(id => !seenDistricts.has(canonicalDistrictId(id)))

  const meetingTimes: MeetingTimes = {
    _format: MEETING_TIMES_FORMAT,
    snapshotDate,
    programYear,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    timeBasis: 'local',
    seasonMonth,
    regionMembership: membership,
    regionMembershipNote: note,
    totals: {
      districts: Object.keys(districts).length,
      clubs,
      scheduled,
    },
    districts,
  }
  return { meetingTimes, missingDistricts }
}
