/**
 * DistrictReportsBuilder — assemble the de-identified per-district "Daily
 * Reports" dataset (epic #1062, Sprint 3 #1065) from raw fetched report HTML.
 *
 * Pure: parse each in-scope report with `DailyReportParser` (KEEP-only — every
 * personal column already dropped at parse time), tag each section with
 * provenance (reportType + tableId + the report's `asOf` date), and apply the
 * cross-report derivations Sprint 3 owns:
 *   - **Officer-list cadence join** — a club in the JANUARY report holds
 *     semiannual elections; a club present only in JULY is annual. Submission is
 *     read from the "List Status" column ("Received …" ⇒ submitted).
 *   - **Coach activeCoach** — a `PENDING` coach status means an active coach is
 *     assigned (an `AWARDED` status is a completed engagement).
 *   - **Triple Crown scalar** — the report has no club column once `Member` is
 *     excluded, so it collapses to one district number: the achiever count.
 *
 *   - **Sponsors/Mentors counts** (#1795) — the person `Name` is dropped at
 *     parse; rows collapse to one count per (club, code, status).
 *   - **No place text** (#3460, was link-only #2097) — every section's
 *     `location` is published as `''` (`blankReportsPlaceText`): clubs type
 *     a contact person there. The contract requires the key, so it stays.
 *
 * No I/O, no pipeline wiring (that is the writer / orchestrator step).
 */

import {
  blankReportsPlaceText,
  type CoachRecord,
  type DistrictReportsDataset,
  type DistrictReportsSections,
  type OfficerListRecord,
  type ReportSource,
  type SponsorMentorRecord,
} from '@taverns-red/shared-contracts'

import {
  extractReportAsOf,
  parseDistrictReport,
  type OfficerListRow,
  type ParsedDistrictReport,
  type SponsorMentorRow,
} from './DailyReportParser.js'

/** The in-scope report-type GUIDs (per sub-issue #1065; sponsors #1795). */
export const REPORT_GUIDS = {
  aprilDues: '0235cdd5-ffee-4101-ab43-a952a2736fc0',
  octoberDues: '0d56c054-0cd2-46ba-b3b1-3bf17221bd6c',
  officerJan: '43abeb51-40a6-4514-868a-d697d6481753',
  officerJul: '68d834ff-90c1-40ae-a79e-c9270bd9919c',
  csp: '99b20422-f82f-456b-8376-18d5ce1b70c5',
  education: 'c757d313-f815-4b22-93dc-b839d04cec7b',
  tripleCrown: 'b546ef04-e602-4ffc-95c5-5a786aba36b7',
  newClubs: 'ac6df5db-13de-425a-b8b9-f9c6093b538a',
  prospective: '50630d17-1492-40c9-8244-930b1d94167b',
  coaches: '41955922-25ab-4a5a-8025-ebb7634f68bf',
  /** New Club Sponsors & Mentors — counts only, Name dropped (#1795). */
  sponsors: '4da53bd8-f6d9-4fa5-81d8-34ed5966dddd',
} as const

/**
 * GUIDs whose data is wired into a section this sprint, in fetch order. The
 * fetcher iterates this; the builder uses it to drop out-of-scope reports.
 * The empty Archive is intentionally absent.
 */
export const IN_SCOPE_REPORT_GUIDS: readonly string[] = [
  REPORT_GUIDS.aprilDues,
  REPORT_GUIDS.octoberDues,
  REPORT_GUIDS.officerJan,
  REPORT_GUIDS.officerJul,
  REPORT_GUIDS.csp,
  REPORT_GUIDS.education,
  REPORT_GUIDS.tripleCrown,
  REPORT_GUIDS.newClubs,
  REPORT_GUIDS.prospective,
  REPORT_GUIDS.coaches,
  REPORT_GUIDS.sponsors,
]

/** GUIDs whose data is wired into a section this sprint. */
const IN_SCOPE_GUIDS: ReadonlySet<string> = new Set(IN_SCOPE_REPORT_GUIDS)

/** A fetched report: its tableID GUID and the raw HTML response body. */
export interface RawReport {
  tableId: string
  html: string
}

export interface BuildDistrictReportsInput {
  districtId: string
  programYear: string
  /** ISO timestamp; the caller supplies it (the module stays pure). */
  generatedAt: string
  reports: RawReport[]
}

