/**
 * Zod validation schemas for district statistics file format.
 *
 * These schemas provide runtime validation for district statistics data,
 * ensuring that data written by collector-cli and read by backend conforms
 * to the expected structure.
 *
 * The schemas match the TypeScript interfaces in district-statistics-file.ts exactly.
 *
 * @module district-statistics-file.schema
 * @see Requirements 6.1, 6.2, 2.5, 5.1, 5.2, 5.3
 */

import { z } from 'zod'

/**
 * Find-A-Club coordinates enrichment shape (#429/#431). Strict: a record
 * value only counts as coordinates when it is EXACTLY this shape, so
 * arbitrary objects still fail ScrapedRecordSchema validation.
 */
export const FacCoordinatesSchema = z.strictObject({
  lat: z.number(),
  lng: z.number(),
})

/**
 * Find-A-Club address enrichment shape (#429/#431). Strict for the same
 * reason as {@link FacCoordinatesSchema} — with every key optional, a
 * non-strict object schema would accept (and silently empty) ANY object.
 */
export const FacAddressSchema = z.strictObject({
  street: z.string().optional(),
  city: z.string().optional(),
  region: z.string().optional(),
  postalCode: z.string().optional(),
  country: z.string().optional(),
})

/** English weekday names used by {@link MeetingScheduleEntrySchema}. */
export const MEETING_WEEKDAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
] as const

/** 24-hour local clock time, "HH:MM". */
const ClockTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)

/**
 * One recurring meeting of a club, parsed from the FAC free text (#1789).
 *
 * - `cadence`: weekly, every other week (`biweekly`), or `monthly` on the
 *   listed `weeksOfMonth` (1-5: "1st & 3rd Tuesday" → [1, 3]). Absent when
 *   the text names the day but not how often ("Twice a month").
 * - `lastWeek`: true when the day also meets in the last week of the month
 *   ("last Thursday", #2627). A separate field, not a `"last"` value in
 *   `weeksOfMonth`: published readers validate that array as numbers 1-5
 *   (ADR 0019). Set only for a string that names one day.
 * - `weeksFromEnd`: weeks from the end of the month (-1 last), for wording
 *   that goes further back than the last.
 * - `label`: the season a way of meeting belongs to. Built from fixed words,
 *   never the club's text: "rejects free text as a label" (#3458).
 * - `startTime` / `endTime`: local 24-hour time; absent when the text is
 *   ambiguous (a bare "6:30") or unparsed.
 * - `mode`: what the club's own text says. Absent when it says nothing.
 * - `timeZone`: the zone abbreviation the club wrote next to its time
 *   ("EST", "PT"), as written; absent when none or when two differ (#2627).
 * - `restricted`: true when the club's own text says it is closed to guests
 *   ("No guests", "workers only"). Never false (#2627).
 * - `uncertain`: true when the time text holds more than one time that the
 *   parser could not tie to a day, so `startTime` is the first one only
 *   (#2627).
 * - `months`: the months the club meets in, 1-12 ascending, when its text
 *   names a season or months off ("de septembre à mai" → [1-5, 9-12];
 *   "except July and August"). Absent means all year (#2627). Ascending
 *   and never repeated: tested by "rejects %j as months" in
 *   meeting-schedule-entry.schema.test.ts.
 * - `exceptHolidays`: true when the club's text says it skips holidays
 *   ("except holidays", "sauf jours fériés"). Which holidays is not known.
 *   Never false: tested by "never says exceptHolidays: false" (#2627).
 *
 * Strict: every key is optional but `day`, so an unknown key must fail
 * rather than be stripped. The original {day, startTime, endTime,
 * timeZone} shape (never populated before #1789) still validates.
 */
export const MeetingScheduleEntrySchema = z.strictObject({
  day: z.enum(MEETING_WEEKDAYS),
  cadence: z.enum(['weekly', 'biweekly', 'monthly']).optional(),
  weeksOfMonth: z.array(z.number().int().min(1).max(5)).optional(),
  lastWeek: z.boolean().optional(),
  weeksFromEnd: z.array(z.number().int().min(-5).max(-1)).optional(),
  label: z
    .string()
    .regex(/^(?:Online|In person) in (?:summer|winter|spring|fall|autumn)$/)
    .optional(),
  startTime: ClockTimeSchema.optional(),
  endTime: ClockTimeSchema.optional(),
  timeZone: z.string().optional(),
  mode: z.enum(['in-person', 'online', 'hybrid']).optional(),
  restricted: z.boolean().optional(),
  uncertain: z.boolean().optional(),
  months: z
    .array(z.number().int().min(1).max(12))
    .refine(ms => ms.every((m, i) => i === 0 || m > (ms[i - 1] ?? 0)), {
      message: 'months must be ascending, each once',
    })
    .optional(),
  exceptHolidays: z.literal(true).optional(),
})

