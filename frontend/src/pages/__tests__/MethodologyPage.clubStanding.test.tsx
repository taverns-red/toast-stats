/* /methodology — the club standing card's section (#3448, PR c).
 *
 * The club page's "Where this club stands" card links here. Ron's ruling of
 * December 5, 2026: "Membership kept" is our measure, not a TI renewal rate,
 * and the page has to say so and name the TI columns each figure reads.
 * Asserted literally, like the club race section. */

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
  screen.getByTestId('methodology-club-standing').textContent || ''

describe('MethodologyPage — club standing (#3448)', () => {
  it('has a section at the anchor the club page links to', () => {
    renderPage()
    expect(screen.getByTestId('methodology-club-standing')).toBeInTheDocument()
    expect(document.getElementById('club-standing')).not.toBeNull()
  })

  it('is listed in the table of contents', () => {
    renderPage()
    const toc = screen.getByRole('navigation', { name: /on this page/i })
    expect(
      within(toc).getByRole('link', { name: /club standing/i })
    ).toHaveAttribute('href', '#club-standing')
  })

  it('defines membership kept from the TI columns, and says it is not a TI renewal rate', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/Membership kept/)
    expect(txt).toContain('Active Members')
    expect(txt).toContain('Mem. Base')
    expect(txt).toMatch(/July 1/)
    expect(txt).toMatch(/whole percent/i)
    expect(txt).toMatch(/not a Toastmasters renewal rate/i)
    expect(txt).toMatch(/no per-club renewal rate/i)
    expect(txt).toMatch(/December 5, 2026/)
  })

  it('defines net growth from TI’s Net Growth column', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/Net growth/)
    expect(txt).toContain('Net Growth')
  })

  it('defines members as active members on the date shown, from the TI column', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/Members/)
    expect(txt).toMatch(/active members on the date shown/i)
    expect(txt).not.toMatch(/active members today/i)
    expect(txt).not.toMatch(/does not yet rank clubs by member count/i)
    expect(txt).toMatch(
      /Worldwide compares the club's member count with every club in the worldwide file/i
    )
    expect(txt).toMatch(/dates from before.*read "Not available" for Members/i)
    expect(txt).not.toMatch(/member count for every club/i)
    expect(txt).toContain('Active Members')
    expect(txt).toMatch(/no member count is left out/i)
    expect(txt).toMatch(/four figures/i)
    expect(txt).not.toMatch(/three figures/i)
  })

  it('names all six education columns and what they also count', () => {
    renderPage()
    const txt = sectionText()
    for (const column of [
      'Level 1s',
      'Level 2s or EOM',
      'Add. Level 2s or EOM',
      'Level 3s',
      'Level 4s, Path Completions, or DTM Awards',
      'Add. Level 4s, Path Completions, or DTM award',
    ]) {
      expect(txt).toContain(column)
    }
    expect(txt).toMatch(/Online Meeting Mastery/)
    expect(txt).toMatch(/Path Completions/)
    expect(txt).toMatch(/DTM/)
  })

  it('explains ranks, ties, worldwide shares and clubs left out', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/Area, Division and District/)
    expect(txt).toMatch(/tied clubs share a place/i)
    expect(txt).toContain('Top 20%')
    expect(txt).toContain('Ahead of 35%')
    expect(txt).toContain('Bottom 12%')
    expect(txt).toMatch(/left out/i)
  })

  it('says the grouping and the calculation are ours, from TI’s club performance data', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/our grouping and our calculation/i)
    expect(txt).toMatch(/club performance/i)
  })

  // Review of #3514: the worldwide card compares a club with clubs of its
  // size; this share does not, and the page has to say so.
  it('says the worldwide share counts every club with a figure, not a size cohort', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/every club in the world with a figure/i)
    expect(txt).toMatch(/not only clubs of a similar size/i)
  })

  it('notes that earlier program years used older column names', () => {
    renderPage()
    const txt = sectionText()
    expect(txt).toMatch(/earlier program years/i)
    expect(txt).toContain('Level 4s, Level 5s, or DTM award')
    expect(txt).toMatch(/July 2020/)
  })
})