/** A coach's status is "PENDING" while the engagement is active (an active coach). */
const ACTIVE_COACH_STATUS = 'PENDING'
/** Officer-list "List Status" values that count as a submitted list. */
const isSubmitted = (listStatus: string): boolean =>
  listStatus.startsWith('Received')

function sourceFor(
  reportType: string,
  tableId: string,
  html: string
): ReportSource {
  return { reportType, tableId, asOf: extractReportAsOf(html) }
}

/**
 * Join the January + July officer-list reports into one per-club record set.
 * January presence ⇒ semiannual (Jan wins for a club in both); July-only ⇒
 * annual. The submission flag/status comes from the report the club is in,
 * preferring January for a semiannual club (its Jan re-election is the relevant
 * one) — for the common annual club there is only the July report.
 */
function joinOfficerLists(
  jan: OfficerListRow[] | undefined,
  jul: OfficerListRow[] | undefined
): OfficerListRecord[] {
  const byClub = new Map<string, OfficerListRecord>()

  // July first (the comprehensive list) → tentatively annual.
  for (const row of jul ?? []) {
    byClub.set(row.club, {
      club: row.club,
      clubName: row.name,
      division: row.division,
      area: row.area,
      listStatus: row.listStatus,
      electionCadence: 'annual',
      officerListSubmitted: isSubmitted(row.listStatus),
    })
  }

  // January upgrades a club to semiannual; its Jan status is the relevant one.
  for (const row of jan ?? []) {
    byClub.set(row.club, {
      club: row.club,
      clubName: row.name,
      division: row.division,
      area: row.area,
      listStatus: row.listStatus,
      electionCadence: 'semiannual',
      officerListSubmitted: isSubmitted(row.listStatus),
    })
  }

  return [...byClub.values()]
}

function deriveCoaches(
  rows: ReadonlyArray<Omit<CoachRecord, 'activeCoach'>>
): CoachRecord[] {
  return rows.map(r => ({
    ...r,
    activeCoach: r.status === ACTIVE_COACH_STATUS,
  }))
}

/**
 * Collapse sponsor/mentor assignment rows to one count per (club, code,
 * status). The parser has already dropped the person `Name`; collapsing also
 * removes row cardinality, so no record maps to one individual. `clubName` and
 * `charterDate` are per-club constants, so they ride along without splitting
 * a group (L153: a per-row field in the key would re-shatter the counts).
 */
function countSponsorsMentors(
  rows: ReadonlyArray<SponsorMentorRow>
): SponsorMentorRecord[] {
  const byKey = new Map<string, SponsorMentorRecord>()
  for (const r of rows) {
    const key = JSON.stringify([r.club, r.code, r.status])
    const hit = byKey.get(key)
    if (hit) hit.count += 1
    else
      byKey.set(key, {
        club: r.club,
        clubName: r.clubName,
        charterDate: r.charterDate,
        code: r.code,
        status: r.status,
        count: 1,
      })
  }
  return [...byKey.values()]
}

/**
 * Build the de-identified dataset for one district from its fetched reports.
 * Reports not fetched (or out of scope) simply have no section — absence is
 * unambiguous, an empty section would not be.
 */
