/**
 * #3460 — Find-a-Club's free-text Location (snapshot `clubs[].location`,
 * analytics `allClubs[].location`) and the reports sidecar's `location`
 * (dues renewal, education achievements, new and prospective clubs) are
 * text the club typed. Clubs write a contact person there ("ask <name>"),
 * so no surface may show it. Each surface below gets every `location` in
 * its input set to a name cue and must render no trace of it, in text or
 * in attributes. The club page has the same check in
 * `pages/__tests__/ClubDetailPage.test.tsx` (R22: no page mounts here).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import '@testing-library/jest-dom'
import type {
  DistrictReportsDataset,
  ProspectiveClub,
} from '@taverns-red/shared-contracts'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'
import growthRecorded from '../../__tests__/fixtures/d61-growth-reports.recorded.json'
import prospectiveRecorded from '../../__tests__/fixtures/prospective-club-page.recorded.json'
import educationRecorded from '../../__tests__/fixtures/d61-education-reports.recorded.json'
import educationClubs from '../../__tests__/fixtures/d61-education-clubs.recorded.json'
import { buildClubGrowthFunnel } from '../../utils/clubGrowthFunnel'
import { buildProspectiveClubPage } from '../../utils/prospectiveClubPage'
import {
  buildDistrictEducation,
  type EducationClub,
} from '../../utils/districtEducation'
import { MapClubSummary } from '../map/MapClubSummary'
import { ClubGrowthFunnelView } from '../ClubGrowthFunnelView'
import { ProspectiveClubView } from '../ProspectiveClubView'
import { DistrictEducationView } from '../DistrictEducationView'

// The awards timeline section (#2592) fetches on its own; not under test.
vi.mock('../../hooks/useEducationTimeline', () => ({
  useEducationTimeline: () => ({
    timeline: null,
    isLoading: false,
    listed: true,
  }),
}))

/** A fictional name cue of the kind clubs type into Location. */
const NAME_CUE = 'ask Jane Example'

/** A deep copy of `value` with every `location` string set to NAME_CUE. */
function withNameInLocation<T>(value: T): T {
  return JSON.parse(JSON.stringify(value), (key, v: unknown) =>
    key === 'location' && typeof v === 'string' ? NAME_CUE : v
  ) as T
}

/** Fails when the cue reaches the page as text or in any attribute. */
function expectNoNameCue(container: HTMLElement) {
  expect(container.innerHTML).not.toContain('Jane Example')
}

function stubMatchMedia() {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))
  )
}

beforeEach(stubMatchMedia)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('free-text Location never renders (#3460)', () => {
  it('the fixtures under test carry a location for the cue to replace', () => {
    // Guards the guard: if the recorded fixtures lost their `location`
    // values, the checks below would pass without testing anything.
    for (const fixture of [
      growthRecorded.cdn_2026_10_11,
      prospectiveRecorded.d84_reports,
      educationRecorded,
    ]) {
      expect(JSON.stringify(withNameInLocation(fixture))).toContain(NAME_CUE)
    }
  })

  it('map pin summary: shows the club, not its Location text', () => {
    const club = {
      clubId: '1234',
      clubName: 'Limestone City Club',
      divisionId: 'A',
      divisionName: 'Division A',
      areaId: '01',
      areaName: 'Area 01',
      membershipTrend: [{ date: '2026-10-11', count: 20 }],
      dcpGoalsTrend: [{ date: '2026-10-11', goalsAchieved: 3 }],
      currentStatus: 'thriving',
      riskFactors: [],
      distinguishedLevel: 'NotDistinguished',
      address: { street: '1 Main St', city: 'Kingston', region: 'ON' },
      meetingDay: 'Tuesday',
      meetingTime: '7:00 pm',
      allowsVirtualAttendance: true,
      coordinates: { lat: 44.23, lng: -76.48 },
      location: NAME_CUE,
    } as ClubTrend
    const { container, getByRole } = render(
      <MemoryRouter>
        <MapClubSummary clubs={[club]} districtId="61" />
      </MemoryRouter>
    )
    expect(
      getByRole('heading', { name: 'Limestone City Club' })
    ).toBeInTheDocument()
    expectNoNameCue(container)
  })

  it('Club Growth funnel: report locations stay off the page', () => {
    const reports = withNameInLocation(
      growthRecorded.cdn_2026_10_11 as unknown as DistrictReportsDataset
    )
    const funnel = buildClubGrowthFunnel({
      districtId: '61',
      reports,
      counts: { chartered: 0, suspended: 2 },
      programYear: { startDate: '2026-07-01', endDate: '2027-06-30' },
      asOfDate: '2026-10-11',
    })
    const { container } = render(
      <MemoryRouter>
        <ClubGrowthFunnelView funnel={funnel} asOfDate="2026-10-11" />
      </MemoryRouter>
    )
    expectNoNameCue(container)
  })

  it('prospective club page: the report location stays off the page', () => {
    const reports = withNameInLocation(
      prospectiveRecorded.d84_reports as unknown as DistrictReportsDataset
    )
    const model = buildProspectiveClubPage({
      districtId: '84',
      clubId: '28679702',
      reports,
      findAClub: withNameInLocation(
        prospectiveRecorded.d84_findAClub as unknown as ProspectiveClub[]
      ),
      clubPageIds: new Set<string>(),
      asOfDate: prospectiveRecorded.snapshotDate,
    })
    const { container, getByRole } = render(
      <MemoryRouter>
        <ProspectiveClubView
          model={model}
          districtId="84"
          asOfDate={prospectiveRecorded.snapshotDate}
          growthQuery=""
        />
      </MemoryRouter>
    )
    expect(getByRole('heading', { level: 2 })).toBeInTheDocument()
    expectNoNameCue(container)
  })

  it('district Education page: achievement locations stay off the page', () => {
    const education = buildDistrictEducation({
      reports: withNameInLocation(
        educationRecorded as unknown as DistrictReportsDataset
      ),
      programYear: '2026-2027',
      clubs: (educationClubs as { clubs: EducationClub[] }).clubs,
    })
    const { container } = render(
      <MemoryRouter initialEntries={['/district/61/education']}>
        <DistrictEducationView
          education={education}
          snapshotDate="2026-10-13"
          isPriorProgramYear={false}
          programYear="2026-2027"
          districtId="61"
        />
      </MemoryRouter>
    )
    expectNoNameCue(container)
  })
})
