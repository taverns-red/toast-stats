import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import type { ReactElement } from 'react'
import {
  ReinstatementFaqSource,
  ReinstatementRequirements,
} from '../../components/ReinstatableClubsSection'

/* #3497 — a link inside a sentence stays a plain inline link. A rule that
   makes it inline-flex or inline-block turns it into a box, and base.css gives
   every a[href] a 44px minimum, so the box is 44px tall inside ~21px text and
   the sentence breaks apart. WCAG 2.5.8 exempts in-sentence links from the
   target size, so they need no box. The same bug hit the awards footnote in
   #3315. A box inside a phone or touch-screen media query is allowed: Ron
   asked for 44px email and phone links there (#3100, M2).

   jsdom does no layout, so this renders the components, finds each link that
   shares its parent with text, and checks every stylesheet for a rule aimed
   at that link's class that sets a box display or a minimum size. Add a
   component with in-text links to SECTIONS to cover it. */

const __dirname = dirname(fileURLToPath(import.meta.url))
const src = resolve(__dirname, '../..')

const SECTIONS: [string, () => ReactElement][] = [
  ['ReinstatementRequirements', () => <ReinstatementRequirements />],
  ['ReinstatementFaqSource', () => <ReinstatementFaqSource />],
]

function cssFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (name === '__tests__' || name === 'node_modules') continue
    if (statSync(full).isDirectory()) out.push(...cssFiles(full))
    else if (name.endsWith('.css')) out.push(full)
  }
  return out
}

const stylesheets = [
  ...cssFiles(join(src, 'styles')),
  ...cssFiles(join(src, 'components')),
  ...cssFiles(join(src, 'pages')),
  join(src, 'index.css'),
].map(full => ({
  rel: relative(src, full).split('\\').join('/'),
  css: readFileSync(full, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, ''),
}))

/** Split a selector list on top-level commas (not those inside :is()). */
function splitSelectors(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of list) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  out.push(cur.trim())
  return out.filter(Boolean)
}

/** The last compound selector, the one naming the element styled. */
function subject(selector: string): string {
  const parts = selector.split(/\s*[>+~]\s*|\s+(?![^(]*\))/)
  return parts[parts.length - 1] ?? ''
}

const BOX_DISPLAY = /(^|;)\s*display:\s*inline-(flex|block|grid)\b/
const MIN_SIZE = /(^|;)\s*min-(height|width):\s*(?!0\b|0px\b|auto\b)[^;]+/

type Sheet = { rel: string; css: string }

type Rule = { selectors: string; body: string; atRules: string[] }

/** Every style rule, with the at-rule headers that enclose it. */
function rules(css: string, atRules: string[] = []): Rule[] {
  const out: Rule[] = []
  let prelude = ''
  for (let i = 0; i < css.length; i++) {
    const ch = css[i]!
    if (ch === ';') {
      prelude = ''
    } else if (ch === '{') {
      let depth = 1
      let j = i + 1
      for (; j < css.length && depth > 0; j++) {
        if (css[j] === '{') depth++
        if (css[j] === '}') depth--
      }
      const inner = css.slice(i + 1, j - 1)
      const head = prelude.trim()
      if (head.startsWith('@')) out.push(...rules(inner, [...atRules, head]))
      else out.push({ selectors: head, body: inner, atRules })
      prelude = ''
      i = j - 1
    } else if (ch !== '}') {
      prelude += ch
    }
  }
  return out
}

/* A phone or touch screen: each query in the list is a coarse pointer or a
   max-width below the 768px tablet breakpoint (base.css uses 767.98px). */
function touchOnly(atRule: string): boolean {
  const m = /^@media\s+(.+)$/.exec(atRule)
  if (!m) return false
  return splitSelectors(m[1]!).every(q => {
    if (/^\(pointer:\s*coarse\)$/.test(q)) return true
    const w = /^\(max-width:\s*([\d.]+)px\)$/.exec(q)
    return w !== null && Number(w[1]) < 768
  })
}

/** Rules aimed at `.cls` that would give an in-text link a box on a
 *  desktop with a mouse. */
function boxRules(cls: string, sheets: Sheet[] = stylesheets): string[] {
  const own = new RegExp(`\\.${cls}(?![\\w-])(?!.*::)`)
  const hits: string[] = []
  for (const { rel, css } of sheets) {
    for (const { selectors, body, atRules } of rules(css)) {
      if (!BOX_DISPLAY.test(body) && !MIN_SIZE.test(body)) continue
      if (atRules.some(touchOnly)) continue
      for (const sel of splitSelectors(selectors)) {
        if (own.test(subject(sel))) hits.push(`${rel}: ${sel}`)
      }
    }
  }
  return hits
}

/** Classes on links that share their parent element with text. */
function inTextLinkClasses(el: ReactElement): string[] {
  const { container, unmount } = render(el)
  const classes = new Set<string>()
  for (const a of container.querySelectorAll('a[href]')) {
    const parent = a.parentElement
    if (!parent) continue
    const hasText = [...parent.childNodes].some(
      n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== ''
    )
    if (hasText) a.classList.forEach(c => classes.add(c))
  }
  unmount()
  return [...classes]
}

describe('links inside a sentence stay inline (#3497)', () => {
  it('reads the stylesheets', () => {
    expect(stylesheets.length).toBeGreaterThan(10)
  })

  /* #3100 M2: on a phone or touch screen the links keep their 44px box. Only
     an unscoped box is the bug. */
  const TOUCH = '@media (max-width: 767.98px), (pointer: coarse)'
  const BOX = '.x__link { display: inline-flex; min-height: 44px; }'

  it('flags an unscoped box on an in-text link', () => {
    expect(boxRules('x__link', [{ rel: 'f.css', css: BOX }])).toEqual([
      'f.css: .x__link',
    ])
  })

  it('allows the box inside a phone or touch-screen media query', () => {
    const css = `${TOUCH} {\n  ${BOX}\n}`
    expect(boxRules('x__link', [{ rel: 'f.css', css }])).toEqual([])
  })

  it('flags the box inside a desktop media query', () => {
    const css = `@media (min-width: 768px) {\n  ${BOX}\n}`
    expect(boxRules('x__link', [{ rel: 'f.css', css }])).toEqual([
      'f.css: .x__link',
    ])
  })

  /* PR #3501 CI (run 47820825872): at 768 and 1280 the note's 34.79em
     measure split "+1 720-439-5050" at its space, two lines inside the
     sentence. A phone number stays on one line at every width. */
  it('keeps the phone number on one line, outside any media query', () => {
    const growth = stylesheets.find(
      s => s.rel === 'styles/components/growth.css'
    )!
    const tel = rules(growth.css).filter(
      r =>
        r.atRules.length === 0 &&
        splitSelectors(r.selectors).includes(
          ".growth-reinstate__link[href^='tel:']"
        )
    )
    expect(tel.map(r => r.body).join(';')).toMatch(/white-space:\s*nowrap/)
  })

  it.each(SECTIONS)('%s has in-text links to check', (_name, make) => {
    expect(inTextLinkClasses(make()).length).toBeGreaterThan(0)
  })

  it.each(SECTIONS)(
    '%s: no rule gives an in-text link a box or a minimum size',
    (_name, make) => {
      const hits = inTextLinkClasses(make()).flatMap(c => boxRules(c))
      expect(hits).toEqual([])
    }
  )
})
