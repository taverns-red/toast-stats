/**
 * The landing toolbar stays under the intro until both fit side by side
 * (#3440). jsdom has no layout, so this pins the CSS to the arithmetic; the
 * tablet smoke measures it live. Figures are from a production build:
 * 629px toolbar with the 167px year-end chip, 419px title, 24px per side of
 * `.districts-page` padding, 16px gap, 15px Linux scrollbar, 35px slack.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(resolve(here, '../components/app-shell.css'), 'utf8')
const landingSearch = readFileSync(
  resolve(here, '../components/landing-search.css'),
  'utf8'
)

const SCROLLBAR = 15
const PAGE_PADDING = 2 * 24
const HEADER_GAP = 16
const TOOLBAR_WORST_CASE = 629
const TITLE_TEXT = 419
const SLACK = 35
const INLINE_FROM = Math.ceil(
  SCROLLBAR +
    PAGE_PADDING +
    HEADER_GAP +
    TOOLBAR_WORST_CASE +
    TITLE_TEXT +
    SLACK
)

describe('landing header stack breakpoint (#3440)', () => {
  const rule =
    /@media\s*\(min-width:\s*768px\)\s*and\s*\(max-width:\s*([\d.]+)px\)\s*\{\s*\.districts-page-root\s+\.districts-page-header\s*\{([^}]*)\}/.exec(
      css
    )

  it('finds the landing stack rule', () => {
    expect(rule, 'landing stack media rule not found').not.toBeNull()
    expect(rule![2]).toMatch(/flex-direction:\s*column/)
  })

  it(`keeps the toolbar under the intro up to the width where both fit (${INLINE_FROM}px)`, () => {
    const stackedUpTo = Number(rule![1])
    // `max-width: 1169.98px` stacks through 1169px; inline starts at 1170.
    expect(Math.ceil(stackedUpTo)).toBeGreaterThanOrEqual(INLINE_FROM)
  })

  it('does not stack wider than needed (one round step above the minimum)', () => {
    expect(Math.ceil(Number(rule![1]))).toBeLessThan(INLINE_FROM + 16)
  })

  it('does not shrink the landing title for a beside-the-toolbar layout that no longer exists', () => {
    expect(landingSearch).not.toMatch(
      /\.districts-page-root\s+\.districts-page-header__title\s*\{[^}]*font-size:\s*23px/
    )
  })
})
