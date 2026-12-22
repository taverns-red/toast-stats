/**
 * District statistics file format types.
 *
 * These interfaces define the exact structure of district statistics
 * as stored in JSON files. They match the analytics-core DistrictStatistics
 * structure to ensure compile-time compatibility between the data producer
 * (collector-cli) and data consumer (backend).
 *
 * File location: snapshots/{date}/district_{id}.json (within PerDistrictData.data)
 *
 * @module district-statistics-file
 */

import type { ScrapedRecord } from './scraped-record.js'

/**
 * District statistics as stored in files.
 * This matches the analytics-core DistrictStatistics structure.
 *
 * @see Requirements 9.1, 9.2, 2.1, 2.2, 2.3
 */
export interface DistrictStatisticsFile {
  /** District identifier (e.g., "42", "F") */
  districtId: string

  /** Snapshot date in YYYY-MM-DD format */
  snapshotDate: string

  /** Array of club statistics for all clubs in the district */
  clubs: ClubStatisticsFile[]

  /** Array of division statistics for all divisions in the district */
  divisions: DivisionStatisticsFile[]

  /** Array of area statistics for all areas in the district */
  areas: AreaStatisticsFile[]

  /** Aggregated totals for the entire district */
  totals: DistrictTotalsFile

  /**
   * Raw CSV data from Division.aspx scrape.
   * Contains club-level data with Division, Area, Club Base fields, and visit award fields.
   * Required for frontend division/area calculations.
   *
   * @see Requirements 2.1
   */
  divisionPerformance: ScrapedRecord[]

  /**
   * Raw CSV data from Club.aspx scrape.
   * Contains Club Status and Club Distinguished Status fields.
   * Required for frontend division/area calculations.
   *
   * @see Requirements 2.2
   */
  clubPerformance: ScrapedRecord[]

  /**
   * Raw CSV data from District.aspx scrape.
   * Contains district-level performance data.
   * Required for frontend division/area calculations.
   *
   * @see Requirements 2.3
   */
  districtPerformance: ScrapedRecord[]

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
  prospectiveClubs?: ProspectiveClub[]
}

/**
 * Prospective (FAC-only) club entry. Compact projection of the FAC
 * enrichment for clubs that don't appear in clubPerformance — we
 * skip coordinates/phone/social links since the directory-style
 * panel doesn't render them in v1.
 *
 * @see Issue #489
 */
export interface ProspectiveClub {
  /** 8-char zero-padded club number. */
  clubId: string

  /** Display name of the club. */
  clubName: string

  /** Charter date in ISO YYYY-MM-DD format, when known. */
  charterDate?: string

  /** City the club is registered in. */
  city?: string

  /** State / province code (e.g. 'ON', 'CA'). */
  region?: string

  /** Country name. */
  country?: string

  /** Recurring meeting day-of-week, when published. */
  meetingDay?: string

  /** Recurring meeting time, when published. */
  meetingTime?: string

  /** Public club website URL. */
  website?: string

  /** FAC's IsProspective flag — true for clubs in ATO state. */
  isProspective?: boolean
}

/**
 * Individual club statistics as stored in files.
 * Contains membership, payment, and DCP goal information for a single club.
 */
export interface ClubStatisticsFile {
  /** Unique club identifier */
  clubId: string

  /** Display name of the club */
  clubName: string

  /** Division identifier this club belongs to */
  divisionId: string

  /** Area identifier this club belongs to */
  areaId: string

  /** Current membership count */
  membershipCount: number

  /** Total payments count */
  paymentsCount: number

  /** Number of DCP goals achieved */
  dcpGoals: number

  /** Club status string */
  status: string

  /** Charter date in ISO format (optional) */
  charterDate?: string

  /** Display name of the division */
  divisionName: string

  /** Display name of the area */
  areaName: string

  /** October renewal payments count */
  octoberRenewals: number

  /** April renewal payments count */
  aprilRenewals: number

  /** New member payments count */
  newMembers: number

  /** Membership base for net growth calculation */
  membershipBase: number

  /**
   * Exact list of 10 boolean flags representing which DCP goals were achieved.
   * Goals are 0-indexed (index 0 is Goal 1).
   */
  dcpGoalsAchieved?: boolean[]

  /** Club operational status (Active, Suspended, Low, Ineligible) */
  clubStatus?: string

  /**
   * Raw 'Club Distinguished Status' value from the dashboard CSV (#1120).
   * Live data uses letter codes ('D' | 'S' | 'P' | 'M'); historical data
   * may use word forms. Absent when the club has no status yet.
   */
  distinguishedStatus?: string

  /**
   * CSP (Club Success Plan) submission status
   * Present from 2025-2026 program year onward; undefined for earlier years
   */
  cspSubmitted?: boolean

