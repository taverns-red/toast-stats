import { describe, expect, it } from 'vitest'

import {
  CLUB_RACE_STORE_FORMAT,
  ClubRaceStoreSchema,
  GLOBAL_CLUB_RACE_FILE_NAME,
  GLOBAL_CLUB_RACE_FORMAT,
  GlobalClubRaceReaderSchema,
  GlobalClubRaceSchema,
  type ClubRaceStoreData,
  type GlobalClubRace,
} from '../index.js'
import { GLOBAL_CLUB_RACE } from './__fixtures__/reader-payloads.js'

/**
 * #1556 (phase 2 of 4) — the worldwide "race to Distinguished" contracts:
 * the internal crossing store `club-race/{PY}/first-reached.json` and the
 * published projection `snapshots/{date}/global-club-race.json`.
 *
 * Both shapes exist so a frontend never re-derives a rule from club rows:
 * the ruleset, the observation resolution and every crossing window come
 * pre-stated by the collector.
 */

const STORE: ClubRaceStoreData = {
  _format: { version: '1.0.0', type: 'club-race-store' },
  programYear: '2026-2027',
  updatedAt: '2026-09-11T10:00:00.000Z',
  observedDates: ['2026-07-26', '2026-08-12', '2026-09-11'],
  clubs: {
    '3045': {
      clubId: '3045',
      clubName: 'Limestone City Club',
      districtId: '61',
      lastSeen: '2026-09-11',
      reached: {
        Distinguished: { on: '2026-07-26', after: null },
        Select: { on: '2026-08-12', after: '2026-07-26' },
      },
    },
    '9': {
      clubId: '9',
      clubName: 'Official Only',
      districtId: '61',
      lastSeen: '2026-09-11',
      reached: {},
      official: { code: 'D', on: '2026-09-11', after: '2026-08-12' },
    },
  },
}

const ARTIFACT: GlobalClubRace = GLOBAL_CLUB_RACE