/**
 * Zod schema for a single scraped record from CSV data.
 *
 * Validates that each record is an object with string keys and values that
 * are strings, numbers, null, booleans, or the two Find-A-Club enrichment
 * object shapes. This matches the ScrapedRecord type in scraped-record.ts.
 *
 * Contract decision (#1123, ADR-010): since #429/#431 the collector's
 * FindAClubMerger writes `coordinates`/`address` objects and
 * `allowsVirtualAttendance`/`isProspective` booleans onto matched
 * `clubPerformance` rows, and every published snapshot ≥ 2026-05-15
 * carries them. The schema describes what the collector actually writes —
 * narrowing it would permanently invalidate weeks of immutable published
 * snapshots (this is what took 2 of 8 MCP tools down, audit §9a).
 * `coordinates` is ordered before the all-optional `address` in the union
 * as defense-in-depth: with strictObject the address branch rejects lat/lng
 * keys anyway, but the ordering removes any reliance on that.
 *
 * @see Requirements 2.5, 5.3
 */
export const ScrapedRecordSchema = z.record(
  z.string(),
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    FacCoordinatesSchema,
    FacAddressSchema,
  ])
)

/**
 * Zod schema for individual club statistics.
 * Validates ClubStatisticsFile interface structure.
 */
export const ClubStatisticsFileSchema = z.object({
  /** Unique club identifier */
  clubId: z.string(),

  /** Display name of the club */
  clubName: z.string(),

  /** Division identifier this club belongs to */
  divisionId: z.string(),

  /** Area identifier this club belongs to */
  areaId: z.string(),

  /** Current membership count */
  membershipCount: z.number(),

  /** Total payments count */
  paymentsCount: z.number(),

  /** Number of DCP goals achieved */
  dcpGoals: z.number(),

  /** Club status string */
  status: z.string(),

  /** Charter date in ISO format (optional) */
  charterDate: z.string().optional(),

  /** Display name of the division */
  divisionName: z.string(),

  /** Display name of the area */
  areaName: z.string(),

  /** October renewal payments count */
  octoberRenewals: z.number(),

  /** April renewal payments count */
  aprilRenewals: z.number(),

  /** New member payments count */
  newMembers: z.number(),

  /** Membership base for net growth calculation */
  membershipBase: z.number(),

  /**
   * Exact list of 10 boolean flags representing which DCP goals were
   * achieved (0-indexed; index 0 is Goal 1). Written by DataTransformer
   * (computeDcpGoalsAchieved, #1118) when the per-goal CSV columns are
   * present; omitted otherwise. Was absent from this schema, so a
   * validating parse silently stripped it from .clubs[] — the ADR-010
   * silent-strip class (#1143). Length is intentionally unbounded (not
   * pinned to 10) so historical/variant snapshots stay valid; the
   * consumer (membersToDistinguished) length-guards before indexing.
   */
  dcpGoalsAchieved: z.array(z.boolean()).optional(),

  /** Club operational status (Active, Suspended, Low, Ineligible) */
  clubStatus: z.string().optional(),

  /** Raw 'Club Distinguished Status' CSV value — letter codes or word forms (#1120) */
  distinguishedStatus: z.string().optional(),

  /** CSP (Club Success Plan) submission status (2025-2026+) */
  cspSubmitted: z.boolean().optional(),

  /**
   * Find-A-Club enrichment fields (#429 / #431).
   * All optional — populated by the daily collector from the public
   * TI Find-A-Club Search endpoint when available.
   */
  coordinates: FacCoordinatesSchema.optional(),
  address: FacAddressSchema.optional(),
  website: z.string().optional(),
  facebookLink: z.string().optional(),
  twitterLink: z.string().optional(),
  meetingDay: z.string().optional(),
  meetingTime: z.string().optional(),
  allowsVirtualAttendance: z.boolean().optional(),
  /**
   * True when the club meets only online (#2160, `meetsOnlyOnline`). Its
   * `coordinates` are kept for now (split rollout, 2026-10-19): the frontend
   * hides its pin, counts it in an "N online clubs" chip and shows "Meets
   * online" with meetingDay / meetingTime instead of a map. Absent for every
   * other club, hybrid ones included.
   */
  meetsOnline: z.literal(true).optional(),
  isProspective: z.boolean().optional(),
  /**
   * FAC `Restriction` (#3511): true when membership is restricted, false
   * when the club is open to all. Absent when FAC sent no value, and on
   * every file written before #3511 (optional per ADR 0019).
   */
  restrictedMembership: z.boolean().optional(),
  /**
   * FAC `Location`, free text. No longer written (#3460): clubs type a
   * contact person there. Files published before then may still carry it
   * (#1789: scrubbed of emails, phones, URLs and meeting credentials only).
   * Kept optional for ADR 0019 expand/contract; removing it is the later
   * contract step. Read `meetingSchedule` for the meeting mode.
   */
  location: z.string().optional(),
  /**
   * Parsed from FAC MeetingDay / MeetingTime / Location (#1789). The raw
   * text stays on meetingDay / meetingTime; absent when the day text names
   * no weekday (consumers count the club as "unknown", never drop it).
   */
  meetingSchedule: z.array(MeetingScheduleEntrySchema).optional(),
  /**
   * How the club meets when its listing names no weekday, so there is no
   * schedule to read it from (#3458). Read it with `clubMeetingFormat`.
   */
  meetingFormat: z.enum(['in-person', 'online', 'hybrid']).optional(),
  /**
   * True when the listing names a meeting place (#3458). False means none
   * was found, not that none exists. Use it only through
   * `isPlaceMaybeOnline`. A yes or no only, never the Location text. Absent
   * in older files (ADR 0019).
   */
  namesMeetingPlace: z.boolean().optional(),
})

