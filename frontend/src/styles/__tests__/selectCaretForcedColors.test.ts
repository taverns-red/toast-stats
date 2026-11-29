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

// Every forced-colors media block in full, found by matching braces so a
// block holding several rules is read to its end, not to its first `}`.
const forcedColorsCss = (src: string): string => {
  const blocks: string[] = []
  for (const m of src.matchAll(/@media\s*\(forced-colors:\s*active\)\s*\{/g)) {
    let depth = 1
    let i = m.index + m[0].length
    while (depth > 0 && i < src.length) {
      if (src[i] === '{') depth++
      else if (src[i] === '}') depth--
      i++
    }
    blocks.push(src.slice(m.index, i))
  }
  return blocks.join('\n')
}

const cases = [
  ['context-sheet__select', '../components/context-bar.css'],
  ['action-list-scope__select', '../components/action-list.css'],
  ['realign__select', '../../components/map/realign/realign.css'],
] as const

describe('select carets under forced-colors (#3305)', () => {
  it('reads a forced-colors block past its first rule', () => {
    const src =
      '@media (forced-colors: active) {\n  .a {\n    x: 1;\n  }\n\n  .b {\n    y: 2;\n  }\n}\n.c { z: 3; }\n'
    const block = forcedColorsCss(src)
    expect(block).toContain('.b')
    expect(block).not.toContain('.c')
  })

  for (const [cls, file] of cases) {
    it(`${cls} gets its native caret back`, () => {
      const block = forcedColorsCss(read(file))
      const rule =
        block.match(new RegExp(`\\.${cls}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule, `${cls} rule in a forced-colors block`).not.toBe('')
      expect(rule).toMatch(/(?<!-webkit-)appearance:\s*auto/)
      expect(rule).toMatch(/-webkit-appearance:\s*auto/)
      expect(rule).toMatch(/background-image:\s*none/)
      // The native arrow brings its own space, so the room kept for the
      // drawn caret would leave a blank gap on the right.
      expect(rule).toMatch(/padding-right:/)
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
