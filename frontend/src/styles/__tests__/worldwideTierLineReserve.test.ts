import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

/* #3517: the worldwide card's tier line is reserved from the first paint.
   jsdom cannot measure line boxes, so this pins the rule that
   club-worldwide-tier-line-cls.smoke.ts measures: the line holds two lines,
   three below 720px and four below 440px, where the sentence wraps more. */

const css = readFileSync(
  join(__dirname, '..', 'components', 'app-shell.css'),
  'utf8'
)

describe('worldwide standing tier-line reserve (#3517)', () => {
  it('gives the tier line a base reserve of two lines', () => {
    expect(css).toMatch(
      /\.worldwide-standing__reached\s*\{[^}]*min-height:\s*3em;[^}]*min-height:\s*2lh;/
    )
  })

  it('reserves three lines below 720px and four below 440px', () => {
    expect(css).toMatch(
      /@media \(max-width: 719\.98px\)\s*\{[^@]*\.worldwide-standing__reached\s*\{[^}]*min-height:\s*3lh;/
    )
    expect(css).toMatch(
      /@media \(max-width: 439\.98px\)\s*\{[^@]*\.worldwide-standing__reached\s*\{[^}]*min-height:\s*4lh;/
    )
  })
})
