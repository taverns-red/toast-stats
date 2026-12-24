/* Reader-facing "provisional" must be explained (#3642): each file holding it
 * is listed below with how. Draw a new one with `ProvisionalWord` or
 * `AreaProvisionalText`, or list it. Not seen: a word assembled from pieces,
 * one stored under a `status`/`sense`/`basis` key, one from outside src/, and
 * whether a listed file really explains it. */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parse } from '@typescript-eslint/parser'
import { describe, it, expect } from 'vitest'

const SRC = join(__dirname, '..')

/** file (from src/) → [how many, how the reader gets the explanation] */
const EXPLAINED: Record<string, [number, string]> = {
  'components/AreaPerformanceTable.tsx': [
    2,
    'phone label shortening; drawn through AreaProvisionalText',
  ],
  'components/ChangeGroup.tsx': [1, 'the tappable note itself'],
  'components/ClubMiniList.tsx': [
    1,
    'accessible name; the visible word is a ProvisionalWord',
  ],
  'components/DistinguishedCount.tsx': [
    1,
    'default word of ProvisionalWord, which brings its tooltip',
  ],
  'components/DistinguishedDistrictTrophyCase.tsx': [
    1,
    'invisible loading placeholder; no reader sees it',
  ],
  'components/DistrictKpiStrip.tsx': [1, 'tooltip text that explains it'],
  'components/DivisionPerformanceCards.tsx': [
    1,
    'accessible name; the visible word is a ProvisionalWord',
  ],
  'components/councilPack/CouncilPackDocument.tsx': [
    3,
    'one printed count, two label checks; the pack prints a key',
  ],
  'components/clubsColumnMeta.ts': [1, 'column hint that explains it'],
  'components/districtHubTileMeta.ts': [1, 'tooltip text that explains it'],
  'components/map/realign/RealignSandbox.tsx': [
    2,
    'screen-reader label and hover tooltip text that explains it',
  ],
  'utils/areaProgressText.ts': [2, 'marked; drawn by ProvisionalNarrative'],
  'utils/areaRecognitionBadge.ts': [1, 'drawn through AreaProvisionalText'],
  'utils/councilPack.ts': [1, 'roster tier; the pack prints a key'],
  'utils/diffAreaDivisionStatus.ts': [1, 'drawn through AreaProvisionalText'],
  'utils/divisionAreaDistinguished.ts': [
    1,
    'club count, marked; drawn by ProvisionalNarrative',
  ],
  'utils/provisionalText.ts': [2, 'the explanations themselves'],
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
const PASSES_THROUGH = new Set(['ConditionalExpression', 'LogicalExpression'])
const DATA_KEYS = new Set(['status', 'sense', 'basis'])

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
  if (parent && NOT_PROSE.has(parent.type)) return ''
  return text === 'provisional' && isData(node, ancestors) ? '' : text
}

/** Whether a bare literal sits where it is compared or stored, never printed.
 *  Branches of `?:`, `&&` and `??` take the position of the whole. */
function isData(node: Node, ancestors: Node[]): boolean {
  let child = node
  let i = ancestors.length - 1
  while (i >= 0 && PASSES_THROUGH.has(ancestors[i]!.type)) {
    child = ancestors[i--]!
  }
  const holder = ancestors[i]
  switch (holder?.type) {
    case 'BinaryExpression':
      return holder['operator'] !== '+'
    case 'SwitchCase':
      return true
    case 'MemberExpression':
      return holder['property'] === child
    case 'Property':
      return (
        holder['key'] === child ||
        DATA_KEYS.has(String((holder['key'] as Node).name))
      )
    default:
      return false
  }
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
