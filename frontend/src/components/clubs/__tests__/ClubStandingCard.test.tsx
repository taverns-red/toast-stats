import React from 'react'
import { describe, it, expect } from 'vitest'
import { render as rtlRender, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { GlobalClubRaceDistribution } from '@taverns-red/shared-contracts'
import { ClubStandingCard } from '../ClubStandingCard'
import type { LocalStanding } from '../../../utils/clubStanding'

/* #3448 — the club page's standing card: Area, Division, District and
   worldwide on membership kept, net growth and Level awards. A real table,
   so the scope and the measure are read out with every figure. */

const STANDING: LocalStanding = {
  club: { membershipKept: 95, netGrowth: -1, levelAwards: 12, members: 1234 },
  areaLabel: 'Area 31',
  divisionLabel: 'Division C',
  area: {
    membershipKept: { rank: 2, of: 4, tied: false },
    netGrowth: { rank: 1, of: 4, tied: true },
    levelAwards: { rank: 3, of: 4, tied: false },
    members: { rank: 2, of: 5, tied: false },
  },
  division: {
    membershipKept: { rank: 5, of: 18, tied: false },
    netGrowth: { rank: 7, of: 18, tied: false },
    levelAwards: { rank: 9, of: 17, tied: false },
    members: { rank: 6, of: 18, tied: false },
  },
  district: {
    membershipKept: { rank: 30, of: 160, tied: false },
    netGrowth: { rank: 41, of: 162, tied: true },
    levelAwards: { rank: 50, of: 158, tied: false },
    members: { rank: 33, of: 161, tied: true },
  },
}

const DISTRIBUTION = {
  membershipKeptPercent: {
    values: [50, 80, 95, 110],
    counts: [40, 40, 15, 5],
    withoutValue: 3,
  },
  netGrowth: {
    values: [-5, -1, 0, 4],
    counts: [20, 30, 30, 20],
    withoutValue: 0,
  },
  levelAwards: {
    values: [0, 5, 12, 20],
    counts: [50, 30, 15, 5],
    withoutValue: 9,
  },
  members: {
    values: [8, 50, 1234, 2000],
    counts: [60, 30, 8, 2],
    withoutValue: 4,
  },
} as unknown as GlobalClubRaceDistribution

// The footnote links to the Methodology section, so the card needs a router.
const render = (ui: React.ReactElement) =>
  rtlRender(<MemoryRouter>{ui}</MemoryRouter>)

/* The card renders the wide table and, for phones under 480px, one stacked
   table per measure; CSS shows one or the other. These helpers read the
   wide table unless a test says otherwise. */
const wideTable = (): HTMLElement =>
  document.querySelector('.club-standing__table') as HTMLElement

const row = (name: string): HTMLElement =>
  within(wideTable())
    .getByRole('rowheader', { name })
    .closest('tr') as HTMLElement

const stack = (caption: string): HTMLElement =>
  screen.getByRole('table', { name: caption })

const stackRow = (caption: string, name: string): HTMLElement =>
  within(stack(caption))
    .getByRole('rowheader', { name })
    .closest('tr') as HTMLElement

describe('ClubStandingCard (#3448)', () => {
  it('is a labelled region with a table of scopes by measure', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={DISTRIBUTION}
        worldStatus="ready"
      />
    )
    const card = screen.getByRole('region', { name: 'Where this club stands' })
    const table = wideTable()
    expect(card).toContainElement(table)
    const headers = within(table)
      .getAllByRole('columnheader')
      .map(h => h.textContent)
    expect(headers).toEqual([
      'Club or group',
      'Membership kept',
      'Net growth',
      'Level awards',
      'Members',
    ])
    // Review of #3513: the first header is for screen readers only; on
    // screen it sat oddly above "This club".
    const first = within(table).getAllByRole('columnheader')[0]!
    expect(first.querySelector('.sr-only')).toHaveTextContent('Club or group')
    // Review of #3514: nothing in the card scrolls sideways any more
    // (narrow phones get the stacked tables), so it holds no extra tab stop.
    expect(card.querySelectorAll('[tabindex]')).toHaveLength(0)
    expect(row('This club')).toHaveTextContent(/95%\s*−1\s*121,234/)
    expect(row('Area 31')).toHaveTextContent(
      /2nd of 4\s*Tied 1st of 4\s*3rd of 4\s*2nd of 5/
    )
    expect(row('District 61')).toHaveTextContent('Tied 33rd of 161')
    expect(row('Division C')).toHaveTextContent('5th of 18')
    expect(row('District 61')).toHaveTextContent('Tied 41st of 162')
  })

  it('shows the worldwide row from the spreads', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={DISTRIBUTION}
        worldStatus="ready"
      />
    )
    // Kept 95: 20 of 100 at or above. Net −1: 80 of 100. Levels 12: 20 of 100.
    // Members 1,234: 10 of 100 at or above.
    expect(row('Worldwide')).toHaveTextContent(
      /Top 20%\s*Ahead of 20%\s*Top 20%\s*Top 10%/
    )
  })

  it('says "Not available" for Members only when the file has no members spread', () => {
    const { members: _members, ...older } = DISTRIBUTION as unknown as Record<
      string,
      unknown
    >
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={older as unknown as GlobalClubRaceDistribution}
        worldStatus="ready"
      />
    )
    expect(row('Worldwide')).toHaveTextContent(
      /Top 20%\s*Ahead of 20%\s*Top 20%\s*Not available/
    )
  })

  it('keeps the other rows and says so plainly when the date has no spreads', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={
          {} as unknown as GlobalClubRaceDistribution /* an older file */
        }
        worldStatus="ready"
      />
    )
    expect(row('Worldwide')).toHaveTextContent('Not available for this date')
    expect(row('Worldwide')).not.toHaveTextContent('0')
    expect(row('Area 31')).toHaveTextContent('2nd of 4')
    expect(row('District 61')).toHaveTextContent('30th of 160')
  })

  it('says the same when there is no worldwide file for the date', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={null}
        worldStatus="unavailable"
      />
    )
    expect(row('Worldwide')).toHaveTextContent('Not available for this date')
    expect(row('Division C')).toHaveTextContent('5th of 18')
  })

  it('holds the worldwide row while it loads', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={null}
        worldStatus="loading"
      />
    )
    expect(row('Worldwide')).toHaveTextContent('Loading')
  })

  it('shows "Not available" for a measure the club has no figure for, never 0', () => {
    const newClub: LocalStanding = {
      ...STANDING,
      club: {
        membershipKept: null,
        netGrowth: 9,
        levelAwards: null,
        members: null,
      },
      area: {
        ...STANDING.area,
        membershipKept: null,
        levelAwards: null,
        members: null,
      },
      division: {
        ...STANDING.division,
        membershipKept: null,
        levelAwards: null,
        members: null,
      },
      district: {
        ...STANDING.district,
        membershipKept: null,
        levelAwards: null,
        members: null,
      },
    }
    render(
      <ClubStandingCard
        standing={newClub}
        districtLabel="District 61"
        distribution={DISTRIBUTION}
        worldStatus="ready"
      />
    )
    for (const name of [
      'This club',
      'Area 31',
      'Division C',
      'District 61',
      'Worldwide',
    ]) {
      const cells = within(row(name)).getAllByRole('cell')
      expect(cells[0]).toHaveTextContent('Not available')
      expect(cells[2]).toHaveTextContent('Not available')
      expect(cells[3]).toHaveTextContent('Not available')
    }
    expect(row('This club')).not.toHaveTextContent('0%')
  })

  it('says what Members counts in the note', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={DISTRIBUTION}
        worldStatus="ready"
      />
    )
    const card = screen.getByRole('region', { name: 'Where this club stands' })
    expect(card).toHaveTextContent(
      /Members is the number of active members the club had on this date/i
    )
  })

  it('links its note to the Methodology section that explains each figure', () => {
    render(
      <ClubStandingCard
        standing={STANDING}
        districtLabel="District 61"
        distribution={DISTRIBUTION}
        worldStatus="ready"
      />
    )
    const card = screen.getByRole('region', { name: 'Where this club stands' })
    expect(
      within(card).getByRole('link', { name: /how we work these out/i })
    ).toHaveAttribute('href', '/methodology#club-standing')
  })

  describe('stacked for narrow phones (review of #3514)', () => {
    it('has one table per measure, named by its caption, with every scope as a row', () => {
      render(
        <ClubStandingCard
          standing={STANDING}
          districtLabel="District 61"
          distribution={DISTRIBUTION}
          worldStatus="ready"
        />
      )
      for (const caption of [
        'Membership kept',
        'Net growth',
        'Level awards',
        'Members',
      ]) {
        const names = within(stack(caption))
          .getAllByRole('rowheader')
          .map(h => h.textContent)
        expect(names).toEqual([
          'This club',
          'Area 31',
          'Division C',
          'District 61',
          'Worldwide',
        ])
      }
      expect(stackRow('Membership kept', 'This club')).toHaveTextContent('95%')
      expect(stackRow('Net growth', 'This club')).toHaveTextContent('−1')
      expect(stackRow('Level awards', 'This club')).toHaveTextContent('12')
      expect(stackRow('Members', 'This club')).toHaveTextContent('1,234')
      expect(stackRow('Members', 'Area 31')).toHaveTextContent('2nd of 5')
      expect(stackRow('Members', 'District 61')).toHaveTextContent(
        'Tied 33rd of 161'
      )
      expect(stackRow('Members', 'Worldwide')).toHaveTextContent('Top 10%')
      expect(stackRow('Net growth', 'Area 31')).toHaveTextContent(
        'Tied 1st of 4'
      )
      expect(stackRow('Level awards', 'District 61')).toHaveTextContent(
        '50th of 158'
      )
      expect(stackRow('Membership kept', 'Worldwide')).toHaveTextContent(
        'Top 20%'
      )
      expect(stackRow('Net growth', 'Worldwide')).toHaveTextContent(
        'Ahead of 20%'
      )
    })

    it('puts the worldwide note in each stack while loading and when missing', () => {
      const { unmount } = render(
        <ClubStandingCard
          standing={STANDING}
          districtLabel="District 61"
          distribution={null}
          worldStatus="loading"
        />
      )
      for (const caption of [
        'Membership kept',
        'Net growth',
        'Level awards',
        'Members',
      ]) {
        expect(stackRow(caption, 'Worldwide')).toHaveTextContent('Loading')
      }
      unmount()
      render(
        <ClubStandingCard
          standing={STANDING}
          districtLabel="District 61"
          distribution={null}
          worldStatus="unavailable"
        />
      )
      for (const caption of [
        'Membership kept',
        'Net growth',
        'Level awards',
        'Members',
      ]) {
        expect(stackRow(caption, 'Worldwide')).toHaveTextContent(
          'Not available for this date'
        )
      }
    })
  })
})
