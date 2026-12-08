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

  /* Review of #3514: on 320 and 360px phones the columns were too narrow for
     "Membership" and "Worldwide". Below its min-width the table scrolls in
     its focusable box (.club-standing__scroll, overflow-x: auto) instead. */
  it('keeps a min-width, so a narrow phone scrolls the table instead of breaking words', () => {
    const m = declarations('.club-standing__table').match(
      /min-width:\s*(\d+(?:\.\d+)?)px/
    )
    expect(m, 'a px min-width on the table').not.toBeNull()
    const px = Number(m![1])
    // Wide enough for the longest words with room to spare (with 26/29/
    // 22.5/22.5% columns "Membership" breaks below 286px, measured in
    // Chromium), narrow enough that a 375px phone (a 305px table) does not
    // scroll.
    expect(px).toBeGreaterThanOrEqual(296)
    expect(px).toBeLessThanOrEqual(305)
    expect(declarations('.club-standing__scroll')).toMatch(/overflow-x:\s*auto/)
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

    it('gives "Membership kept" a wider column, and the four still add to 100%', () => {
      const block = phone()
      const widths = [1, 2, 3, 4].map(n => {
        const m = rule(
          block,
          `.club-standing__table col:nth-child(${n})`
        ).match(/width:\s*([\d.]+)%/)
        return m ? Number(m[1]) : NaN
      })
      expect(widths[0]).toBeGreaterThanOrEqual(25)
      expect(widths[1]).toBeGreaterThanOrEqual(28)
      expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(100, 5)
    })
  })
})