  /**
   * Find-A-Club enrichment fields (#429 / #431).
   * All optional — populated nightly from the public TI Find-A-Club
   * Search endpoint when available; absent when TI's endpoint is down
   * or hasn't yet been fetched for this snapshot.
   */
  /** Geographic coordinates from the Find-A-Club registry. */
  coordinates?: {
    lat: number
    lng: number
  }
  /** Mailing / meeting address from the Find-A-Club registry. */
  address?: {
    street?: string
    city?: string
    /** State / province (e.g. 'ON', 'CA'). */
    region?: string
    postalCode?: string
    country?: string
  }
  /** Public club website URL. */
  website?: string
  /** Public Facebook page URL. */
  facebookLink?: string
  /** Public Twitter/X profile URL. */
  twitterLink?: string
  /** Recurring meeting day text, as published in Find-A-Club. */
  meetingDay?: string
  /** Recurring meeting time text, as published in Find-A-Club. */
  meetingTime?: string
  /** Whether the club lists virtual attendance as supported. */
  allowsVirtualAttendance?: boolean
  /**
   * True when the club meets only online (#2160). Coordinates are kept for
   * now; the frontend hides the pin. Absent otherwise.
   */
  meetsOnline?: true
  /** FAC's IsProspective flag — true for clubs still in ATO state. */
  isProspective?: boolean
  /**
   * FAC `Restriction` (#3511): true for restricted membership, false for
   * open to all. Absent when unknown or in files written before #3511.
   */
  restrictedMembership?: boolean
  /**
   * FAC `Location` — the published meeting place, with emails, phone
   * numbers, URLs and meeting credentials removed (#1789). Lines are
   * separated by "\n".
   */
  location?: string
  /**
   * Recurring meeting schedule parsed from the FAC free text (#1789). The
   * raw text stays on meetingDay / meetingTime. Absent when the day text
   * names no weekday.
   */
  meetingSchedule?: MeetingScheduleEntry[]
  /** How the club meets, set only when there is no schedule (#3458). */
  meetingFormat?: 'in-person' | 'online' | 'hybrid'
  /** True when the listing names a meeting place (#3458). */
  namesMeetingPlace?: boolean
}

/** English weekday name of a {@link MeetingScheduleEntry}. */
export type MeetingWeekday =
  | 'Monday'
  | 'Tuesday'
  | 'Wednesday'
  | 'Thursday'
  | 'Friday'
  | 'Saturday'
  | 'Sunday'

/**
 * One recurring meeting of a club (#1789). See MeetingScheduleEntrySchema
 * for the field semantics.
 */
export interface MeetingScheduleEntry {
  day: MeetingWeekday
  /** weekly, every other week, or monthly on `weeksOfMonth`. */
  cadence?: 'weekly' | 'biweekly' | 'monthly'
  /** 1-5; "1st & 3rd Tuesday" → [1, 3]. Present when cadence is monthly. */
  weeksOfMonth?: number[]
  /** True for "last Thursday": the last week of the month, alone or after
   *  `weeksOfMonth`. Never a value inside `weeksOfMonth`. */
  lastWeek?: boolean
  /** Weeks from the end of the month (-1 last). */
  weeksFromEnd?: number[]
  /** The season this way of meeting belongs to ("Online in summer"). */
  label?: string
  /** Local 24-hour "HH:MM". */
  startTime?: string
  /** Local 24-hour "HH:MM". */
  endTime?: string
  /** The zone abbreviation the club wrote ("EST"), as written. */
  timeZone?: string
  /** What the club's own text says about how it meets. */
  mode?: 'in-person' | 'online' | 'hybrid'
  /** True when the club's text says it is closed to guests. */
  restricted?: boolean
  /** True when more than one time was written and none could be tied to
   *  this day, so `startTime` is the first only. */
  uncertain?: boolean
  /** Months the club meets in, 1-12 ascending. Absent means all year. */
  months?: number[]
  /** True when the club's text says it skips holidays. */
  exceptHolidays?: true
}

/**
 * Division-level statistics as stored in files.
 * Contains aggregated statistics for a single division.
 */
export interface DivisionStatisticsFile {
  /** Division identifier */
  divisionId: string

  /** Display name of the division */
  divisionName: string

  /** Number of clubs in this division */
  clubCount: number

  /** Total membership across all clubs in this division */
  membershipTotal: number

  /** Total payments across all clubs in this division */
  paymentsTotal: number
}

/**
 * Area-level statistics as stored in files.
 * Contains aggregated statistics for a single area.
 */
export interface AreaStatisticsFile {
  /** Area identifier */
  areaId: string

  /** Display name of the area */
  areaName: string

  /** Division identifier this area belongs to */
  divisionId: string

  /** Number of clubs in this area */
  clubCount: number

  /** Total membership across all clubs in this area */
  membershipTotal: number

  /** Total payments across all clubs in this area */
  paymentsTotal: number
}

/**
 * District-level totals as stored in files.
 * Contains aggregated totals for the entire district.
 */
export interface DistrictTotalsFile {
  /** Total number of clubs in the district */
  totalClubs: number

  /** Total membership across all clubs */
  totalMembership: number

  /** Total payments across all clubs */
  totalPayments: number

  /**
   * Number of Distinguished clubs (D tier only, #1124).
   *
   * The distinguished* fields are disjoint per-tier counts sourced from
   * the 'Club Distinguished Status' letter codes (D/S/P/M); sum the four
   * fields for "distinguished or better".
   */
  distinguishedClubs: number

  /** Number of Select Distinguished clubs (S tier only) */
  selectDistinguishedClubs: number

  /** Number of President's Distinguished clubs (P tier only) */
  presidentDistinguishedClubs: number

  /**
   * Number of Smedley Distinguished clubs (M tier only).
   * Absent in snapshots written before 2026-06 (#1124).
   */
  smedleyDistinguishedClubs?: number
}
