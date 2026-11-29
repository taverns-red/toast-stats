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

// [class, stylesheet, the select's left padding, has a dark caret rule]
const cases = [
  ['context-sheet__select', '../components/context-bar.css', '12px', false],
  [
    'action-list-scope__select',
    '../components/action-list.css',
    '0.65rem',
    false,
  ],
  [
    'realign__select',
    '../../components/map/realign/realign.css',
    'var(--rt-space-3)',
    true,
  ],
] as const

const rules = (css: string): { selector: string; body: string }[] =>
  [...css.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map(m => ({
    selector: m[1]!.trim(),
    body: m[2]!,
  }))

describe('select carets under forced-colors (#3305)', () => {
  it('reads a forced-colors block past its first rule', () => {
    const src =
      '@media (forced-colors: active) {\n  .a {\n    x: 1;\n  }\n\n  .b {\n    y: 2;\n  }\n}\n.c { z: 3; }\n'
    const block = forcedColorsCss(src)
    expect(block).toContain('.b')
    expect(block).not.toContain('.c')
  })

  for (const [cls, file, leftPadding, hasDark] of cases) {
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
      const pr = rule.match(/padding-right:\s*([^;]+);/)?.[1]?.trim()
      expect(pr, 'right padding matches the left padding').toBe(leftPadding)
    })

    it(`${cls} beats its dark-mode caret under forced-colors`, () => {
      const src = read(file)
      const dark = `[data-theme='dark'] .${cls}`
      if (!hasDark) {
        // A dark caret rule added later must flip hasDark and get an override.
        expect(src).not.toContain(dark)
        return
      }
      // The dark caret rule is more specific than a bare class, so the
      // forced-colors override has to name the dark selector too.
      const override = rules(forcedColorsCss(src)).find(r =>
        r.selector.split(',').some(s => s.trim() === dark)
      )
      expect(override, `${dark} in a forced-colors rule`).toBeDefined()
      expect(override!.body).toMatch(/(?<!-webkit-)appearance:\s*auto/)
      expect(override!.body).toMatch(/background-image:\s*none/)
    })

    it(`${cls} keeps the drawn caret outside forced-colors`, () => {
      const src = read(file)
      const rule = src.match(new RegExp(`\\.${cls}\\s*\\{[^}]*\\}`))?.[0] ?? ''
      expect(rule).toMatch(/(?<!-webkit-)appearance:\s*none/)
      expect(rule).toMatch(/background-image:\s*url\(/)
    })
  }
})
