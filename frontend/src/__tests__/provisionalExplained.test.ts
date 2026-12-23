/* A new user-visible "provisional" must come with an explanation (#3642).
 *
 * The parser lists every piece of reader-facing text holding the word: JSX
 * text, and string literals that read as prose. Identifiers, class names,
 * enum values and comments don't count, and neither does the `word` or `term`
 * of the tooltip components themselves. Each file that still holds such text
 * is listed here with how the word is explained there. A new one fails: draw
 * it with `ProvisionalWord` or `AreaProvisionalText`, or add it below with
 * the reason. */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parse } from '@typescript-eslint/parser'
import { describe, it, expect } from 'vitest'

const SRC = join(__dirname, '..')

/** file (from src/) → [how many, how the reader gets the explanation] */
const EXPLAINED: Record<string, [number, string]> = {
  'components/AreaProvisionalText.tsx': [1, 'the area explanation itself'],
  'components/AreaPerformanceTable.tsx': [
    2,
    'phone label shortening; drawn through AreaProvisionalText',
  ],
  'components/ClubMiniList.tsx': [
    1,
    'accessible name; the visible word is a ProvisionalWord',
  ],
  'components/DistinguishedCount.tsx': [1, 'the club explanation itself'],
  'components/DistinguishedDistrictTrophyCase.tsx': [
    1,
    'invisible loading placeholder; no reader sees it',
  ],
  'components/DistrictKpiStrip.tsx': [1, 'tooltip text that explains it'],
  'components/DivisionPerformanceCards.tsx': [
    1,
    'accessible name; the visible word is a ProvisionalWord',
  ],
  'components/clubsColumnMeta.ts': [1, 'column hint that explains it'],
  'components/districtHubTileMeta.ts': [1, 'tooltip text that explains it'],
  'components/map/realign/RealignSandbox.tsx': [
    2,
    'screen-reader label and hover tooltip text that explains it',
  ],
  'utils/areaProgressText.ts': [2, 'drawn through AreaProvisionalText'],
  'utils/areaRecognitionBadge.ts': [1, 'drawn through AreaProvisionalText'],
  'utils/diffAreaDivisionStatus.ts': [1, 'drawn through AreaProvisionalText'],
  'utils/divisionAreaDistinguished.ts': [
    1,
    'area narrative; drawn through AreaProvisionalText',
  ],
}

const EXEMPT = new Set([
  // Another meaning: a charter cohort still running.
  'components/CharterSurvivalView.tsx',
  // The page that defines the term, in its own prose.
  'pages/MethodologyPage.tsx',
])

const WORD = /(?<![\w-])(provisional|prov\.)(?![\w-])/gi
const SILENT_ATTRIBUTES = new Set(['className', 'data-testid', 'id', 'key'])
const TOOLTIP_TRIGGERS = new Set(['ProvisionalWord', 'InfoTooltip'])
const NOT_PROSE = new Set(['TSLiteralType', 'ImportDeclaration'])

interface Node {
  type: string
  value?: unknown
  name?: unknown
  [key: string]: unknown
}

const isNode = (x: unknown): x is Node =>
  typeof x === 'object' && x !== null && typeof (x as Node).type === 'string'

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return ['__tests__', 'test-utils'].includes(entry.name)
        ? []
        : sources(path)
    }
    return /\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name)
      ? [path]
      : []
  })
}

/** The reader-facing text of `node`, given its ancestors (nearest last). */
function readerText(node: Node, ancestors: Node[]): string {
  if (node.type === 'JSXText') return String(node.value)
  const parent = ancestors.at(-1)
  let text: string
  if (node.type === 'TemplateElement') {
    text = (node.value as { raw: string }).raw
  } else if (node.type === 'Literal' && typeof node.value === 'string') {
    text = node.value
  } else {
    return ''
  }
  if (parent?.type === 'JSXAttribute') {
    const name = String((parent.name as Node).name)
    if (SILENT_ATTRIBUTES.has(name)) return ''
    const tag = String((ancestors.at(-2)?.name as Node | undefined)?.name)
    const isTrigger = TOOLTIP_TRIGGERS.has(tag)
    return isTrigger && (name === 'word' || name === 'term') ? '' : text
  }
  // A bare lowercase "provisional" is an enum value unless JSX prints it.
  if (text === 'provisional' && parent?.type !== 'JSXExpressionContainer') {
    return ''
  }
  return parent && NOT_PROSE.has(parent.type) ? '' : text
}

function countIn(code: string, jsx = true): number {
  const program = parse(code, { jsx }) as unknown as Node
  let count = 0
  const visit = (node: Node, ancestors: Node[]) => {
    count += readerText(node, ancestors).match(WORD)?.length ?? 0
    const inside = [...ancestors, node]
    for (const [key, child] of Object.entries(node)) {
      if (key === 'tokens' || key === 'comments') continue
      for (const item of Array.isArray(child) ? child : [child]) {
        if (isNode(item)) visit(item, inside)
      }
    }
  }
  visit(program, [])
  return count
}

describe('"provisional" is always explained', () => {
  it.each([
    "const a = (p: boolean) => <i>{p && 'provisional'}</i>",
    "const a = (p: boolean) => <i>{p ? 'provisional' : ''}</i>",
    "const WORD = 'provisional'",
    "const word = () => 'provisional'",
    "function word() { return 'provisional' }",
    "const label = (p: boolean) => (p ? 'provisional' : '')",
    "const m = { suffix: 'provisional' }",
    "const w = ['provisional']",
  ])('counts a word printed by way of: %s', code => {
    expect(countIn(code)).toBe(1)
  })

  it.each([
    "const a = (s: string) => s === 'provisional'",
    "const a = { status: 'provisional' }",
    "const a = (s: string) => { switch (s) { case 'provisional': break } }",
    "type S = 'confirmed' | 'provisional'",
    'const a = <i data-testid="provisional" className="provisional" />',
    'const provisional = 1',
    'const a = { provisional: 2 }',
    "const a = b['provisional']",
    '// provisional\nconst a = 1',
  ])('ignores code that prints nothing: %s', code => {
    expect(countIn(code)).toBe(0)
  })

  it('has no reader-facing use that is not listed with its explanation', () => {
    const found: Record<string, number> = {}
    for (const path of sources(SRC)) {
      const name = relative(SRC, path)
      const count = EXEMPT.has(name)
        ? 0
        : countIn(readFileSync(path, 'utf8'), path.endsWith('x'))
      if (count > 0) found[name] = count
    }
    expect(found).toEqual(
      Object.fromEntries(
        Object.entries(EXPLAINED).map(([name, [count]]) => [name, count])
      )
    )
  })
})
