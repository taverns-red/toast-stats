import { describe, it, expect } from 'vitest'
import {
  contrast,
  declsFor,
  over,
  parseColor,
  prop,
  readSrcCss,
  surfaces,
  tokens,
  type Theme,
} from './cssColor'

/* #3403: the clubs Active filters bar only renders once a filter or sort is
   set, so the contrast-aa smoke never sees it. "Clear all" used --maroon-500,
   which has no dark remap: 1.69:1 on the dark panel. jsdom does no cascade,
   so the colours are resolved from the shipped CSS and tokens instead. */

const AA = 4.5
// Focus outlines are non-text indicators (WCAG 1.4.11).
const NON_TEXT = 3
const appShell = readSrcCss('styles/components/app-shell.css')
const darkMode = readSrcCss('styles/dark-mode.css')

/** Declarations in force for `sel` in a theme: base rule, then any
 *  [data-theme='dark'] override in app-shell.css or dark-mode.css. */
function declsIn(theme: Theme, sel: string): string {
  const base = declsFor(appShell, sel)
  if (theme === 'light') return base
  const dark = `[data-theme='dark'] ${sel}`
  return [base, declsFor(appShell, dark), declsFor(darkMode, dark)].join(';')
}

function colourOf(theme: Theme, sel: string, name: string) {
  const value = prop(declsIn(theme, sel), name)
  expect(value, `${sel} { ${name} } in ${theme}`).toBeDefined()
  return parseColor(value!, tokens(theme))
}

const outlineColour = (theme: Theme, sel: string) => {
  const outline = prop(declsIn(theme, sel), 'outline')
  expect(outline, `${sel} { outline } in ${theme}`).toBeDefined()
  const colour = /(var\([^)]+\)|#[0-9a-f]{3,6}|rgba?\([^)]+\))\s*$/i.exec(
    outline!
  )
  expect(colour, `a colour in outline: ${outline}`).not.toBeNull()
  return parseColor(colour![1], tokens(theme))
}

const THEMES: Theme[] = ['light', 'dark']
const CLEAR = '.clubs-active-filters__clear-all'

describe('clubs Active filters bar contrast (#3403)', () => {
  it.each(THEMES)('Clear all clears 4.5:1 on every surface (%s)', theme => {
    const fg = colourOf(theme, CLEAR, 'color')
    for (const bg of surfaces(theme)) {
      expect(contrast(over(fg, bg), bg)).toBeGreaterThanOrEqual(AA)
    }
  })

  it.each(THEMES)('Clear all focus ring clears 3:1 (%s)', theme => {
    const ring = outlineColour(theme, `${CLEAR}:focus-visible`)
    for (const bg of surfaces(theme)) {
      expect(contrast(over(ring, bg), bg)).toBeGreaterThanOrEqual(NON_TEXT)
    }
  })

  it('light mode keeps the house maroon', () => {
    expect(prop(declsIn('light', CLEAR), 'color')).toBe('var(--maroon-500)')
  })

  it.each(THEMES)('label clears 4.5:1 on every surface (%s)', theme => {
    const fg = colourOf(theme, '.clubs-active-filters__label', 'color')
    for (const bg of surfaces(theme)) {
      expect(contrast(over(fg, bg), bg)).toBeGreaterThanOrEqual(AA)
    }
  })

  it.each(THEMES)('chip text clears 4.5:1 on its fill (%s)', theme => {
    const chip = '.clubs-active-filters__chip'
    const fill = colourOf(theme, chip, 'background-color')
    const fg = colourOf(theme, chip, 'color')
    for (const page of surfaces(theme)) {
      const bg = over(fill, page)
      expect(contrast(over(fg, bg), bg)).toBeGreaterThanOrEqual(AA)
    }
  })
})