/**
 * Zod schema for division-level statistics.
 * Validates DivisionStatisticsFile interface structure.
 */
export const DivisionStatisticsFileSchema = z.object({
  /** Division identifier */
  divisionId: z.string(),

  /** Display name of the division */
  divisionName: z.string(),

  /** Number of clubs in this division */
  clubCount: z.number(),

  /** Total membership across all clubs in this division */
  membershipTotal: z.number(),

  /** Total payments across all clubs in this division */
  paymentsTotal: z.number(),
})

/**
 * Zod schema for area-level statistics.
 * Validates AreaStatisticsFile interface structure.
 */
export const AreaStatisticsFileSchema = z.object({
  /** Area identifier */
  areaId: z.string(),

  /** Display name of the area */
  areaName: z.string(),

  /** Division identifier this area belongs to */
  divisionId: z.string(),

  /** Number of clubs in this area */
  clubCount: z.number(),

  /** Total membership across all clubs in this area */
  membershipTotal: z.number(),

  /** Total payments across all clubs in this area */
  paymentsTotal: z.number(),
})

/**
 * Zod schema for district-level totals.
 * Validates DistrictTotalsFile interface structure.
 */
export const DistrictTotalsFileSchema = z.object({
  /** Total number of clubs in the district */
  totalClubs: z.number(),

  /** Total membership across all clubs */
  totalMembership: z.number(),

  /** Total payments across all clubs */
  totalPayments: z.number(),

  /**
   * Number of Distinguished clubs (D tier only, #1124). The
   * distinguished* fields are disjoint per-tier counts from the
   * 'Club Distinguished Status' letter codes (D/S/P/M).
   */
  distinguishedClubs: z.number(),

  /** Number of Select Distinguished clubs (S tier only) */
  selectDistinguishedClubs: z.number(),

  /** Number of President's Distinguished clubs (P tier only) */
  presidentDistinguishedClubs: z.number(),

  /**
   * Number of Smedley Distinguished clubs (M tier only).
   * Optional: absent in snapshots written before 2026-06 (#1124).
   */
  smedleyDistinguishedClubs: z.number().optional(),
})

/**
 * Zod schema for a prospective (FAC-only) club. Captures clubs that
 * appear in the Find-A-Club registry but not in TI's
 * clubPerformance — typically ATOs or fresh charters. Compact
 * projection of the FAC enrichment; we omit fields a directory-style
 * surface doesn't need (coordinates, phone, social links).
 *
 * @see Issue #489
 */
