/**
 * Zod contract for `snapshots/{date}/club-standing.json` (#3595): the
 * "Where this club stands" figures and ranks of every club worldwide, one
 * file per daily run, for other club tools to pull.
 *
 * This is a published contract for readers we do not control. It only
 * grows: a field is never removed, renamed or retyped, and
 * `CLUB_STANDING_SCHEMA_VERSION` goes up with every addition. The history
 * of shapes is pinned by `__tests__/club-standing.schema.test.ts` against
 * `__tests__/__fixtures__/club-standing-contract.json`.
 *
 * The ranks and wording come from the same analytics-core functions the
 * club page uses, so the card and the file cannot disagree.
 *
 * Allowlist only. A club is a number, a name and where it sits in its
 * district. No street, location, email, phone, website or person name
 * (#3593): the writer schema is strict, so another key fails the publish
 * gate.
 *
 * @module club-standing.schema
 */

import { z } from 'zod'

const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const Count = z.number().int().nonnegative()

export const ClubStandingFormatSchema = z.object({
  version: z.string(),
  type: z.literal('club-standing'),
})

/**
 * A club's place within a group: ties share a place, clubs without a figure
 * are left out of `of`. Null when the club has no figure or no such group.
 */
export const ClubStandingRankSchema = z
  .object({
    /** 1 + the clubs with a higher figure. */
    rank: z.number().int().min(1),
    /** Clubs in the group with a figure, this club included. */
    of: z.number().int().min(1),
    tied: z.boolean(),
  })
  .strict()

/**
 * The worldwide standing: `label` is the wording the club page shows, and
 * the numbers are what it is worked out from.
 */
export const ClubStandingWorldwideSchema = z
  .object({
    /** "Top 20%", "Ahead of 60%" or "Bottom 3%". */
    label: z.string(),
    /** Share of clubs at or above this club, rounded up, itself counted. */
    topPercent: z.number().int().min(1).max(100),
    /** 100 minus topPercent: the share strictly below. */
    aheadPercent: z.number().int().min(0).max(99),
    /** Share of clubs at exactly this club's figure. */
    samePercent: z.number().int().min(1).max(100),
    /** Clubs worldwide with a figure for this measure. */
    clubsWithFigure: Count,
  })
  .strict()

export const ClubStandingMeasureSchema = z
  .object({
    /** The club's figure; null when it has none. */
    value: z.number().nullable(),
    area: ClubStandingRankSchema.nullable(),
    division: ClubStandingRankSchema.nullable(),
    district: ClubStandingRankSchema.nullable(),
    worldwide: ClubStandingWorldwideSchema.nullable(),
  })
  .strict()

export const ClubStandingClubSchema = z
  .object({
    clubNumber: z.string(),
    clubName: z.string(),
    districtId: z.string(),
    divisionId: z.string(),
    /** As the club page labels it: "Division A", or "Division" with no id. */
    divisionLabel: z.string(),
    areaId: z.string(),
    areaLabel: z.string(),
    standing: z
      .object({
        /** Active members ÷ the July 1 base, whole percent. Our measure. */
        membershipKept: ClubStandingMeasureSchema,
        /** Active members minus the July 1 base. */
        netGrowth: ClubStandingMeasureSchema,
        /** Level awards this program year. */
        levelAwards: ClubStandingMeasureSchema,
        /** Active members on the snapshot date. */
        members: ClubStandingMeasureSchema,
      })
      .strict(),
  })
  .strict()

/** The published `snapshots/{date}/club-standing.json` artifact. */
export const ClubStandingSchema = z
  .object({
    _format: ClubStandingFormatSchema.strict(),
    /** Goes up with every addition to this file. */
    schemaVersion: z.number().int().min(1),
    /** The snapshot date the figures are as of. */
    date: IsoDate,
    generatedAt: z.string(),
    /** Keyed by club number. */
    clubs: z.record(z.string(), ClubStandingClubSchema),
  })
  .strict()

export type ClubStandingFormat = z.infer<typeof ClubStandingFormatSchema>
export type ClubStandingRank = z.infer<typeof ClubStandingRankSchema>
export type ClubStandingWorldwide = z.infer<typeof ClubStandingWorldwideSchema>
export type ClubStandingMeasure = z.infer<typeof ClubStandingMeasureSchema>
export type ClubStandingClub = z.infer<typeof ClubStandingClubSchema>
export type ClubStanding = z.infer<typeof ClubStandingSchema>

/** Bump with every addition; see the contract history test. */
export const CLUB_STANDING_SCHEMA_VERSION = 1

/** The `_format` envelope the writer stamps. */
export const CLUB_STANDING_FORMAT: ClubStandingFormat = {
  version: '1.0.0',
  type: 'club-standing',
}

/** The published file name, so writer and readers cannot drift apart. */
export const CLUB_STANDING_FILE_NAME = 'club-standing.json'

/** `snapshots/{date}/club-standing.json`. */
export function clubStandingPath(date: string): string {
  return `snapshots/${date}/${CLUB_STANDING_FILE_NAME}`
}

/**
 * The stable pointer to the newest club-standing.json: `v1/latest.json`
 * names the newest snapshot date, but a date can be published without this
 * file (a failed worldwide race file does not block the publish). The
 * pointer is written only once the file it names exists in the bucket.
 */
export const CLUB_STANDING_LATEST_PATH = 'v1/club-standing-latest.json'

export const ClubStandingLatestSchema = z
  .object({
    _format: z
      .object({
        version: z.string(),
        type: z.literal('club-standing-latest'),
      })
      .strict(),
    /** The snapshot date of the file `path` names. */
    date: IsoDate,
    /** Object path under the CDN root: `snapshots/{date}/club-standing.json`. */
    path: z.string(),
    generatedAt: z.string(),
  })
  .strict()

export type ClubStandingLatest = z.infer<typeof ClubStandingLatestSchema>
