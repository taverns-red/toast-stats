import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, relative, resolve } from 'node:path'
import {
  FLOOR_PX,
  judge,
  scanCss,
  stripComments,
  toPx,
  type Hit,
} from './headingFontSizeScan'

/* Heading font sizes use the --heading-*-size tokens, never literals, and
   none resolves under the 14px floor. Scope: every h1-h6 rule plus the named
   classes in headingFontSizeScan.ts. A stale allow-list entry fails the test.
   The heading classes not named there are tracked in #3581. */

const __dirname = dirname(fileURLToPath(import.meta.url))
const src = resolve(__dirname, '../..')

/* Pre-existing violations, keyed `file | selector | value` (#3581). */
const ALLOWED = new Set([
  'styles/components/alerts.css | .tm-alert h4 | 14px',
  'styles/components/app-shell.css | .club-panel__head h2 | 14px',
  'styles/components/app-shell.css | .gap-section h3 | var(--tm-font-size-xs)',
  'styles/mobile-type-floor.css | .gap-section h3 | 12px',
])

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

const tokensCss = stripComments(
  readFileSync(join(src, 'styles/tokens/typography.css'), 'utf-8')
)

const hits: Hit[] = [
  ...cssFiles(join(src, 'styles')),
  ...cssFiles(join(src, 'components')),
  ...cssFiles(join(src, 'pages')),
  join(src, 'index.css'),
].flatMap(full =>
  scanCss(
    relative(src, full).split('\\').join('/'),
    readFileSync(full, 'utf-8')
  )
)

describe('heading font sizes use the heading tokens (#3278)', () => {
  const verdict = judge(hits, ALLOWED, tokensCss)

  it('finds the heading rules it guards', () => {
    expect(hits.length).toBeGreaterThan(5)
  })

  it(`sizes every heading with a --heading-*-size token, none under ${FLOOR_PX}px`, () => {
    expect(verdict.violations).toEqual([])
  })

  it('has no stale allow-list entries', () => {
    expect(verdict.stale).toEqual([])
  })

  it('never sizes a tier h4 above its parent h3 in the awards card', () => {
    const px = (cls: string) => {
      const h = hits.filter(
        x => x.selector === `.${cls}` && x.file.endsWith('app-shell.css')
      )
      expect(h, cls).toHaveLength(1)
      return toPx(h[0].value, tokensCss) ?? NaN
    }
    expect(px('club-growth-recipients__heading')).toBeGreaterThanOrEqual(
      px('club-growth-recipients__tier-heading')
    )
  })
})

describe('the allow-list checker', () => {
  const alerts = 'styles/components/alerts.css'
  const allowed = new Set([`${alerts} | .tm-alert h4 | 14px`])

  it('exempts only the exact file, selector and value', () => {
    const hit = scanCss(alerts, '.tm-alert h4 { font-size: 14px; }')
    expect(judge(hit, allowed, tokensCss)).toEqual({
      violations: [],
      stale: [],
    })
    const worse = scanCss(
      alerts,
      '@media (max-width: 1px) { .tm-alert h4 { font-size: 11px; } }'
    )
    const v = judge(worse, allowed, tokensCss)
    expect(v.violations).toEqual([`${alerts} | .tm-alert h4 | 11px`])
    expect(v.stale).toEqual([`${alerts} | .tm-alert h4 | 14px`])
  })

  it('marks an entry stale once its rule uses a token', () => {
    const fixed = scanCss(
      alerts,
      '.tm-alert h4 { font-size: var(--heading-card-size); }'
    )
    expect(judge(fixed, allowed, tokensCss)).toEqual({
      violations: [],
      stale: [`${alerts} | .tm-alert h4 | 14px`],
    })
  })

  it('marks an entry stale once its rule is gone', () => {
    expect(judge([], allowed, tokensCss).stale).toHaveLength(1)
  })
})
