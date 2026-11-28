/* How it works heading outline (#3275, WCAG 1.3.1 / 2.4.6).

   Each question group is an h2 a screen-reader user can jump to, each
   numbered section is an h3 under it, and the page never skips a level on
   the way down. Sizes (no inversion) are walked in e2e/heading-order.smoke.ts,
   since jsdom has no layout. */

import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const mockIsMobile = vi.fn()
vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: () => mockIsMobile(),
}))

import MethodologyPage from '../MethodologyPage'

const GROUP_TITLES = [
  'Where do the numbers come from?',
  'How are districts and clubs scored?',
  'What do the worldwide and growth pages show?',
  'How do councils and training work?',
  'What do the words mean, and what changed?',
]

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/methodology']}>
      <MethodologyPage />
    </MemoryRouter>
  )

describe.each([
  ['desktop', false],
  ['phone', true],
])('How it works headings (%s)', (_label, isMobile) => {
  it('makes each group title an h2 heading', () => {
    mockIsMobile.mockReturnValue(isMobile)
    renderPage()
    for (const title of GROUP_TITLES) {
      expect(
        screen.getByRole('heading', { level: 2, name: title })
      ).toBeInTheDocument()
    }
  })

  it('puts each numbered section at h3', () => {
    mockIsMobile.mockReturnValue(isMobile)
    renderPage()
    expect(
      screen.getByRole('heading', { level: 3, name: /Data source & access/ })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 3, name: /Changelog/ })
    ).toBeInTheDocument()
  })

  it('has one h1 and never skips a level on the way down', () => {
    mockIsMobile.mockReturnValue(isMobile)
    const { container } = renderPage()
    const levels = Array.from(
      container.querySelectorAll('h1,h2,h3,h4,h5,h6')
    ).map(h => Number(h.tagName[1]))
    expect(levels.filter(l => l === 1)).toHaveLength(1)
    const skips = levels.filter((l, i) => i > 0 && l > levels[i - 1] + 1)
    expect(skips).toEqual([])
  })
})
