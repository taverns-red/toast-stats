import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

import {
  containsLink,
  DistrictReportsDatasetSchema,
} from '@taverns-red/shared-contracts'

import {
  deriveColumnDenylist,
  deriveEducationMemberDenylist,
} from '../../__tests__/fixtures/educationMemberDenylist'
import { parseDistrictReport } from '../DailyReportParser'
import {
  buildDistrictReports,
  REPORT_GUIDS,
  type RawReport,
} from '../DistrictReportsBuilder'

/**
 * Sprint 3 #1065 (epic #1062) — assemble the de-identified per-district dataset
 * from the parsed in-scope reports, deriving cadence (Jan∩Jul), coach
 * activeCoach, and the Triple-Crown district scalar. Pure; fixture-driven.
 */

const FIXTURE_DIR = fileURLToPath(
  new URL('../../__tests__/fixtures/daily-reports/', import.meta.url)
)
const readFixture = (name: string): string =>
  readFileSync(FIXTURE_DIR + name, 'utf8')

/** Every personal value present in the recorded fixtures (the spike denylist). */
const PERSONAL_DENYLIST = [
  'Ricardo J. Bocanegra, DTM',
  'Louise Audy, PM5',
  'Rodica Jelea, VC1',
  'Linda Brisebois',
  '00987204 - Name unavailable',
]

const ALL_IN_SCOPE: RawReport[] = [
  {
    tableId: REPORT_GUIDS.aprilDues,
    html: readFixture('april-dues-renewal.html'),
  },
  {
    tableId: REPORT_GUIDS.octoberDues,
    html: readFixture('october-dues-renewal.html'),
  },
  {
    tableId: REPORT_GUIDS.officerJan,
    html: readFixture('officer-list-january.html'),
  },
  {
    tableId: REPORT_GUIDS.officerJul,
    html: readFixture('officer-list-july.html'),
  },
  { tableId: REPORT_GUIDS.csp, html: readFixture('club-success-plan.html') },
  {
    tableId: REPORT_GUIDS.education,
    html: readFixture('education-achievements.html'),
  },
  { tableId: REPORT_GUIDS.tripleCrown, html: readFixture('triple-crown.html') },
  { tableId: REPORT_GUIDS.newClubs, html: readFixture('new-clubs.html') },
  {
    tableId: REPORT_GUIDS.prospective,
    html: readFixture('prospective-clubs.html'),
  },
  { tableId: REPORT_GUIDS.coaches, html: readFixture('coaches.html') },
  {
    tableId: REPORT_GUIDS.sponsors,
    html: readFixture('sponsors-mentors.html'),
  },
]

const build = (reports = ALL_IN_SCOPE) =>
  buildDistrictReports({
    districtId: '61',
    programYear: '2025-2026',
    generatedAt: '2026-06-01T12:00:00.000Z',
    reports,
  })

describe('REPORT_GUIDS drift guard', () => {
  // The builder's GUID list and the parser's REGISTRY are two declarations of
  // the same domain fact (GUID → report). Guard against them drifting: every
  // REPORT_GUIDS value must parse to a known report (R20/L150 spirit — assert
  // the partition from the tool itself, not a re-typed copy).
  it('every REPORT_GUIDS value is a tableId the parser recognises', () => {
    for (const tableId of Object.values(REPORT_GUIDS)) {
      // parseDistrictReport throws "unknown report tableId" for an unknown GUID.
      expect(() =>
        parseDistrictReport(tableId, '<table></table>')
      ).not.toThrow()
    }
  })
})

describe('buildDistrictReports — shape + schema', () => {
  it('produces a schema-valid dataset with identity fields', () => {
    const ds = build()
    expect(DistrictReportsDatasetSchema.safeParse(ds).success).toBe(true)
    expect(ds.districtId).toBe('61')
    expect(ds.programYear).toBe('2025-2026')
    expect(ds.generatedAt).toBe('2026-06-01T12:00:00.000Z')
  })

  it('tags every section with provenance (source GUID + asOf date)', () => {
    const ds = build()
    expect(ds.sections.coaches!.sources[0]).toEqual({
      reportType: 'coaches',
      tableId: REPORT_GUIDS.coaches,
      asOf: 'June 01, 2026',
    })
    // Officer list is a JOIN of two reports → two sources.
    expect(ds.sections.officerList!.sources.map(s => s.tableId).sort()).toEqual(
      [REPORT_GUIDS.officerJan, REPORT_GUIDS.officerJul].sort()
    )
  })
})

