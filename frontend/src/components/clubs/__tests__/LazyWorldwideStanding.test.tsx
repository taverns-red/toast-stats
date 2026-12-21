/* The worldwide standing slot holds its space while the read is pending
   (#3448, review of #3514). The card mounts when global-club-race.json
   lands, below the standing card and above "More about this club" and the
   mini-map. Without a reserved slot its arrival pushed them down (0.031 CLS
   at 375px, the mini-map 146px down at 768px). jsdom cannot measure, so
   club-standing-card.smoke.ts checks the heights; this checks the states. */

import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import type { GlobalClubRace } from '@taverns-red/shared-contracts'
import { LazyWorldwideStanding } from '../LazyWorldwideStanding'
import { useGlobalClubRace } from '../../../hooks/useGlobalClubRace'

vi.mock('../../../hooks/useGlobalClubRace', () => ({
  useGlobalClubRace: vi.fn(),
}))

vi.mock('../../../hooks/useNearViewportOrPrint', () => ({
  useNearViewportOrPrint: () => true,
}))

const RACE = {
  date: '2026-09-11',
  scope: { clubsScanned: 100 },
  distribution: {
    goalsMet: [50, 0, 0, 30, 0, 15, 0, 0, 5, 0, 0],
    cohorts: {
      lt12: [35, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0],
      from12to19: [15, 0, 0, 15, 0, 0, 0, 0, 0, 0, 0],
      from20to24: [0, 0, 0, 10, 0, 8, 0, 0, 2, 0, 0],
      ge25: [0, 0, 0, 0, 0, 7, 0, 0, 3, 0, 0],
    },
  },
  reached: [],
} as unknown as GlobalClubRace

const read = (state: {
  race: GlobalClubRace | null
  snapshotDate: string | null
  isError?: boolean
}) =>
  vi.mocked(useGlobalClubRace).mockReturnValue({
    race: state.race,
    snapshotDate: state.snapshotDate,
    reachedById: new Map(),
    isLoading: false,
    isError: state.isError ?? false,
    error: state.isError ? new Error('read failed') : null,
    refetch: vi.fn(),
  })

const renderSlot = (
  props: {
    date?: string | undefined
    enabled?: boolean
    reserveReachedLine?: boolean
  } = {}
) =>
  render(
    <MemoryRouter>
      <LazyWorldwideStanding
        date={('date' in props ? props.date : '2026-09-11') as never}
        enabled={props.enabled ?? true}
        clubId="3045"
        goalsMet={5}
        members={22}
        reserveReachedLine={props.reserveReachedLine ?? false}
      />
    </MemoryRouter>
  )

const pending = (container: HTMLElement) =>
  container.querySelector('[data-testid="worldwide-standing-pending"]')

describe('LazyWorldwideStanding reserves its slot (#3448)', () => {
  beforeEach(() => {
    vi.mocked(useGlobalClubRace).mockReset()
  })

  it('holds a hidden shell of the card while the read is pending', () => {
    read({ race: null, snapshotDate: null })
    const { container } = renderSlot()
    const shell = pending(container)
    expect(shell).not.toBeNull()
    expect(shell).toHaveAttribute('aria-hidden', 'true')
    expect(shell).toHaveClass('club-panel', 'worldwide-standing')
    // The same parts as the card, so the CSS gives both the same height.
    expect(shell!.querySelector('.club-panel__head')).not.toBeNull()
    expect(shell!.querySelector('.worldwide-standing__cohort')).not.toBeNull()
    expect(shell!.querySelector('.worldwide-standing__note')).not.toBeNull()
    expect(shell).not.toHaveTextContent(/\S/)
    expect(
      screen.queryByRole('region', { name: 'Worldwide standing' })
    ).toBeNull()
  })

  it('swaps the shell for the card when the race lands', () => {
    read({ race: RACE, snapshotDate: '2026-09-11' })
    const { container } = renderSlot()
    expect(pending(container)).toBeNull()
    expect(
      screen.getByRole('region', { name: 'Worldwide standing' })
    ).toBeInTheDocument()
  })

  // Review of #3514: collapsing the held box was a new shift. A missing
  // file (404) or a failed read keeps the box and says so.
  it('keeps the box and says so when the file is not on the CDN', () => {
    read({ race: null, snapshotDate: '2026-09-11' })
    const { container } = renderSlot()
    expect(pending(container)).toBeNull()
    expect(
      screen.getByRole('region', { name: 'Worldwide standing' })
    ).toHaveTextContent('No worldwide comparison is available for this date.')
  })

  it('keeps the box and says so when the read fails', () => {
    read({ race: null, snapshotDate: null, isError: true })
    const { container } = renderSlot()
    expect(pending(container)).toBeNull()
    expect(
      screen.getByRole('region', { name: 'Worldwide standing' })
    ).toHaveTextContent('No worldwide comparison is available for this date.')
  })

  // The shell must not stick forever when the read can never start.
  it('holds nothing when the page has no date to read', () => {
    read({ race: null, snapshotDate: null })
    const { container } = renderSlot({ date: undefined })
    expect(
      container.querySelector('[data-lazy="worldwide-standing"]')
    ).toBeEmptyDOMElement()
  })

  it('holds nothing while the read is not enabled', () => {
    read({ race: null, snapshotDate: null })
    const { container } = renderSlot({ enabled: false })
    expect(
      container.querySelector('[data-lazy="worldwide-standing"]')
    ).toBeEmptyDOMElement()
  })
})

/* #3517: a club that has reached a tier gets a "Nth club in the world" line at
   the top of the card body, and only the file says which clubs those are. The
   page knows from the district snapshot that the club is Distinguished, so the
   slot holds the line's place from the start. */
describe('LazyWorldwideStanding reserves the tier line (#3517)', () => {
  beforeEach(() => {
    vi.mocked(useGlobalClubRace).mockReset()
  })

  const reachedLines = (root: Element) =>
    root.querySelectorAll('.worldwide-standing__reached')

  it('puts the tier line first in the pending shell when reserved', () => {
    read({ race: null, snapshotDate: null })
    const { container } = renderSlot({ reserveReachedLine: true })
    const body = pending(container)!.querySelector('.club-panel__body')!
    expect(reachedLines(body)).toHaveLength(1)
    expect(body.firstElementChild).toHaveClass('worldwide-standing__reached')
  })

  it('leaves the pending shell without the line when not reserved', () => {
    read({ race: null, snapshotDate: null })
    const { container } = renderSlot()
    expect(reachedLines(pending(container)!)).toHaveLength(0)
  })

  it('keeps the same box once loaded when the file says the club has not reached', () => {
    read({ race: RACE, snapshotDate: '2026-09-11' })
    const { container } = renderSlot({ reserveReachedLine: true })
    const lines = reachedLines(container)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toBeEmptyDOMElement()
    expect(lines[0]).toHaveAttribute('aria-hidden', 'true')
  })

  it('adds no box for a club that is not reserved and has not reached', () => {
    read({ race: RACE, snapshotDate: '2026-09-11' })
    const { container } = renderSlot()
    expect(reachedLines(container)).toHaveLength(0)
  })
})
