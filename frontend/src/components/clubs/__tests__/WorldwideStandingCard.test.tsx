import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type {
  GlobalClubRace,
  GlobalClubRaceReached,
} from '@taverns-red/shared-contracts'
import { WorldwideStandingCard } from '../WorldwideStandingCard'

/**
 * #1556 — the club page's "Worldwide standing" card. Every club gets a
 * cohort percentile (private, band-based, "top X %"); a RANK appears only
 * for a club that has reached a tier, with the reach window and a deep link
 * into that tier's race. A club that has not reached is never numbered.
 */

const hist = (...pairs: Array<[number, number]>): number[] => {
  const h = Array.from({ length: 11 }, () => 0)
  for (const [goals, n] of pairs) h[goals] = n
  return h
}

const RACE: GlobalClubRace = {
  _format: { version: '1.0.0', type: 'global-club-race' },
  date: '2026-09-11',
  programYear: '2026-2027',
  generatedAt: '2026-09-11T10:00:00.000Z',
  scope: {
    districts: { total: 1, numbered: 1, includesUndistricted: false },
    clubsScanned: 100,
    excludedDistricts: [],
    missingDistricts: [],
    reachedAbsentToday: 0,
    officialWithoutDerived: 0,
  },
  ruleset: {
    programYear: '2026-2027',
    cspRequired: true,
    smedleyAvailable: true,
    membershipBasis: 'confirmed-renewals',
    officialRecognitionFrom: '2027-04-01',
    tiers: [],
  },
  observation: {
    firstObservedDate: '2026-07-26',
    previousSnapshotDate: '2026-09-10',
    observedDates: 3,
    resolution: 'daily',
  },
  timeline: [],
  distribution: {
    goalsMet: hist([0, 50], [3, 30], [5, 15], [8, 5]),
    membership: { lt12: 40, from12to19: 30, from20to24: 20, ge25: 10 },
    byTierRequirementsMet: {
      none: 80,
      Distinguished: 15,
      Select: 5,
      President: 0,
      Smedley: 0,
    },
    byOfficialCode: { none: 100, D: 0, S: 0, P: 0, M: 0 },
    cohorts: {
      lt12: hist([0, 35], [3, 5]),
      from12to19: hist([0, 15], [3, 15]),
      from20to24: hist([3, 10], [5, 8], [8, 2]),
      ge25: hist([3, 0], [5, 7], [8, 3]),
    },
  },
  reached: [],
  byDistrict: [],
}

const REACHED: GlobalClubRaceReached = {
  clubId: '3045',
  clubName: 'Limestone City Club',
  districtId: '61',
  current: null,
  tiers: {
    Distinguished: {
      reachedOn: '2026-08-12',
      observedAfter: '2026-08-11',
      rank: 37,
    },
    Select: { reachedOn: '2026-09-04', observedAfter: '2026-08-31', rank: 4 },
  },
  official: null,
}

const renderCard = (
  props: Partial<React.ComponentProps<typeof WorldwideStandingCard>> = {}
) =>
  render(
    <MemoryRouter>
      <WorldwideStandingCard
        race={RACE}
        clubId="3045"
        goalsMet={5}
        members={22}
        reached={null}
        {...props}
      />
    </MemoryRouter>
  )

describe('WorldwideStandingCard (#1556)', () => {
  it('shows the cohort percentile for any club, as "top X %"', () => {
    renderCard()
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent('Top 20% of clubs worldwide by goals met')
    expect(card).toHaveTextContent('top 50% among clubs with 20–24 members')
    expect(card).not.toHaveTextContent(/th club in the world/)
  })

  it('says "Ahead of N%" below the median, never "Top 100%" (#2655)', () => {
    const race: GlobalClubRace = {
      ...RACE,
      distribution: {
        ...RACE.distribution,
        goalsMet: hist([0, 20], [1, 60], [5, 20]),
        cohorts: {
          ...RACE.distribution.cohorts,
          from20to24: hist([0, 10], [1, 30], [5, 10]),
        },
      },
    }
    renderCard({ race, goalsMet: 1 })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent(
      'Ahead of 20% of clubs worldwide by goals met'
    )
    expect(card).toHaveTextContent(
      'ahead of 20% among clubs with 20–24 members'
    )
    expect(card).not.toHaveTextContent(/Top 80%/)
    expect(card).not.toHaveTextContent(/Top 100%/)
  })

  it('never says "Ahead of 0%": a club with no goals reads neutrally (#2655)', () => {
    renderCard({ goalsMet: 0 })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent(
      'No goals met yet, like 50% of clubs worldwide'
    )
    expect(card).toHaveTextContent('like 5% among clubs with 20–24 members')
    expect(card).not.toHaveTextContent(/Ahead of 0%/i)
    expect(card).not.toHaveTextContent(/Top 100%/)
  })

  it('reads a tie at the bottom as a tie, not "Ahead of 0%" (#2655)', () => {
    const race: GlobalClubRace = {
      ...RACE,
      distribution: {
        ...RACE.distribution,
        goalsMet: hist([2, 40], [5, 60]),
        cohorts: {
          ...RACE.distribution.cohorts,
          from20to24: hist([2, 4], [5, 6]),
        },
      },
    }
    renderCard({ race, goalsMet: 2 })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent('2 goals met, like 40% of clubs worldwide')
    expect(card).not.toHaveTextContent(/Ahead of 0%/i)
  })

  it('keeps "Top X%" at or above the median', () => {
    renderCard({ goalsMet: 3 })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent('Top 50% of clubs worldwide by goals met')
    expect(card).not.toHaveTextContent(/Ahead of/)
  })

  it('writes the comparison date as a date, not ISO (#2655)', () => {
    renderCard()
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent('on Sep 11, 2026')
    expect(card).not.toHaveTextContent('2026-09-11')
  })

  it('shows the highest reached tier, its rank, window and a deep link', () => {
    renderCard({ reached: REACHED, goalsMet: 7 })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent(
      '4th club in the world to reach Select Distinguished (between 31 Aug and 4 Sep)'
    )
    expect(
      screen.getByRole('link', { name: /See the Select Distinguished race/ })
    ).toHaveAttribute('href', '/clubs/race/select?highlight=3045')
  })

  it('never shows a rank for a club that has not reached', () => {
    renderCard()
    expect(screen.queryByText(/club in the world/)).toBeNull()
    expect(
      screen.getByRole('link', { name: /Clubs worldwide/ })
    ).toHaveAttribute('href', '/clubs')
  })

  // #3448 — the slot holds the card's box while the read is pending, so a
  // missing file or a failed read keeps the box and says so (no collapse).
  it('says no comparison is available when the race is not', () => {
    renderCard({ race: null })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card).toHaveTextContent(
      'No worldwide comparison is available for this date.'
    )
    expect(card).not.toHaveTextContent(/Compared against/)
  })

  // #3517: the pending shell held the tier line's box, so a missing or failed
  // file must keep it too, or the card shrinks by the line.
  it('keeps the reserved tier-line slot when the race is not available', () => {
    renderCard({ race: null, reserveReachedLine: true })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    const slots = card.querySelectorAll('.worldwide-standing__reached')
    expect(slots).toHaveLength(1)
    expect(slots[0]).toBeEmptyDOMElement()
    expect(slots[0]).toHaveAttribute('aria-hidden', 'true')
  })

  it('adds no slot when the race is not available and none is reserved', () => {
    renderCard({ race: null })
    const card = screen.getByRole('region', { name: 'Worldwide standing' })
    expect(card.querySelector('.worldwide-standing__reached')).toBeNull()
  })
})
