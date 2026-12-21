/* Region page District Recognition scoreboard (#2307). */

import { describe, it, expect } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { RegionRecognitionScoreboard } from '../RegionRecognitionScoreboard'
import type { RecognitionScoreboard } from '../../utils/regionRecognition'

const board: RecognitionScoreboard = {
  districts: 7,
  unknown: 1,
  rows: [
    {
      tier: 'Distinguished',
      meeting: 2,
      onTrack: 3,
      nearest: {
        districtId: '86',
        paidClubsRemaining: 0,
        paymentsRemaining: 1234,
        distinguishedClubsRemaining: 5,
      },
    },
    {
      tier: 'Select',
      meeting: 1,
      onTrack: 0,
      nearest: {
        districtId: '61',
        paidClubsRemaining: 0,
        paymentsRemaining: 0,
        distinguishedClubsRemaining: 0,
      },
    },
    { tier: 'Presidents', meeting: 7, nearest: null, onTrack: null },
  ],
}

const PACE = { referenceDate: '2025-09-30', referenceProgramYear: '2025-2026' }

const renderBoard = (
  scoreboard: RecognitionScoreboard | null,
  pace: typeof PACE | null = PACE
) =>
  render(
    <MemoryRouter>
      <RegionRecognitionScoreboard
        scoreboard={scoreboard}
        programYear="2026-2027"
        pace={pace}
      />
    </MemoryRouter>
  )

