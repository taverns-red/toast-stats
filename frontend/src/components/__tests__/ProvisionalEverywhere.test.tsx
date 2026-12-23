/* Every place a reader sees "provisional" explains it (#3642). One-off places
   get a focusable, tappable tooltip; repeated rows get a hover-only one, with
   no tab stop or tap target. */
import React from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { DiffEvent } from '@taverns-red/shared-contracts'
import { PROVISIONAL_TOOLTIP, ProvisionalWord } from '../DistinguishedCount'
import { ClubHeroStatusChips } from '../clubs/ClubHeroStatusChips'
import { DCPProjectionCard } from '../clubs/DCPProjectionCard'
import { HealthLegend } from '../dataTable/cells/HealthLegend'
import { TierCell } from '../dataTable/cells/TierCell'
import { ClubMiniList } from '../ClubMiniList'
import { ChangeGroup } from '../ChangeGroup'
import { AreaPerformanceTable } from '../AreaPerformanceTable'
import { calculateClubProjection } from '../../utils/dcpProjections'
import { getProvisionalTooltip } from '../../utils/provisionalDistinguished'
import { withRecognitionState } from '../../test-utils/areaFixture'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'

afterEach(() => cleanup())

const CLUB: ClubTrend = {
  clubId: 'c1',
  clubName: 'Limestone City Club',
  divisionId: 'A',
  divisionName: 'Division A',
  areaId: '01',
  areaName: 'Area 01',
  distinguishedLevel: 'Distinguished',
  isProvisionallyDistinguished: true,
  currentStatus: 'thriving',
  riskFactors: [],
  membershipBase: 18,
  aprilRenewals: 5,
  membershipTrend: [{ date: '2025-12-15', count: 22 }],
  dcpGoalsTrend: [{ date: '2025-12-15', goalsAchieved: 5 }],
}

const tooltip = () => screen.getByRole('tooltip')

/** Focus, tap and Escape on every focusable "provisional" in the document. */
async function expectTapAndFocus(name: string, count = 1) {
  const user = userEvent.setup()
  const terms = screen.getAllByRole('button', { name })
  expect(terms).toHaveLength(count)
  for (const term of terms) {
    fireEvent.focus(term)
    expect(tooltip()).toHaveTextContent(PROVISIONAL_TOOLTIP)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.blur(term)
    fireEvent.click(term)
    expect(tooltip()).toHaveTextContent(PROVISIONAL_TOOLTIP)
    fireEvent.click(term)
    expect(screen.queryByRole('tooltip')).toBeNull()
  }
}

/** Hover opens the styled tooltip; no button, tab stop or native title. */
async function expectHoverOnly(word: HTMLElement) {
  const user = userEvent.setup()
  expect(word.closest('[title]')).toBeNull()
  expect(word.closest('button')).toBeNull()
  expect(word).not.toHaveAttribute('tabindex')
  expect(word).toHaveClass('underline', 'decoration-dotted')
  expect(screen.queryByRole('tooltip')).toBeNull()
  await user.hover(word)
  expect(tooltip()).toHaveTextContent(PROVISIONAL_TOOLTIP)
  await user.unhover(word)
  expect(screen.queryByRole('tooltip')).toBeNull()
}

describe('one-off places: hover, focus and tap', () => {
  it('club hero chip, with this club’s facts after the base text', async () => {
    const facts = getProvisionalTooltip(CLUB, '2025-2026')
    render(
      <ClubHeroStatusChips
        distinguishedLevel="Distinguished"
        provisionalFacts={facts}
      />
    )
    const chip = screen.getByText(/Distinguished/).closest('.club-hero__chip')!
    expect(chip).toHaveTextContent('Distinguished (provisional)')
    expect(chip).not.toHaveAttribute('title')
    await expectTapAndFocus('provisional')
    fireEvent.click(screen.getByRole('button', { name: 'provisional' }))
    expect(tooltip().textContent).toBe(`${PROVISIONAL_TOOLTIP} ${facts}`)
  })

  it('writes the club’s facts in plain sentences', () => {
    expect(getProvisionalTooltip(CLUB, '2025-2026')).toBe(
      'To confirm Distinguished, it needs 20 members, or 3 more than its membership base, counting April renewals only. April renewals recorded so far: 5. On those alone, it has no Distinguished status.'
    )
  })

  it('DCP Status, under the current level and in the gap row', async () => {
    const { container } = render(
      <DCPProjectionCard
        projection={calculateClubProjection(CLUB, '2025-2026')}
        healthStatus="thriving"
        programYear="2025-2026"
        isProvisional
        confirmedLevel="NotDistinguished"
      />
    )
    expect(container.querySelector('.gap-row--provisional')).toHaveTextContent(
      '⚠ Provisional'
    )
    await expectTapAndFocus('Provisional', 2)
  })

  it('the legend line above the clubs table, which stays visible', async () => {
    render(<HealthLegend />)
    expect(screen.getByTestId('health-legend')).toHaveTextContent(
      'Provisional: meets every requirement except the April renewals.'
    )
    await expectTapAndFocus('Provisional')
  })
})

