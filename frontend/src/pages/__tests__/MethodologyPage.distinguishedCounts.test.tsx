/* /methodology — the two Distinguished-club counts on the Overview (#2390).
 *
 * The KPI card counts confirmed clubs; the trophy case's gap counts
 * confirmed clubs. Ron kept both (2026-10-28), so this section says what
 * each one counts, why they differ, and cites the TI source. The trophy
 * case's "How we count" link lands here. */

import React from 'react'
import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MethodologyPage from '../MethodologyPage'

const renderPage = () =>
  render(
    <MemoryRouter>
      <MethodologyPage />
    </MemoryRouter>
  )

const sectionText = (): string =>
  screen.getByTestId('methodology-distinguished-club-counts').textContent || ''

describe('MethodologyPage — Distinguished club counts (#2390)', () => {
  it('has its own section as §09, in the scoring group of the TOC (#2656 regroup)', () => {
    renderPage()
    expect(document.getElementById('distinguished-club-counts')).not.toBeNull()
    const toc = screen.getByRole('navigation', { name: /on this page/i })
    const group = within(toc).getByRole('group', {
      name: /how are districts and clubs scored/i,
    })
    expect(
      within(group).getByRole('link', { name: /^distinguished club counts$/i })
    ).toHaveAttribute('href', '#distinguished-club-counts')
    const hrefs = within(toc)
      .getAllByRole('link')
      .map(a => a.getAttribute('href'))
    expect(hrefs.at(-1)).toBe('#changelog')
  })

  // Spec change (#2554, Ron 2026-11-08): the KPI card shows the confirmed
  // count with "+N provisional" beside it, not clubs qualifying today.
  it('explains the KPI card as the confirmed count with provisional beside it', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/KPI card/i)
    expect(txt).toMatch(/\+N provisional/)
    expect(txt).toMatch(/meet every requirement except the April renewals/)
    expect(txt).not.toMatch(/KPI card counts the clubs/i)
    expect(txt).not.toMatch(/KPI card counts paid clubs only/i)
    expect(txt).not.toMatch(/gap can be larger than the KPI card/i)
  })

  it('explains the trophy-case gap as confirmed clubs, on April renewals before TI reports', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/confirmed/i)
    expect(txt).toMatch(/Gap to Distinguished District/)
    expect(txt).toMatch(/April renewals/i)
    expect(txt).toMatch(/share card/i)
  })

  it('states the club base of the confirmed and provisional counts (#2553)', () => {
    renderPage()
    const txt = sectionText()
    // Every club on TI's report, paid or not: the base of TI's own count
    // and the rankings. The KPI card shares that base (#2554).
    expect(txt).toMatch(
      /every club on Toastmasters International.s club report/i
    )
    expect(txt).toMatch(/paid or not/i)
    // Provisional is shown beside confirmed, never added to it.
    expect(txt).toMatch(/provisional/i)
    expect(txt).toMatch(/never added/i)
  })

  // #2580 (#2579 review): the source note must say what stands in until the
  // daily run publishes distinguishedCounts, or a reader cannot reconcile a
  // number that moves when it lands.
  it('names the rankings-row fallback used until distinguishedCounts is published (#2580)', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/until the daily run publishes/i)
    expect(txt).toMatch(/rankings row/i)
    expect(txt).toMatch(/distinguishedClubs/)
  })

  // The fallback differs by surface: the district Overview derives provisional
  // from the performance-targets count, What Changed has no such figure.
  it('says per surface what the fallback does for provisional (#2580)', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/On the district Overview/i)
    expect(txt).toMatch(/What Changed/)
    expect(txt).toMatch(/Provisional not recorded/)
  })

  it('cites the TI Distinguished Club Program source', () => {
    renderPage()
    expect(sectionText()).toMatch(/Distinguished Club Program.*Item 1111/)
  })
})
