/* Scanner for headingFontSizeGuard.test.ts: finds font-size declarations on
   heading selectors and judges them against the heading tokens and the floor. */

export const FLOOR_PX = 14

export const HEADING_CLASSES = [
  'council-pack__title',
  'club-growth-recipients__heading',
  'club-growth-recipients__tier-heading',
]

export interface Hit {
  file: string
  selector: string
  value: string
  /** `file | selector | value`, the allow-list key. */
  key: string
}

const TOKEN = /^var\(--heading-(page|section|sub|card)-size\)$/
const ELEMENT_HEADING = /(^|[\s>+~(])h[1-6](?![\w-])/

export const stripComments = (css: string): string =>
  css.replace(/\/\*[\s\S]*?\*\//g, '')

const isHeadingSelector = (sel: string): boolean =>
  ELEMENT_HEADING.test(sel) ||
  HEADING_CLASSES.some(c => new RegExp(`\\.${c}(?![\\w-])`).test(sel))

export function scanCss(file: string, rawCss: string): Hit[] {
  const out: Hit[] = []
  for (const m of stripComments(rawCss).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const size = m[2].match(/(?:^|[;\s])font-size:\s*([^;}]+)/)
    if (!size) continue
    for (const raw of m[1].split(',')) {
      const selector = raw.trim().replace(/\s+/g, ' ')
      if (selector.startsWith('@') || !isHeadingSelector(selector)) continue
      const value = size[1].trim()
      out.push({
        file,
        selector,
        value,
        key: `${file} | ${selector} | ${value}`,
      })
    }
  }
  return out
}

/** A px value for a literal size or a typography token; null if unknown. */
export function toPx(value: string, tokensCss: string): number | null {
  const v = value.trim()
  const ref = v.match(/^var\((--[\w-]+)\)$/)
  if (ref) {
    const def = tokensCss.match(new RegExp(`${ref[1]}:\\s*([^;]+);`))
    return def ? toPx(def[1], tokensCss) : null
  }
  const m = v.match(/^([\d.]+)(px|rem|em|pt)$/)
  if (!m) return null
  const n = parseFloat(m[1])
  return m[2] === 'px' ? n : m[2] === 'pt' ? (n * 4) / 3 : n * 16
}

/** Not a --heading-*-size token, or resolves under the floor. */
export function violates(h: Hit, tokensCss: string): boolean {
  if (!TOKEN.test(h.value)) return true
  const px = toPx(h.value, tokensCss)
  return px !== null && px < FLOOR_PX
}

/** An allow-list entry is live only while a rule with that exact file,
 *  selector and value still violates. */
export function judge(
  hits: Hit[],
  allowed: Set<string>,
  tokensCss: string
): { violations: string[]; stale: string[] } {
  const bad = hits.filter(h => violates(h, tokensCss))
  const badKeys = new Set(bad.map(h => h.key))
  return {
    violations: bad.filter(h => !allowed.has(h.key)).map(h => h.key),
    stale: [...allowed].filter(k => !badKeys.has(k)),
  }
}
