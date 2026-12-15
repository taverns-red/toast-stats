/**
 * The club standing card's layout rules (#3448, review of #3513).
 *
 * Source scan, because jsdom has no layout engine (lesson 075):
 * - fixed column widths, so swapping the worldwide row's one-cell note for
 *   three cells cannot resize the columns and move the page (CLS);
 * - the worldwide row reserves its height in every state;
 * - the footnote is prose, so 16px (D3, #2725);
 * - below 480px the longest single words fit their columns (#3448, PR c):
 *   at 375px equal 25% columns with 6px side padding left 64px of text,
 *   and "Worldwide" (65px) and "Membership" (75px, 14px semibold) broke
 *   mid-word. club-standing-card.smoke.ts measures it in a real browser.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(
  resolve(here, '../../styles/components/app-shell.css'),
  'utf8'
).replace(/\/\*[\s\S]*?\*\//g, '')

/** Declarations of every rule whose selector list is exactly `selector`. */
function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')
  const re = new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'g')
  return [...css.matchAll(re)].map(m => m[1]).join(';')
}

describe('club standing card layout (#3448)', () => {
  it('lays the table out with fixed column widths', () => {
    expect(declarations('.club-standing__table')).toMatch(
      /table-layout:\s*fixed/
    )
    const cols = declarations('.club-standing__table col')
    expect(cols).toMatch(/width:/)
  })

  /* Review of #3514: on 320 and 360px phones the four columns are too
     narrow for "Membership" and "Worldwide", and a sideways-scrolling table
     hid a measure. Below 370px the card shows one stacked table per measure
     instead, and nothing scrolls sideways at any width. #3587: with Members
     there are five columns, and "Membership" and "Members" broke mid-word at
     375px (14px semibold, 4px padding needs a ~340px table), so the swap
     moved from 370px to 430px. */
  describe('below 430px', () => {
    const narrow = (): string => {
      const start = css.search(
        /@media\s*\(max-width:\s*429\.98px\)\s*\{[^@]*club-standing__wide/
      )
      expect(start, 'a max-width 429.98px block').toBeGreaterThan(-1)
      let depth = 0
      for (let i = css.indexOf('{', start); i < css.length; i += 1) {
        if (css[i] === '{') depth += 1
        if (css[i] === '}') depth -= 1
        if (depth === 0) return css.slice(start, i + 1)
      }
      return ''
    }

    it('hides the stacked tables by default', () => {
      expect(declarations('.club-standing__stacks')).toMatch(/display:\s*none/)
    })

    it('swaps the wide table for the stacked tables', () => {
      const block = narrow()
      expect(block).toMatch(/\.club-standing__wide\s*\{[^}]*display:\s*none/)
      expect(block).toMatch(
        /\.club-standing__stacks\s*\{[^}]*display:\s*(block|grid|flex)/
      )
    })

    it('reserves the worldwide row height in the stacks too', () => {
      expect(
        declarations('.club-standing__stack .club-standing__world > *')
      ).toMatch(/height:/)
    })

    it('does not move the worldwide tier line reserve (369.98px)', () => {
      expect(narrow()).not.toMatch(/worldwide-standing__reached/)
    })

    it('has no min-width and no sideways scroll left', () => {
      expect(declarations('.club-standing__table')).not.toMatch(/min-width/)
      expect(css).not.toMatch(/\.club-standing__scroll/)
    })
  })

  it('reserves the worldwide row height in every state', () => {
    expect(declarations('.club-standing__world > *')).toMatch(/height:/)
  })

  it('sets the footnote at the 16px prose size', () => {
    expect(declarations('.club-standing__note')).toMatch(
      /font-size:\s*(1rem|16px)/
    )
  })

  describe('below 480px', () => {
    const phone = (): string => {
      const start = css.search(
        /@media\s*\(max-width:\s*479px\)\s*\{[^@]*club-standing__table/
      )
      expect(start, 'a max-width 479px block for the table').toBeGreaterThan(-1)
      // The block runs to the first closing brace at depth 0.
      let depth = 0
      for (let i = css.indexOf('{', start); i < css.length; i += 1) {
        if (css[i] === '{') depth += 1
        if (css[i] === '}') depth -= 1
        if (depth === 0) return css.slice(start, i + 1)
      }
      return ''
    }
    const rule = (block: string, selector: string): string => {
      const escaped = selector
        .replace(/[.*+?^${}()|[\]\\>]/g, '\\$&')
        .replace(/\s+/g, '\\s*')
      const m = block.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`))
      return m?.[1] ?? ''
    }

    it('narrows the cell side padding to 4px', () => {
      const padding = rule(
        phone(),
        '.club-standing__table th, .club-standing__table td'
      )
      expect(padding).toMatch(/padding:\s*8px\s+4px/)
    })

    // #3587: Members is the fifth column (scope plus four measures).
    it('gives "Membership kept" a wider column, and the five still add to 100%', () => {
      const block = phone()
      const widths = [1, 2, 3, 4, 5].map(n => {
        const m = rule(
          block,
          `.club-standing__table col:nth-child(${n})`
        ).match(/width:\s*([\d.]+)%/)
        return m ? Number(m[1]) : NaN
      })
      expect(widths[0]).toBeGreaterThanOrEqual(21)
      expect(widths[1]).toBeGreaterThanOrEqual(24)
      expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5)
    })
  })
})

/* Review of #3514: the worldwide standing card below this one mounts when
   global-club-race.json lands. Its slot holds an empty shell of the card
   until then (LazyWorldwideStanding), and both reserve the longest wording's
   lines, so the swap cannot move "More about this club" or the mini-map.
   club-standing-card.smoke.ts measures it in a real browser. */
describe('worldwide standing card reserves its lines (#3448)', () => {
  it('gives the cohort line and the note a minimum height', () => {
    expect(declarations('.worldwide-standing__cohort')).toMatch(/min-height:/)
    expect(declarations('.worldwide-standing__note')).toMatch(/min-height:/)
  })

  it("keeps the empty shell's heading one line tall", () => {
    expect(declarations('.worldwide-standing--pending h2')).toMatch(
      /min-height:/
    )
  })
})