describe('buildDistrictReports — privacy backstop (end-to-end)', () => {
  it('no personal value survives anywhere in the serialized dataset', () => {
    const blob = JSON.stringify(build())
    for (const personal of PERSONAL_DENYLIST) {
      expect(blob).not.toContain(personal)
    }
  })

  // #1592 — the hand-listed denylist above names ONE education member; derive
  // every Member value (and bare member ID) from the fixture itself. Counts
  // only in assertions, so a failure never prints a personal value.
  it('no Member value (or member ID) from the education fixture survives in the dataset', () => {
    const raw = readFixture('education-achievements.html')
    const denylist = deriveEducationMemberDenylist(raw)
    // Falsifiability: the derived list is real and really from the fixture.
    expect(denylist.length).toBeGreaterThanOrEqual(18)
    expect(denylist.filter(v => !raw.includes(v)).length).toBe(0)

    const blob = JSON.stringify(build())
    expect(denylist.filter(v => blob.includes(v)).length).toBe(0)
  })

  // #1795 — the sponsors/mentors `Name` column is a person. Derive every Name
  // value from the recorded fixture itself (not a hand-picked sample) and
  // assert none survives. Counts only in assertions: a failure never prints
  // a name.
  it('no sponsors/mentors Name value survives in the dataset', () => {
    const raw = readFixture('sponsors-mentors.html')
    const names = deriveColumnDenylist(raw, 'Name')
    // Falsifiability: the denylist is real and really from the fixture.
    expect(names.length).toBeGreaterThanOrEqual(5)
    expect(names.filter(v => !raw.includes(v)).length).toBe(0)

    const blob = JSON.stringify(build())
    expect(names.filter(v => blob.includes(v)).length).toBe(0)
  })
})

describe('buildDistrictReports — sponsors/mentors counts (#1795)', () => {
  const RAW_ROWS = 21 // rows in the recorded D61 fixture

  it('lands a provenanced sponsorsMentors section', () => {
    const ds = build()
    expect(ds.sections.sponsorsMentors!.sources).toEqual([
      {
        reportType: 'sponsors-mentors',
        tableId: REPORT_GUIDS.sponsors,
        asOf: expect.any(String),
      },
    ])
  })

  it('records carry only club identity, code, status and a count', () => {
    for (const r of build().sections.sponsorsMentors!.records) {
      expect(Object.keys(r).sort()).toEqual(
        ['charterDate', 'club', 'clubName', 'code', 'count', 'status'].sort()
      )
    }
  })

  it('collapses per-person rows into (club, code, status) counts that sum back to the raw total', () => {
    const recs = build().sections.sponsorsMentors!.records
    // The collapse happened (L153): fewer records than raw rows ...
    expect(recs.length).toBeLessThan(RAW_ROWS)
    // ... no row was lost ...
    expect(recs.reduce((n, r) => n + r.count, 0)).toBe(RAW_ROWS)
    // ... and each (club, code, status) group appears exactly once.
    const keys = recs.map(r => `${r.club}|${r.code}|${r.status}`)
    expect(new Set(keys).size).toBe(recs.length)
    // The recorded report covers 6 clubs.
    expect(new Set(recs.map(r => r.club)).size).toBe(6)
  })

  it('omits the section when the report was not fetched', () => {
    const ds = build(
      ALL_IN_SCOPE.filter(r => r.tableId !== REPORT_GUIDS.sponsors)
    )
    expect(ds.sections.sponsorsMentors).toBeUndefined()
  })
})

describe('buildDistrictReports — officer-list cadence join (Jan∩Jul)', () => {
  it('Jan-present ⇒ semiannual; Jul-only ⇒ annual; submitted from List Status', () => {
    const recs = build().sections.officerList!.records
    // 7 January clubs + 10 July clubs, no overlap in the trimmed fixtures.
    expect(recs).toHaveLength(17)
    const semiannual = recs.filter(r => r.electionCadence === 'semiannual')
    const annual = recs.filter(r => r.electionCadence === 'annual')
    expect(semiannual).toHaveLength(7)
    expect(annual).toHaveLength(10)
    // All 7 January clubs submitted; July has 7 received + 3 "List Not Here".
    expect(recs.filter(r => r.officerListSubmitted)).toHaveLength(14)
    expect(recs.filter(r => !r.officerListSubmitted)).toHaveLength(3)
    // A January (semiannual) club keeps its club name, not a personal value.
    const mcgill = recs.find(r => r.club === '4311')
    expect(mcgill?.electionCadence).toBe('semiannual')
    expect(mcgill?.clubName).toBe('McGill Club')
    expect(mcgill?.officerListSubmitted).toBe(true)
  })

  it('a club appearing in BOTH reports is semiannual (Jan wins), single record', () => {
    // Synthesize an overlap the trimmed fixtures lack: same club in both.
    const janHtml = `<table><tr><th>Club</th><th>Division</th><th>Area</th><th>List Status</th><th>Election</th><th>Name</th></tr><tr><td>555</td><td>A</td><td>1</td><td>Received - 01/05/2026</td><td>Semiannual</td><td>Dual Club</td></tr></table>`
    const julHtml = `<table><tr><th>Club</th><th>Division</th><th>Area</th><th>List Status</th><th>Election</th><th>Name</th></tr><tr><td>555</td><td>A</td><td>1</td><td>List Not Here</td><td>Annual</td><td>Dual Club</td></tr></table>`
    const recs = buildDistrictReports({
      districtId: '61',
      programYear: '2025-2026',
      generatedAt: '2026-06-01T12:00:00.000Z',
      reports: [
        { tableId: REPORT_GUIDS.officerJan, html: janHtml },
        { tableId: REPORT_GUIDS.officerJul, html: julHtml },
      ],
    }).sections.officerList!.records
    expect(recs).toHaveLength(1)
    expect(recs[0]!.electionCadence).toBe('semiannual')
    // January status wins for a both-reports (semiannual) club: its Jan list
    // was Received, so submitted=true even though July shows "List Not Here".
    expect(recs[0]!.officerListSubmitted).toBe(true)
    expect(recs[0]!.listStatus).toBe('Received - 01/05/2026')
  })
})

