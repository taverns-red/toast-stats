/**
 * Landing header stacks until the toolbar fits beside the intro (#3440).
 *
 * The dated "as of" chip (the year-end face is 167px, 17px wider than the
 * "· latest" face the toolbar was measured with) leaves the intro too narrow
 * for the one-line title when the toolbar sits inline at 1024px
 * (landing-header-tablet.smoke.ts: first `intro column 312px < 320px`, then
 * `title wraps`). Below the width worked out here the landing toolbar drops
 * under the intro instead. jsdom has no layout (Lesson 66), so this pins the
 * arithmetic against the CSS; the tablet smoke measures the geometry live.
 *
 * Inline needs, at the viewport width W:
 *   intro = W - scrollbar - 2 x page padding - header gap - toolbar
 *   intro >= title text + slack
 * with every figure measured on a production build of the landing:
 *   scrollbar  15  classic Linux scrollbar (the CI smoke runs there)
 *   padding    24  per side of .app-shell__page
 *   gap        16  .districts-page-header gap
 *   toolbar    629 611.2 with the 149.7px chip face, plus 17.3 for the 167px
 *                  year-end face (the widest the chip can be)
 *   title      419 "Find a district, club or region" at 28px
 *   slack      35  rasterisation margin, as #2249 kept for the same title
 * W >= 15 + 48 + 16 + 629 + 419 + 35 = 1162, rounded up to 1170.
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

  it('does not shrink the landing title for a beside-the-toolbar layout that no longer exists', () => {
    expect(landingSearch).not.toMatch(
      /\.districts-page-root\s+\.districts-page-header__title\s*\{[^}]*font-size:\s*23px/
    )
  })
})
