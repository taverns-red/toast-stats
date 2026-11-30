/**
 * #3432: dark mode remaps --tm-loyal-blue to the light #5dade2, and the
 * secondary button's hover fills with it while keeping the white label, so
 * the hovered text drops to about 2.5:1. Text needs 4.5:1 (WCAG 1.4.3).
 *
 * The test resolves the hover label and fill the way the cascade does: an
 * unlayered [data-theme='dark'] rule in dark-mode.css beats the layered
 * buttons.css rule, and tokens come from the dark blocks before :root.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { contrast } from '../../test-utils/colourScience'

const here = dirname(fileURLToPath(import.meta.url))
const css = (p: string) => readFileSync(resolve(here, '..', p), 'utf8')

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Body of the first rule whose selector list contains `selector`. */
function ruleBody(source: string, selector: string): string | undefined {
  const re = new RegExp(
    `(?:^|[},])\\s*(?:[^{}]*,\\s*)?${escape(selector)}\\s*(?:,[^{}]*)?\\{([^}]*)\\}`,
    'm'
  )
  return re.exec(source)?.[1]
}

function decl(body: string | undefined, prop: string): string | undefined {
  if (!body) return undefined
  const m = new RegExp(`(?:^|;|\\s)${escape(prop)}\\s*:\\s*([^;]+)`).exec(body)
  return m?.[1]?.replace(/!important/, '').trim()
}

const buttons = css('components/buttons.css')
const darkMode = css('dark-mode.css')
const redesign = css('tokens/redesign.css')
const colors = css('tokens/colors.css')

// Dark token lookup order: dark-mode.css, redesign.css dark, then :root.
const tokenSources = [
  ruleBody(darkMode, "[data-theme='dark']"),
  redesign.slice(redesign.indexOf("[data-theme='dark']")),
  colors,
  redesign,
]

function resolveDark(value: string, depth = 0): string {
  const v = /^var\((--[\w-]+)\)$/.exec(value.trim())
  if (!v) return value.trim()
  if (depth > 5) throw new Error(`token loop at ${value}`)
  for (const src of tokenSources) {
    const found = decl(src, v[1]!)
    if (found) return resolveDark(found, depth + 1)
  }
  throw new Error(`token ${v[1]} not found`)
}

describe.each(['.tm-btn-secondary', '.tm-button-secondary'])(
  'dark-mode hover label on %s (#3432)',
  cls => {
    const hover = `${cls}:hover:not(:disabled)`
    const darkHover = ruleBody(darkMode, `[data-theme='dark'] ${hover}`)
    const baseHover = ruleBody(buttons, hover)

    it('reaches 4.5:1 against the hover fill', () => {
      const fg = resolveDark(
        decl(darkHover, 'color') ?? decl(baseHover, 'color')!
      )
      const bg = resolveDark(
        decl(darkHover, 'background-color') ??
          decl(baseHover, 'background-color')!
      )
      expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5)
    })
  }
)

describe('light-mode secondary hover is unchanged (#3432)', () => {
  it('still paints the white label on loyal blue', () => {
    const body = ruleBody(buttons, '.tm-btn-secondary:hover:not(:disabled)')
    expect(decl(body, 'color')).toBe('var(--tm-white)')
    expect(decl(body, 'background-color')).toBe('var(--tm-loyal-blue)')
  })
})
