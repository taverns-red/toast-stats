import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

/* #3517: the worldwide card's tier line is reserved from the first paint.
   jsdom cannot measure line boxes, so this pins the reserves the PR preview
   measured every 10px from 320 to 1280 in Chromium on the longest wording,
   with 7% slack for Linux text: 1 line, 2 up to 1023.98px, 3 up to 640px,
   4 up to 439.98px and 5 up to 369.98px. */

const css = readFileSync(
  join(__dirname, '..', 'components', 'app-shell.css'),
  'utf8'
)

const reserve = (max: string, lines: number): RegExp =>
  new RegExp(
    `@media \\(max-width: ${max.replace('.', '\\.')}\\)\\s*\\{[^@]*?\\.worldwide-standing__reached\\s*\\{[^}]*min-height:\\s*${lines * 1.5}em;[^}]*min-height:\\s*${lines}lh;`
  )

describe('worldwide standing tier-line reserve (#3517)', () => {
  it('reserves one line by default', () => {
    expect(css).toMatch(
      /\.worldwide-standing__reached\s*\{[^}]*min-height:\s*1\.5em;[^}]*min-height:\s*1lh;/
    )
  })

  it('reserves 2 lines up to 1023.98px, 3 up to 640px, 4 up to 439.98px, 5 up to 369.98px', () => {
    expect(css).toMatch(reserve('1023.98px', 2))
    expect(css).toMatch(reserve('640px', 3))
    expect(css).toMatch(reserve('439.98px', 4))
    expect(css).toMatch(reserve('369.98px', 5))
  })

  it('has no tier-line reserve at the old 919.98px and 399.98px breakpoints', () => {
    expect(css).not.toMatch(
      /@media \(max-width: (919\.98|399\.98)px\)\s*\{[^@]*?\.worldwide-standing__reached/
    )
  })
})