describe('buildDistrictReports — coaches activeCoach derivation', () => {
  it('PENDING ⇒ activeCoach true; other statuses false', () => {
    const recs = build().sections.coaches!.records
    expect(recs).toHaveLength(16)
    expect(recs.filter(r => r.activeCoach)).toHaveLength(13) // PENDING
    expect(recs.filter(r => !r.activeCoach)).toHaveLength(3) // AWARDED
    for (const r of recs) {
      expect(r.activeCoach).toBe(r.status === 'PENDING')
    }
  })
})

describe('buildDistrictReports — triple-crown district scalar', () => {
  it('collapses to a single achiever count, no per-member rows', () => {
    const tc = build().sections.tripleCrown!
    expect(tc.summary.achieverCount).toBe(12)
    expect(tc.sources[0]!.reportType).toBe('triple-crown')
    expect(JSON.stringify(tc)).not.toContain('Name unavailable')
  })
})

describe('buildDistrictReports — remaining sections', () => {
  it('education aggregates to per-club/award raw activity counts (33 groups, 40 total)', () => {
    const recs = build().sections.educationAchievements!.records
    expect(recs).toHaveLength(33)
    expect(recs.reduce((s, r) => s + r.achievementCount, 0)).toBe(40)
  })

  it('education members: distinct members per club, provenanced to the education report (#1592)', () => {
    const sec = build().sections.educationMembers!
    expect(sec.sources[0]!.tableId).toBe(REPORT_GUIDS.education)
    expect(sec.records).toEqual([
      { club: '1009147', membersWithAward: 8 },
      { club: '1036983', membersWithAward: 8 },
      { club: '1099641', membersWithAward: 2 },
    ])
  })

  it('education members: OMITTED (not zeros) when the education table lacks the Member header (#1592)', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const noMember = `<table>
        <tr><th>Club</th><th>Division</th><th>Area</th><th>Award</th><th>Name</th><th>Location</th></tr>
        <tr><td>1234</td><td>A</td><td>1</td><td>PM1</td><td>Club 1234</td><td>Town</td></tr>
      </table>`
      const ds = build([{ tableId: REPORT_GUIDS.education, html: noMember }])
      // Raw activity still lands — only the member count is unavailable.
      expect(ds.sections.educationAchievements!.records).toHaveLength(1)
      expect(ds.sections.educationMembers).toBeUndefined()
      expect(DistrictReportsDatasetSchema.safeParse(ds).success).toBe(true)
    } finally {
      errorSpy.mockRestore()
    }
  })

  it('education members: an empty education body publishes an empty section (zero rows ⇒ zero members)', () => {
    const ds = build([{ tableId: REPORT_GUIDS.education, html: '' }])
    expect(ds.sections.educationMembers!.records).toEqual([])
  })

  it('dues renewal April + October are separate provenanced sections', () => {
    const ds = build()
    expect(ds.sections.aprilDuesRenewal!.records.length).toBeGreaterThan(0)
    expect(ds.sections.octoberDuesRenewal!.records.length).toBeGreaterThan(0)
    expect(ds.sections.aprilDuesRenewal!.sources[0]!.tableId).toBe(
      REPORT_GUIDS.aprilDues
    )
  })

  it('CSP, new clubs, prospective clubs land with the right counts', () => {
    const ds = build()
    expect(ds.sections.clubSuccessPlan!.records).toHaveLength(8)
    expect(ds.sections.newClubs!.records).toHaveLength(5)
    expect(ds.sections.prospectiveClubs!.records).toHaveLength(8)
  })

  it('omits a section whose report was not fetched', () => {
    const ds = build([
      { tableId: REPORT_GUIDS.coaches, html: readFixture('coaches.html') },
    ])
    expect(ds.sections.coaches).toBeDefined()
    expect(ds.sections.officerList).toBeUndefined()
    expect(ds.sections.tripleCrown).toBeUndefined()
  })
})

