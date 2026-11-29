import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

/* #3305: these selects use appearance:none and paint their caret as a fixed
   #888 SVG, which a Windows high-contrast theme cannot recolour. Under
   forced-colors they must hand the caret back to the native control, which
   draws it in system colours. */

const __dirname = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf-8')

const forcedColorsCss = (src: string): string =>
  (
    src.match(/@media\s*\(forced-colors:\s*active\)\s*\{[\s\S]*?\n\s*\}\n/g) ??
    []
  ).join('\n')

const cases = [
  ['context-sheet__select', '../components/context-bar.css'],
  ['action-list-scope__select', '../components/action-list.css'],
  ['realign__select', '../../components/map/realign/realign.css'],
] as const

describe('select carets under forced-colors (#3305)', () => {
  for (const [cls, file] of cases) {
    it(`${cls} gets its native caret back`, () => {
      const block = forcedColorsCss(read(file))
      const rule =
        block.match(new RegExp(`\\.${cls}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule, `${cls} rule in a forced-colors block`).not.toBe('')
      expect(rule).toMatch(/(?<!-webkit-)appearance:\s*auto/)
      expect(rule).toMatch(/-webkit-appearance:\s*auto/)
      expect(rule).toMatch(/background-image:\s*none/)
    })

    it(`${cls} beats its dark-mode caret under forced-colors`, () => {
      const src = read(file)
      const dark = `[data-theme='dark'] .${cls}`
      if (!src.includes(`${dark} {`)) return
      // The dark caret rule is more specific than a bare class, so the
      // forced-colors override has to name the dark selector too.
      expect(forcedColorsCss(src)).toContain(dark)
    })

    it(`${cls} keeps the drawn caret outside forced-colors`, () => {
      const src = read(file)
      const rule = src.match(new RegExp(`\\.${cls}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule).toMatch(/(?<!-webkit-)appearance:\s*none/)
      expect(rule).toMatch(/background-image:\s*url\(/)
    })
  }
})
