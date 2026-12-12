import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

/* #3517: the worldwide card's tier line is reserved from the first paint.
   jsdom cannot measure line boxes, so this pins the reserves the PR preview
   measured in Chromium (the longest wording): 1 line from 920px, 2 up to
   919.98px, 3 up to 640px and 4 up to 399.98px. */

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

  it('reserves two lines up to 919.98px, three up to 640px, four up to 399.98px', () => {
    expect(css).toMatch(reserve('919.98px', 2))
    expect(css).toMatch(reserve('640px', 3))
    expect(css).toMatch(reserve('399.98px', 4))
  })
})
