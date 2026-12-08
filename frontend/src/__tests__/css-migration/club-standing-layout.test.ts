/**
 * The club standing card's layout rules (#3448, review of #3513).
 *
 * Source scan, because jsdom has no layout engine (lesson 075):
 * - fixed column widths, so swapping the worldwide row's one-cell note for
 *   three cells cannot resize the columns and move the page (CLS);
 * - the worldwide row reserves its height in every state;
 * - the footnote is prose, so 16px (D3, #2725).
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

  it('reserves the worldwide row height in every state', () => {
    expect(declarations('.club-standing__world > *')).toMatch(/height:/)
  })

  it('sets the footnote at the 16px prose size', () => {
    expect(declarations('.club-standing__note')).toMatch(
      /font-size:\s*(1rem|16px)/
    )
  })
})
