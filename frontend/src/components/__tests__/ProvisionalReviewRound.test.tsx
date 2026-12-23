/* "provisional" (#3642): which meaning each place gives, and how the tooltips
   behave. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import React from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import type { DiffEvent } from '@taverns-red/shared-contracts'
import { ProvisionalWord } from '../DistinguishedCount'
import { ChangeGroup } from '../ChangeGroup'
import { AreaPerformanceTable } from '../AreaPerformanceTable'
import { DivisionAreaProgressSummary } from '../DivisionAreaProgressSummary'
import { getProvisionalTooltip } from '../../utils/provisionalDistinguished'
import { withRecognitionState } from '../../test-utils/areaFixture'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'

const phone = vi.hoisted(() => ({ value: false }))
vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => phone.value,
}))

afterEach(() => {
  cleanup()
  phone.value = false
})

const COUNT =
  'A provisional club is not fully Distinguished yet. It meets every requirement except the April renewals.'
const AREA_TEXT =
  'A provisional area is not confirmed, because a round of club visits is not finished yet.'

const tooltip = () => screen.getByRole('tooltip')

const visits = (completed: number) => ({
  completed,
  required: 8,
  percentage: completed * 10,
  meetsThreshold: completed >= 8,
})

/* Area: 6 of 5 needed confirmed clubs, second visit round still open, and 2
   clubs that lack only April renewals. */
const AREA = withRecognitionState(
  {
    areaId: 'A1',
    status: 'distinguished',
    clubBase: 10,
    paidClubs: 10,
    netGrowth: 0,
    distinguishedClubs: 6,
    provisionalDistinguishedClubs: 2,
    requiredDistinguishedClubs: 5,
    firstRoundVisits: visits(8),
    secondRoundVisits: visits(2),
    isQualified: true,
  },
  '2026-03-15'
)

async function expectHint(word: HTMLElement, text: string) {
  const user = userEvent.setup()
  await user.hover(word)
  expect(tooltip()).toHaveTextContent(text)
  await user.unhover(word)
  await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
}

describe('narratives on the progress summary', () => {
  const renderSummary = () =>
    render(
      <DivisionAreaProgressSummary
        snapshotDate="2026-03-15"
        divisions={[
          {
            divisionId: 'A',
            status: 'not-distinguished',
            clubBase: 10,
            paidClubs: 10,
            netGrowth: 0,
            distinguishedClubs: 6,
            provisionalDistinguishedClubs: 2,
            requiredDistinguishedClubs: 5,
            cspTracked: false,
            cspSubmittedCount: 0,
            clubsMissingCsp: [],
            areas: [AREA],
          },
        ]}
      />
    )

  /** The narrative's own words: not the badge, which is a whole label. */
  const inProse = (word: string) =>
    screen.getAllByText(word).filter(el => el.closest('p'))

  it('explains "+N provisional" as the club meaning', async () => {
    renderSummary()
    const words = inProse('provisional')
    expect(words).toHaveLength(2) // the division's and the area's
    for (const word of words) await expectHint(word, COUNT)
  })

  it('explains the area’s "Provisional" as the area meaning', async () => {
    renderSummary()
    const words = inProse('Provisional')
    expect(words.length).toBeGreaterThan(0)
    for (const word of words) await expectHint(word, AREA_TEXT)
  })

  it('explains the area badge, and its info button gives the meaning too', async () => {
    renderSummary()
    await expectHint(
      screen.getAllByText('Provisional').find(el => !el.closest('p'))!,
      AREA_TEXT
    )
    fireEvent.click(
      screen.getByRole('button', { name: /About .*recognition/i })
    )
    expect(tooltip()).toHaveTextContent(AREA_TEXT)
    expect(tooltip()).toHaveTextContent('Pending: 2nd-round visits due')
  })
})

describe('area tables', () => {
  const renderTable = () =>
    render(
      <MemoryRouter>
        <AreaPerformanceTable areas={[AREA]} />
      </MemoryRouter>
    )

  it('the desktop info button gives the meaning, not only the dates', () => {
    renderTable()
    fireEvent.click(
      screen.getByRole('button', { name: /About .*recognition/i })
    )
    expect(tooltip()).toHaveTextContent(AREA_TEXT)
  })

  it('the phone chip and its button both explain it', async () => {
    phone.value = true
    renderTable()
    fireEvent.click(
      screen.getByRole('button', { name: /About area A1 recognition/i })
    )
    expect(tooltip()).toHaveTextContent(AREA_TEXT)
    fireEvent.click(
      screen.getByRole('button', { name: /About area A1 recognition/i })
    )
    await expectHint(
      screen.getAllByText(/^(Provisional|prov\.)$/)[0]!,
      AREA_TEXT
    )
  })
})