export function buildDistrictReports(
  input: BuildDistrictReportsInput
): DistrictReportsDataset {
  const sections: DistrictReportsSections = {}

  // Index raw reports by GUID so the cross-report officer-list join can reach
  // both halves regardless of fetch order.
  const byGuid = new Map<string, RawReport>()
  for (const r of input.reports) {
    if (IN_SCOPE_GUIDS.has(r.tableId)) byGuid.set(r.tableId, r)
  }

  const parsed = (
    tableId: string
  ): { report: ParsedDistrictReport; html: string } | undefined => {
    const raw = byGuid.get(tableId)
    if (!raw) return undefined
    return { report: parseDistrictReport(tableId, raw.html), html: raw.html }
  }

  // ── Dues renewal (April + October are separate provenanced sections) ──
  for (const [guid, key] of [
    [REPORT_GUIDS.aprilDues, 'aprilDuesRenewal'],
    [REPORT_GUIDS.octoberDues, 'octoberDuesRenewal'],
  ] as const) {
    const p = parsed(guid)
    if (p && p.report.reportType === 'dues-renewal') {
      sections[key] = {
        sources: [sourceFor('dues-renewal', guid, p.html)],
        records: p.report.rows,
      }
    }
  }

  // ── Officer list — cross-report join of January + July ──
  const jan = parsed(REPORT_GUIDS.officerJan)
  const jul = parsed(REPORT_GUIDS.officerJul)
  if (jan || jul) {
    const sources: ReportSource[] = []
    if (jan)
      sources.push(sourceFor('officer-list', REPORT_GUIDS.officerJan, jan.html))
    if (jul)
      sources.push(sourceFor('officer-list', REPORT_GUIDS.officerJul, jul.html))
    sections.officerList = {
      sources,
      records: joinOfficerLists(
        jan?.report.reportType === 'officer-list' ? jan.report.rows : undefined,
        jul?.report.reportType === 'officer-list' ? jul.report.rows : undefined
      ),
    }
  }

  // ── Club Success Plan ──
  const csp = parsed(REPORT_GUIDS.csp)
  if (csp && csp.report.reportType === 'club-success-plan') {
    sections.clubSuccessPlan = {
      sources: [sourceFor('club-success-plan', REPORT_GUIDS.csp, csp.html)],
      records: csp.report.rows,
    }
  }

  // ── Education Achievements (already aggregated to per-club/award RAW
  // activity counts — achievementCount is NOT DCP credit, see #1080) ──
  const edu = parsed(REPORT_GUIDS.education)
  if (edu && edu.report.reportType === 'education-achievements') {
    sections.educationAchievements = {
      sources: [
        sourceFor('education-achievements', REPORT_GUIDS.education, edu.html),
      ],
      records: edu.report.rows,
    }
    // Distinct members with ≥1 counted award per club (#1592, #1599) — counts
    // only. Omitted (not zeros) when the parser could not count: `undefined` =
    // unavailable.
    if (edu.report.clubMembers !== undefined) {
      sections.educationMembers = {
        sources: [
          sourceFor('education-achievements', REPORT_GUIDS.education, edu.html),
        ],
        records: edu.report.clubMembers,
      }
    }
  }

  // ── Triple Crown → district scalar (achiever count) ──
  const tc = parsed(REPORT_GUIDS.tripleCrown)
  if (tc && tc.report.reportType === 'triple-crown') {
    sections.tripleCrown = {
      sources: [sourceFor('triple-crown', REPORT_GUIDS.tripleCrown, tc.html)],
      summary: { achieverCount: tc.report.rows.length },
    }
  }

  // ── New Clubs ──
  const newClubs = parsed(REPORT_GUIDS.newClubs)
  if (newClubs && newClubs.report.reportType === 'new-clubs') {
    sections.newClubs = {
      sources: [sourceFor('new-clubs', REPORT_GUIDS.newClubs, newClubs.html)],
      records: newClubs.report.rows,
    }
  }

  // ── Prospective Clubs ──
  const prospective = parsed(REPORT_GUIDS.prospective)
  if (prospective && prospective.report.reportType === 'prospective-clubs') {
    sections.prospectiveClubs = {
      sources: [
        sourceFor(
          'prospective-clubs',
          REPORT_GUIDS.prospective,
          prospective.html
        ),
      ],
      records: prospective.report.rows,
    }
  }

  // ── Coaches → derive activeCoach ──
  const coaches = parsed(REPORT_GUIDS.coaches)
  if (coaches && coaches.report.reportType === 'coaches') {
    sections.coaches = {
      sources: [sourceFor('coaches', REPORT_GUIDS.coaches, coaches.html)],
      records: deriveCoaches(coaches.report.rows),
    }
  }

  // ── Sponsors & Mentors → per-(club, code, status) counts (#1795) ──
  const sponsors = parsed(REPORT_GUIDS.sponsors)
  if (sponsors && sponsors.report.reportType === 'sponsors-mentors') {
    sections.sponsorsMentors = {
      sources: [
        sourceFor('sponsors-mentors', REPORT_GUIDS.sponsors, sponsors.html),
      ],
      records: countSponsorsMentors(sponsors.report.rows),
    }
  }

  return blankReportsPlaceText({
    districtId: input.districtId,
    programYear: input.programYear,
    generatedAt: input.generatedAt,
    sections,
  })
}