describe('ClubRaceStoreSchema (#1556)', () => {
  it('round-trips the store fixture', () => {
    const parsed = ClubRaceStoreSchema.parse(STORE)
    expect(parsed).toEqual(STORE)
    expect(parsed._format).toEqual(CLUB_RACE_STORE_FORMAT)
  })

  it('rejects an unknown tier key — the store never invents a rung', () => {
    const bad = structuredClone(STORE) as unknown as {
      clubs: Record<string, { reached: Record<string, unknown> }>
    }
    bad.clubs['3045']!.reached['Presidents'] = { on: '2026-08-12', after: null }
    expect(ClubRaceStoreSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects a crossing whose date is not YYYY-MM-DD', () => {
    const bad = structuredClone(STORE)
    bad.clubs['3045']!.reached.Distinguished = {
      on: '26 Jul 2026',
      after: null,
    }
    expect(ClubRaceStoreSchema.safeParse(bad).success).toBe(false)
  })
})

describe('GlobalClubRaceSchema (#1556)', () => {
  it('round-trips the artifact fixture', () => {
    expect(GlobalClubRaceSchema.parse(ARTIFACT)).toEqual(ARTIFACT)
    expect(GLOBAL_CLUB_RACE_FORMAT).toEqual({
      version: '1.0.0',
      type: 'global-club-race',
    })
    expect(GLOBAL_CLUB_RACE_FILE_NAME).toBe('global-club-race.json')
  })

  it('rejects the wrong format literal', () => {
    const bad = structuredClone(ARTIFACT) as unknown as {
      _format: { type: string }
    }
    bad._format.type = 'global-totals'
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects a negative count', () => {
    const bad = structuredClone(ARTIFACT)
    bad.timeline[0]!.Distinguished = -1
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects a goals histogram that is not exactly 11 buckets', () => {
    const bad = structuredClone(ARTIFACT)
    bad.distribution.goalsMet = [1, 2, 3]
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects percentOfBase above 100', () => {
    const bad = structuredClone(ARTIFACT)
    bad.byDistrict[0]!.percentOfBase = 101
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects a rank below 1 — a club that reached is never unranked', () => {
    const bad = structuredClone(ARTIFACT)
    bad.reached[0]!.tiers.Distinguished!.rank = 0
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects an unknown tier key in a reached row', () => {
    const bad = structuredClone(ARTIFACT) as unknown as {
      reached: Array<{ tiers: Record<string, unknown> }>
    }
    bad.reached[0]!.tiers['Gold'] = {
      reachedOn: '2026-08-12',
      observedAfter: null,
      rank: 1,
    }
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })
})

/**
 * #3448: worldwide spreads for membership kept, net growth and Level awards.
 * Additive only (ADR 0019 in taverns-red/ops): a file the current release
 * wrote has none of the three and must still parse, in the writer and in
 * every reader.
 */
describe('GlobalClubRaceSchema — worldwide value spreads (#3448)', () => {
  const SPREADS = {
    membershipKeptPercent: {
      values: [50, 100, 125],
      counts: [1, 2, 1],
      withoutValue: 1,
    },
    netGrowth: { values: [-10, 0, 5], counts: [1, 3, 1], withoutValue: 0 },
    levelAwards: { values: [0, 7], counts: [2, 1], withoutValue: 2 },
  }
  const withSpreads = (): GlobalClubRace => {
    const artifact = structuredClone(ARTIFACT)
    Object.assign(artifact.distribution, structuredClone(SPREADS))
    return artifact
  }

  it('the shared reader fixture carries the new shape, so the CDN gate parses it', () => {
    for (const key of Object.keys(SPREADS)) {
      expect(ARTIFACT.distribution).toHaveProperty(key)
    }
    expect(GlobalClubRaceReaderSchema.safeParse(ARTIFACT).success).toBe(true)
  })

  it('an artifact without the spreads (the current release) still parses', () => {
    const old = structuredClone(ARTIFACT) as unknown as {
      distribution: Record<string, unknown>
    }
    for (const key of Object.keys(SPREADS)) delete old.distribution[key]
    expect(GlobalClubRaceSchema.safeParse(old).success).toBe(true)
    expect(GlobalClubRaceReaderSchema.safeParse(old).success).toBe(true)
  })

  it('rejects a spread whose counts and values differ in length', () => {
    const bad = withSpreads() as unknown as {
      distribution: { netGrowth: { counts: number[] } }
    }
    bad.distribution.netGrowth.counts.push(1)
    expect(GlobalClubRaceSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects values out of order or repeated', () => {
    const unordered = withSpreads() as unknown as {
      distribution: { levelAwards: { values: number[] } }
    }
    unordered.distribution.levelAwards.values = [7, 0]
    expect(GlobalClubRaceSchema.safeParse(unordered).success).toBe(false)

    const repeated = withSpreads() as unknown as {
      distribution: { levelAwards: { values: number[] } }
    }
    repeated.distribution.levelAwards.values = [7, 7]
    expect(GlobalClubRaceSchema.safeParse(repeated).success).toBe(false)
  })

  it('keeps all three spreads through the writer and the reader', () => {
    const writer = GlobalClubRaceSchema.parse(withSpreads())
    const reader = GlobalClubRaceReaderSchema.parse(withSpreads())
    for (const parsed of [writer, reader]) {
      expect(parsed.distribution).toMatchObject(SPREADS)
    }
  })

  it('rejects a negative count or a fractional value', () => {
    const negative = withSpreads() as unknown as {
      distribution: { netGrowth: { counts: number[] } }
    }
    negative.distribution.netGrowth.counts[0] = -1
    expect(GlobalClubRaceSchema.safeParse(negative).success).toBe(false)

    const fractional = withSpreads() as unknown as {
      distribution: { membershipKeptPercent: { values: number[] } }
    }
    fractional.distribution.membershipKeptPercent.values[0] = 50.5
    expect(GlobalClubRaceSchema.safeParse(fractional).success).toBe(false)
  })
})

/**
 * #3587: worldwide member-count spread. Additive only (ADR 0019 in
 * taverns-red/ops): a file without `members` must still parse.
 */
describe('GlobalClubRaceSchema — members spread (#3587)', () => {
  const MEMBERS = { values: [8, 12, 20], counts: [1, 2, 3], withoutValue: 0 }

  it('keeps a members spread through the writer and the reader', () => {
    const artifact = structuredClone(ARTIFACT)
    artifact.distribution.members = structuredClone(MEMBERS)
    for (const parse of [
      GlobalClubRaceSchema.parse,
      GlobalClubRaceReaderSchema.parse,
    ]) {
      expect(parse(artifact).distribution.members).toEqual(MEMBERS)
    }
  })

  it('an artifact without members (the current release) still parses', () => {
    const old = structuredClone(ARTIFACT) as unknown as {
      distribution: Record<string, unknown>
    }
    delete old.distribution['members']
    expect(GlobalClubRaceSchema.safeParse(old).success).toBe(true)
    expect(GlobalClubRaceReaderSchema.safeParse(old).success).toBe(true)
  })
})