describe('repeated rows: hover only', () => {
  it('Tier column: hover, a screen-reader note, and the row still clicks', async () => {
    const onRow = vi.fn()
    render(
      <table>
        <tbody>
          <tr onClick={onRow}>
            <td>
              <TierCell level="Select" provisional />
            </td>
          </tr>
        </tbody>
      </table>
    )
    const word = screen.getByText('provisional')
    expect(screen.queryByRole('button')).toBeNull()
    expect(word.closest('td')).toHaveTextContent(
      'meets everything except the April renewals'
    )
    await expectHoverOnly(word)
    await userEvent.setup().click(word)
    expect(onRow).toHaveBeenCalledTimes(1)
  })

  it('opens nothing on a touch', async () => {
    const user = userEvent.setup()
    render(<ProvisionalWord />)
    await user.pointer({
      keys: '[TouchA]',
      target: screen.getByText('provisional'),
    })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('draws the tooltip outside the row, so a scrolling table cannot clip it', async () => {
    const { container } = render(<ProvisionalWord />)
    await userEvent.setup().hover(screen.getByText('provisional'))
    expect(container).not.toContainElement(tooltip())
    expect(tooltip()).toHaveClass('fixed', 'pointer-events-none')
  })

  it('closes on Escape', async () => {
    const user = userEvent.setup()
    render(<ProvisionalWord />)
    await user.hover(screen.getByText('provisional'))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('phone club list on the Division and Area pages', async () => {
    render(
      <MemoryRouter>
        <ClubMiniList clubs={[CLUB]} clubTo={() => '/district/61/club/c1'} />
      </MemoryRouter>
    )
    await expectHoverOnly(screen.getByText('provisional'))
  })
})

describe('areas: provisional means a visit round is still open', () => {
  const visits = (completed: number) => ({
    completed,
    required: 8,
    percentage: completed * 10,
    meetsThreshold: completed >= 8,
  })
  const AREA = withRecognitionState(
    {
      areaId: 'A1',
      status: 'distinguished',
      clubBase: 10,
      paidClubs: 10,
      netGrowth: 0,
      distinguishedClubs: 6,
      requiredDistinguishedClubs: 5,
      firstRoundVisits: visits(8),
      secondRoundVisits: visits(2),
      isQualified: true,
    },
    '2026-03-15'
  )

  const expectAreaHint = async (word: HTMLElement) => {
    await userEvent.setup().hover(word)
    expect(tooltip()).toHaveTextContent(
      'A provisional area is not confirmed yet.'
    )
    expect(tooltip()).toHaveTextContent('Pending: 2nd-round visits due')
    expect(tooltip()).not.toHaveTextContent('renewals')
  }

  it('the area table badge', async () => {
    render(
      <MemoryRouter>
        <AreaPerformanceTable areas={[AREA]} />
      </MemoryRouter>
    )
    await expectAreaHint(screen.getByText('Provisional'))
  })

  it('a What Changed line', async () => {
    const event: DiffEvent = {
      category: 'area-status',
      clubId: '',
      clubName: '',
      divisionId: 'A',
      areaId: 'A1',
      entityName: 'Area A1',
      label: 'Area A1 became Provisional Distinguished',
      magnitude: 1,
    }
    render(
      <MemoryRouter>
        <ChangeGroup
          category="area-status"
          heading="Area status"
          events={[event]}
          districtId="61"
          collapsed={false}
          onToggle={() => {}}
        />
      </MemoryRouter>
    )
    await userEvent.setup().hover(screen.getByText('Provisional'))
    expect(tooltip()).toHaveTextContent(
      'A provisional area is not confirmed yet.'
    )
  })
})