/**
 * No link or email in any place text of any section (#2097, #2069).
 *
 * D47 (prod snapshots/2026-10-15, read 2026-10-16): one club's Location is
 * only an email, in both dues reports and the education report. The recorded
 * D61 report HTML is given that shape, with the email replaced by
 * `redacted@example.invalid` and links by `example.invalid` placeholders.
 */
describe('buildDistrictReports — place text (#2097)', () => {
  const EMAIL = 'redacted@example.invalid'

  /** Replace the `from` cell with `to` in every row of `club`. */
  const placeIn = (html: string, club: string, from: string, to: string) =>
    html.replace(/<tr>([\s\S]*?)<\/tr>/g, (row, cells: string) =>
      cells.includes(`>${club}</td>`)
        ? row.split(`>${from}</td>`).join(`>${to}</td>`)
        : row
    )

  const linked = (): RawReport[] => [
    {
      tableId: REPORT_GUIDS.aprilDues,
      html: placeIn(
        readFixture('april-dues-renewal.html'),
        '1009147',
        'Ottawa',
        EMAIL
      ),
    },
    {
      tableId: REPORT_GUIDS.octoberDues,
      html: placeIn(
        readFixture('october-dues-renewal.html'),
        '1009147',
        'Ottawa',
        EMAIL
      ),
    },
    {
      tableId: REPORT_GUIDS.education,
      html: placeIn(
        readFixture('education-achievements.html'),
        '1009147',
        'Ottawa',
        EMAIL
      ),
    },
    {
      tableId: REPORT_GUIDS.newClubs,
      html: placeIn(
        readFixture('new-clubs.html'),
        '28678571',
        'Drummondville',
        'Drummondville https://example.invalid/redacted'
      ),
    },
    {
      tableId: REPORT_GUIDS.prospective,
      html: placeIn(
        readFixture('prospective-clubs.html'),
        '28678700',
        'Hawkesbury',
        'Zoom Link: bit.ly/REDACTED00'
      ),
    },
  ]

  /** Every record's location, across sections. */
  const locations = (ds: ReturnType<typeof build>): string[] =>
    Object.values(ds.sections).flatMap(body =>
      ((body as { records?: Array<{ location?: string }> }).records ?? [])
        .filter(r => 'location' in r)
        .map(r => r.location ?? '')
    )

  it('the fixture carries the email and links (precondition)', () => {
    const raw = linked()
      .map(r => r.html)
      .join('')
    expect(raw).toContain(EMAIL)
    expect(raw).toContain('example.invalid/redacted')
    expect(raw).toContain('bit.ly/REDACTED00')
  })

  it('publishes no email or link in any location', () => {
    const ds = build(linked())
    const all = locations(ds)
    expect(all.length).toBeGreaterThan(0)
    expect(all.filter(loc => containsLink(loc))).toEqual([])
    expect(JSON.stringify(ds)).not.toContain('example.invalid')
    expect(JSON.stringify(ds)).not.toContain('REDACTED00')
  })

  it("keeps the location key: a place that was only an email becomes ''", () => {
    const ds = build(linked())
    for (const key of [
      'aprilDuesRenewal',
      'octoberDuesRenewal',
      'educationAchievements',
    ] as const) {
      const hit = ds.sections[key]!.records.filter(r => r.club === '1009147')
      expect(hit.length).toBeGreaterThan(0)
      for (const r of hit) expect(r.location).toBe('')
    }
    expect(
      ds.sections.prospectiveClubs!.records.find(r => r.club === '28678700')!
        .location
    ).toBe('')
    expect(DistrictReportsDatasetSchema.safeParse(ds).success).toBe(true)
  })

  // #3460 — no place text is published at all, not even the words around
  // a link: clubs type a contact person there.
  it('publishes no words of a place either', () => {
    const ds = build(linked())
    expect(
      ds.sections.newClubs!.records.find(r => r.club === '28678571')!.location
    ).toBe('')
  })

  it("a link in one club's place changes no other club's record", () => {
    const other = (d: ReturnType<typeof build>) =>
      d.sections.aprilDuesRenewal!.records.filter(r => r.club !== '1009147')
    expect(other(build(linked()))).toEqual(other(build()))
  })
})