describe('RegionRecognitionScoreboard (#2307)', () => {
  it('is a labelled section with one card per tier', () => {
    renderBoard(board)
    const section = screen.getByRole('region', {
      name: /district recognition/i,
    })
    const cards = within(section).getAllByTestId('recognition-tier')
    expect(cards.map(c => c.getAttribute('data-tier'))).toEqual([
      'Distinguished',
      'Select',
      'Presidents',
    ])
    expect(cards[0]).toHaveTextContent('2 of 7')
    expect(cards[2]).toHaveTextContent("President's")
  })

  it('names the nearest district and only the metrics still short', () => {
    renderBoard(board)
    const [dist, select, pres] = screen.getAllByTestId('recognition-tier')
    expect(dist).toHaveTextContent('District 86')
    expect(dist).toHaveTextContent('1,234 payments')
    expect(dist).toHaveTextContent('5 Distinguished clubs')
    expect(dist).not.toHaveTextContent('paid clubs')
    expect(select).toHaveTextContent(/District 61.*metrics met/i)
    expect(pres).toHaveTextContent(/every district meets this tier/i)
  })

  it('says Distinguished clubs are counted as confirmed (#2580)', () => {
    renderBoard(board)
    const note = screen.getByTestId('recognition-basis')
    expect(note).toHaveTextContent(/confirmed by April renewals/i)
    expect(note).toHaveTextContent(/provisional clubs are not counted/i)
    expect(note).toHaveTextContent(/not counted/i)
  })

  it('links to the methodology entry and notes Unknown districts', () => {
    renderBoard(board)
    expect(
      screen.getByRole('link', { name: /how this is counted/i })
    ).toHaveAttribute('href', '/methodology#region-recognition')
    expect(screen.getByTestId('region-recognition')).toHaveTextContent(
      /1 district earns a tier on the metrics/i
    )
  })

  it('says when the snapshot has no recognition data', () => {
    renderBoard(null)
    expect(screen.getByTestId('region-recognition')).toHaveTextContent(
      /not available for this date/i
    )
    expect(screen.queryAllByTestId('recognition-tier')).toHaveLength(0)
  })

  it("labels meeting today apart from on track by last year's pace", () => {
    renderBoard(board)
    const [dist, select, pres] = screen.getAllByTestId('recognition-tier')
    expect(dist).toHaveTextContent(/2 of 7\s*meet it today/i)
    expect(within(dist!).getByTestId('recognition-on-track')).toHaveTextContent(
      "On track, based on last year's pace: 3 of 7"
    )
    expect(
      within(select!).getByTestId('recognition-on-track')
    ).toHaveTextContent("On track, based on last year's pace: 0 of 7")
    expect(within(pres!).getByTestId('recognition-on-track')).toHaveTextContent(
      /not available/i
    )
    expect(screen.getByTestId('region-recognition')).toHaveTextContent(
      /median of the districts that earned it or higher in 2025-2026, on 2025-09-30/i
    )
  })

  it("says when last year's pace is not available", () => {
    renderBoard(board, null)
    expect(screen.queryAllByTestId('recognition-on-track')).toHaveLength(0)
    expect(screen.getByTestId('region-recognition')).toHaveTextContent(
      /last year's pace is not available for this date/i
    )
  })

  // #2653 — phones: closed behind a one-line summary so the rankings table
  // starts within two screens; the caller (which owns the breakpoint) opts in.
  it('is closed behind a one-line summary when collapsible', () => {
    const { container } = render(
      <MemoryRouter>
        <RegionRecognitionScoreboard
          scoreboard={board}
          programYear="2026-2027"
          pace={PACE}
          collapsible
        />
      </MemoryRouter>
    )
    const toggle = screen.getByRole('button', { expanded: false })
    expect(toggle).toHaveTextContent(
      'District Recognition2 of 7 districts Distinguished or higher'
    )
    expect(
      container.querySelector('#region-recognition-panel')
    ).not.toBeVisible()
    expect(
      screen.getByRole('region', { name: 'District Recognition' })
    ).toBeInTheDocument()
  })

  // #3303 — a <summary> has a button role, so an <h2> inside it dropped out
  // of heading navigation, and its flex layout hid the marker.
  it('keeps its heading and toggles a chevron button when collapsible', () => {
    render(
      <MemoryRouter>
        <RegionRecognitionScoreboard
          scoreboard={board}
          programYear="2026-2027"
          pace={PACE}
          collapsible
        />
      </MemoryRouter>
    )
    const heading = screen.getByRole('heading', {
      level: 2,
      name: /^district recognition/i,
    })
    const toggle = within(heading).getByRole('button', {
      name: /district recognition.*2 of 7 districts distinguished or higher/i,
    })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(
      toggle.querySelector('.methodology-section__chevron[aria-hidden="true"]')
    ).not.toBeNull()
    const panel = document.getElementById(toggle.getAttribute('aria-controls')!)
    expect(panel).not.toBeNull()
    expect(panel).not.toBeVisible()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(panel).toBeVisible()
    expect(within(panel!).getAllByTestId('recognition-tier')).toHaveLength(3)
  })

  // #3303 — the old <details> opened when find-in-page matched inside it.
  it('stays findable while closed and opens on a find-in-page match', () => {
    render(
      <MemoryRouter>
        <RegionRecognitionScoreboard
          scoreboard={board}
          programYear="2026-2027"
          pace={PACE}
          collapsible
        />
      </MemoryRouter>
    )
    const toggle = screen.getByRole('button', { expanded: false })
    const panel = document.getElementById(
      toggle.getAttribute('aria-controls')!
    )!
    expect(panel).toHaveAttribute('hidden', 'until-found')

    act(() => {
      panel.dispatchEvent(new Event('beforematch'))
    })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(panel).not.toHaveAttribute('hidden')
  })

  it('is not a disclosure by default', () => {
    renderBoard(board)
    expect(screen.queryByRole('button')).toBeNull()
    expect(
      screen.getByRole('heading', { level: 2, name: 'District Recognition' })
    ).toBeInTheDocument()
  })

  it('says in the summary when the scoreboard is not available', () => {
    render(
      <MemoryRouter>
        <RegionRecognitionScoreboard
          scoreboard={null}
          programYear="2026-2027"
          collapsible
        />
      </MemoryRouter>
    )
    expect(screen.getByRole('button', { expanded: false })).toHaveTextContent(
      /not available for this date/i
    )
  })

  it('keeps the reference date on one line', () => {
    renderBoard(board)
    const date = screen.getByText('2025-09-30')
    expect(date.tagName).toBe('SPAN')
    expect(date).toHaveStyle({ whiteSpace: 'nowrap' })
  })
})