export const ProspectiveClubSchema = z.object({
  /** 8-char zero-padded club number. */
  clubId: z.string(),

  /** Display name of the club. */
  clubName: z.string(),

  /** Charter date in ISO YYYY-MM-DD format, when known. */
  charterDate: z.string().optional(),

  /** City the club is registered in. */
  city: z.string().optional(),

  /** State / province code (e.g. 'ON', 'CA'). */
  region: z.string().optional(),

  /** Country name. */
  country: z.string().optional(),

  /** Recurring meeting day-of-week, when published. */
  meetingDay: z.string().optional(),

  /** Recurring meeting time, when published. */
  meetingTime: z.string().optional(),

  /** Public club website URL. */
  website: z.string().optional(),

  /** FAC's IsProspective flag — true for clubs in ATO state. */
  isProspective: z.boolean().optional(),
})

/**
 * Zod schema for district statistics file.
 * Validates DistrictStatisticsFile interface structure.
 *
 * This is the main schema for validating district statistics data
 * as stored in JSON files.
 *
 * @see Requirements 2.5, 5.1, 5.2, 5.3
 */
export const DistrictStatisticsFileSchema = z.object({
  /** District identifier (e.g., "42", "F") */
  districtId: z.string(),

  /** Snapshot date in YYYY-MM-DD format */
  snapshotDate: z.string(),

  /** Array of club statistics for all clubs in the district */
  clubs: z.array(ClubStatisticsFileSchema),

  /** Array of division statistics for all divisions in the district */
  divisions: z.array(DivisionStatisticsFileSchema),

  /** Array of area statistics for all areas in the district */
  areas: z.array(AreaStatisticsFileSchema),

  /** Aggregated totals for the entire district */
  totals: DistrictTotalsFileSchema,

  /**
   * Raw CSV data from Division.aspx scrape.
   * Contains club-level data with Division, Area, Club Base fields, and visit award fields.
   * Required for frontend division/area calculations.
   *
   * @see Requirements 2.1, 5.1
   */
  divisionPerformance: z.array(ScrapedRecordSchema),

  /**
   * Raw CSV data from Club.aspx scrape.
   * Contains Club Status and Club Distinguished Status fields.
   * Required for frontend division/area calculations.
   *
   * @see Requirements 2.2, 5.1
   */
  clubPerformance: z.array(ScrapedRecordSchema),

  /**
   * Raw CSV data from District.aspx scrape.
   * Contains district-level performance data.
   * Required for frontend division/area calculations.
   *
   * @see Requirements 2.3, 5.1
   */
  districtPerformance: z.array(ScrapedRecordSchema),

  /**
   * Clubs present in the public Find-A-Club registry but absent from
   * TI's per-district performance reports — typically ATOs
   * (Applications To Organize) or freshly-chartered clubs that haven't
   * landed in clubPerformance yet. Optional and back-compat: snapshots
   * predating #489 simply omit the field. Populated by
   * FindAClubMerger; never included in analytics aggregates.
   *
   * @see Issue #489
   */
  prospectiveClubs: z.array(ProspectiveClubSchema).optional(),
})

/**
 * TypeScript type inferred from ClubStatisticsFileSchema.
 * Can be used for type-safe validation results.
 */
export type ClubStatisticsFileSchemaType = z.infer<
  typeof ClubStatisticsFileSchema
>

/**
 * TypeScript type inferred from DivisionStatisticsFileSchema.
 * Can be used for type-safe validation results.
 */
export type DivisionStatisticsFileSchemaType = z.infer<
  typeof DivisionStatisticsFileSchema
>

/**
 * TypeScript type inferred from AreaStatisticsFileSchema.
 * Can be used for type-safe validation results.
 */
export type AreaStatisticsFileSchemaType = z.infer<
  typeof AreaStatisticsFileSchema
>

/**
 * TypeScript type inferred from DistrictTotalsFileSchema.
 * Can be used for type-safe validation results.
 */
export type DistrictTotalsFileSchemaType = z.infer<
  typeof DistrictTotalsFileSchema
>

/**
 * TypeScript type inferred from DistrictStatisticsFileSchema.
 * Can be used for type-safe validation results.
 */
export type DistrictStatisticsFileSchemaType = z.infer<
  typeof DistrictStatisticsFileSchema
>

/**
 * TypeScript type inferred from ScrapedRecordSchema.
 * Can be used for type-safe validation results.
 */
export type ScrapedRecordSchemaType = z.infer<typeof ScrapedRecordSchema>
