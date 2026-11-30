/**
 * Active filters bar type floor (#3379).
 *
 * Text a reader has to read is 14px at the least (D3, Ron 2026-11-12). A source
 * scan, because jsdom has no layout engine: every `.clubs-active-filters*` rule
 * that sets a literal font-size sets 14px or more, and a chip's line height
 * leaves room between lines when its text wraps on a phone.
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

const FLOOR_PX = 14
const MIN_WRAPPED_LINE_HEIGHT = 1.25

function rules(): Array<{ selector: string; body: string }> {
  const out: Array<{ selector: string; body: string }> = []
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim()
    if (/\.clubs-active-filters/.test(selector)) {
      out.push({ selector, body: m[2] })
    }
  }
  return out
}

function pxOf(value: string): number | null {
  const v = value.trim()
  const px = v.match(/^([\d.]+)px$/)
  if (px) return Number(px[1])
  const rem = v.match(/^([\d.]+)rem$/)
  if (rem) return Number(rem[1]) * 16
  return null
}

describe('Active filters bar type floor (#3379)', () => {
  it('finds the bar rules', () => {
    expect(rules().length).toBeGreaterThan(0)
  })

  it('no rule sets a font-size under 14px', () => {
    const small = rules()
      .map(({ selector, body }) => {
        const fs = body.match(/(?:^|[;\s])font-size\s*:\s*([^;]+)/)
        return { selector, px: fs ? pxOf(fs[1]) : null }
      })
      .filter(r => r.px !== null && r.px < FLOOR_PX)
    expect(
      small,
      `rules under ${FLOOR_PX}px: ${small.map(r => `${r.selector} ${r.px}px`).join('; ')}`
    ).toEqual([])
  })

  it('a chip that wraps has room between its lines', () => {
    const chip = rules().find(r => r.selector === '.clubs-active-filters__chip')
    expect(chip, '.clubs-active-filters__chip rule').toBeDefined()
    const lh = chip!.body.match(/(?:^|[;\s])line-height\s*:\s*([\d.]+)\s*;/)
    expect(lh, 'unitless line-height on the chip').not.toBeNull()
    expect(Number(lh![1])).toBeGreaterThanOrEqual(MIN_WRAPPED_LINE_HEIGHT)
  })
})