describe('What Changed', () => {
  const event = (label: string): DiffEvent => ({
    category: 'area-status',
    clubId: '',
    clubName: '',
    divisionId: 'A',
    areaId: 'A1',
    entityName: 'Area A1',
    label,
    magnitude: 1,
  })
  const renderGroup = (label: string) =>
    render(
      <MemoryRouter>
        <ChangeGroup
          category="area-status"
          heading="Area status"
          events={[event(label)]}
          districtId="61"
          collapsed={false}
          onToggle={() => {}}
        />
      </MemoryRouter>
    )

  it('has one tappable note when an area line says Provisional', () => {
    renderGroup('Area A1 became Provisional Distinguished')
    fireEvent.click(screen.getByRole('button', { name: 'Provisional' }))
    expect(tooltip()).toHaveTextContent(AREA_TEXT)
  })

  it('has no note otherwise', () => {
    renderGroup('Area A1 became Confirmed Distinguished')
    expect(screen.queryByRole('button', { name: 'Provisional' })).toBeNull()
  })
})

describe('the April renewals facts on the hero chip', () => {
  const club = (over: Partial<ClubTrend>, goals = 5): ClubTrend => ({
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
    membershipBase: 20,
    aprilRenewals: 16,
    membershipTrend: [{ date: '2025-12-15', count: 22 }],
    dcpGoalsTrend: [{ date: '2025-12-15', goalsAchieved: goals }],
    ...over,
  })
  const facts = (over: Partial<ClubTrend>, goals?: number) =>
    getProvisionalTooltip(club(over, goals), '2025-2026')

  it('base 20 with 16 renewals', () => {
    expect(facts({})).toBe('April renewals: 16 of the 20 it needs.')
  })

  it('a small base needs only the growth figure', () => {
    expect(facts({ membershipBase: 14, aprilRenewals: 12 })).toBe(
      'April renewals: 12 of the 17 it needs.'
    )
  })

  it('names a lower level the April renewals already confirm', () => {
    expect(
      facts(
        {
          distinguishedLevel: 'Select',
          membershipBase: 14,
          aprilRenewals: 17,
          membershipTrend: [{ date: '2025-12-15', count: 19 }],
        },
        7
      )
    ).toBe(
      'April renewals: 17 of the 19 it needs. It is confirmed as Distinguished so far.'
    )
  })

  it('a level with no growth route needs the member minimum', () => {
    expect(
      facts(
        {
          distinguishedLevel: 'President',
          membershipBase: 14,
          aprilRenewals: 17,
        },
        9
      )
    ).toBe(
      'April renewals: 17 of the 20 it needs. It is confirmed as Distinguished so far.'
    )
    expect(
      facts(
        {
          distinguishedLevel: 'Smedley',
          membershipBase: 14,
          aprilRenewals: 10,
        },
        10
      )
    ).toBe('April renewals: 10 of the 25 it needs.')
  })
})

describe('tooltip behaviour', () => {
  const word = () => screen.getByText('provisional')

  it('opens nothing while a finger is down', async () => {
    render(<ProvisionalWord />)
    await userEvent
      .setup()
      .pointer({ keys: '[TouchA>]', target: screen.getByText('provisional') })
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('closes when the page scrolls', async () => {
    render(<ProvisionalWord />)
    await userEvent.setup().hover(word())
    fireEvent.scroll(window)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('stays while the pointer is on the panel, and closes after it leaves', async () => {
    const user = userEvent.setup()
    const onRow = vi.fn()
    render(
      <div onClick={onRow}>
        <ProvisionalWord />
      </div>
    )
    await user.hover(word())
    await user.hover(tooltip())
    await act(() => new Promise(r => setTimeout(r, 300)))
    expect(tooltip()).toBeInTheDocument()
    // The panel is outside the row on screen, so it must be in events too.
    await user.click(tooltip())
    expect(onRow).not.toHaveBeenCalled()
    await user.unhover(tooltip())
    await waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull())
  })

  it('shows one tooltip at a time', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <>
        <p data-testid="tip">
          <ProvisionalWord tip word="Provisional" />
        </p>
        <p>
          <ProvisionalWord />
        </p>
      </>
    )
    await user.click(screen.getByRole('button', { name: 'Provisional' }))
    fireEvent.pointerOver(within(container).getByText('provisional'), {
      pointerType: 'mouse',
    })
    expect(screen.getAllByRole('tooltip')).toHaveLength(1)
    expect(screen.getByTestId('tip')).not.toContainElement(tooltip())
  })

  it('gives every panel the sans font, whatever holds the word', () => {
    const css = readFileSync(
      join(__dirname, '../../styles/components/tooltip.css'),
      'utf8'
    )
    const panel = /\n {2}\.tooltip-panel \{([^}]*)\}/.exec(css)![1]!
    for (const rule of [
      'font-family: var(--sans)',
      'font-style: normal',
      'font-weight: 400',
      'font-size: 0.875rem',
      'letter-spacing: normal',
      'text-transform: none',
    ]) {
      expect(panel).toContain(`${rule};`)
    }
  })
})
