import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

/* #3454 — CSS contract for a phone row's chip action (the club health info
   button). Stacking and hit-testing are layout behaviours jsdom cannot see;
   the touch-target smoke (e2e/helpers/mobile-measure.ts) checks that all
   four corners of the 44 px tap area hit the button. These regexes pin the
   rules it depends on. */

const __dirname = dirname(fileURLToPath(import.meta.url))
const css = readFileSync(
  resolve(__dirname, '../components/mobile-row-list.css'),
  'utf-8'
)

const rule = (selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`${esc}\\s*\\{[^}]*\\}`))?.[0] ?? ''
}

describe('mobile-row-list.css chip action (#3454)', () => {
  it('the action layer stacks above the next row', () => {
    // The 44 px tap area reaches about 4 px past the row's bottom edge. The
    // next row with an action is also positioned and comes later in the
    // page, so without a z-index it paints and takes taps over that strip.
    const layer = rule('.mobile-row__action-layer')
    expect(layer).toMatch(/position:\s*absolute/)
    expect(Number(layer.match(/z-index:\s*(\d+)/)?.[1] ?? 0)).toBeGreaterThan(0)
  })
})
