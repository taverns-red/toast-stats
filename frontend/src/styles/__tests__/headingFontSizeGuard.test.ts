import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'

/* #3278 (from #2756 item 3): heading font sizes come from the heading ramp
   tokens in tokens/typography.css (--heading-page|section|sub|card-size), not
   literal px/rem/pt, and no heading is smaller than the card-title size
   (14px, the type floor for text that is not an uppercase eyebrow).

   Scope: every rule on an h1-h6 element selector, plus the two heading
   classes this issue fixed. It does not sweep every class that happens to
   title something (about 60 others use literal sizes today); those are a
   separate piece of work, and heading-ramp.test.ts pins the families that
   have already moved. */

const __dirname = dirname(fileURLToPath(import.meta.url))
const src = resolve(__dirname, '../..')

const HEADING_CLASSES = [
  'council-pack__title',
  'club-growth-recipients__tier-heading',
]

/* Pre-existing violations on h1-h6 selectors that this issue does not touch.
   Each is `file | selector`. An entry that no longer matches a violating rule
   fails the staleness test below, so the list can only shrink. */
const ALLOWED = new Set([
  // #3278 follow-up: alert titles keep their own 14px.
  'styles/components/alerts.css | .tm-alert h4',
  // #3278 follow-up: card header h2, a literal 14px (equals the card size).
  'styles/components/app-shell.css | .club-panel__head h2',
  // #3278 follow-up: uppercase eyebrow, the 12px the phone floor allows.
  'styles/components/app-shell.css | .gap-section h3',
  'styles/mobile-type-floor.css | .gap-section h3',
])

const FLOOR_PX = 14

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

const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')

const ELEMENT_HEADING = /(^|[\s>+~(])h[1-6](?![\w-])/
const isHeadingSelector = (sel: string) =>
  ELEMENT_HEADING.test(sel) ||
  HEADING_CLASSES.some(c => new RegExp(`\\.${c}(?![\\w-])`).test(sel))

const tokensCss = stripComments(
  readFileSync(join(src, 'styles/tokens/typography.css'), 'utf-8')
)

/** A px value for a literal size or a typography token; null if unknown. */
function toPx(value: string): number | null {
  const v = value.trim()
  const v1 = v.match(/^var\((--[\w-]+)\)$/)
  if (v1) {
    const def = tokensCss.match(new RegExp(`${v1[1]}:\\s*([^;]+);`))
    return def ? toPx(def[1]) : null
  }
  const m = v.match(/^([\d.]+)(px|rem|em|pt)$/)
  if (!m) return null
  const n = parseFloat(m[1])
  return m[2] === 'px' ? n : m[2] === 'pt' ? (n * 4) / 3 : n * 16
}

interface Hit {
  key: string
  value: string
}

const hits: Hit[] = []
for (const full of [
  ...cssFiles(join(src, 'styles')),
  ...cssFiles(join(src, 'components')),
  ...cssFiles(join(src, 'pages')),
  join(src, 'index.css'),
]) {
  const rel = relative(src, full).split('\\').join('/')
  const css = stripComments(readFileSync(full, 'utf-8'))
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const size = m[2].match(/(?:^|[;\s])font-size:\s*([^;}]+)/)
    if (!size) continue
    for (const raw of m[1].split(',')) {
      const sel = raw.trim().replace(/\s+/g, ' ')
      if (sel.startsWith('@') || !isHeadingSelector(sel)) continue
      hits.push({ key: `${rel} | ${sel}`, value: size[1].trim() })
    }
  }
}

const unallowed = hits.filter(h => !ALLOWED.has(h.key))

describe('heading font sizes use the heading tokens (#3278)', () => {
  it('finds the heading rules it guards', () => {
    expect(hits.length).toBeGreaterThan(5)
  })

  it('sizes every heading rule with a --heading-*-size token', () => {
    const bad = unallowed
      .filter(
        h => !/^var\(--heading-(page|section|sub|card)-size\)$/.test(h.value)
      )
      .map(h => `${h.key} -> ${h.value}`)
    expect(bad).toEqual([])
  })

  it(`never sets a heading under the ${FLOOR_PX}px floor`, () => {
    const bad = unallowed
      .filter(h => {
        const px = toPx(h.value)
        return px !== null && px < FLOOR_PX
      })
      .map(h => `${h.key} -> ${h.value}`)
    expect(bad).toEqual([])
  })

  it('has no stale allow-list entries', () => {
    const live = new Set(hits.map(h => h.key))
    expect([...ALLOWED].filter(k => !live.has(k))).toEqual([])
  })
})
