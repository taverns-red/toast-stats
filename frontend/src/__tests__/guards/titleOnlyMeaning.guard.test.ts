/**
 * Guard: no meaning that lives only in a `title=` attribute (#3282, #2762).
 *
 * Touch and keyboard users never see a `title` tooltip, so an element whose
 * only label or content is its `title` hides that meaning from them.
 *
 * Rule (conservative, to avoid false positives). A match is a lowercase
 * intrinsic JSX element in frontend/src (.tsx, no tests or stories) that:
 *   1. has a `title` attribute, and
 *   2. has neither aria-label nor aria-labelledby (aria-describedby does not
 *      count: a note only screen readers get is not visible text or a
 *      control reachable by touch and keyboard, as #3282 requires), and
 *   3. has no static visible text: no non-blank JSX text anywhere in its
 *      subtree. Self-closing, icon-only and `{value}`-only elements match:
 *      a bare value or icon whose explanation is only in `title` is the
 *      case this guard exists for.
 * Never flagged: `<abbr>` and `<iframe>` (title is their defined use),
 * `<title>` elements, and components with a `title` prop (capitalised tags).
 *
 * Ratchet: titleOnlyMeaning.baseline.json lists matches per file. A new
 * match, or a count above the baseline, fails. A count below the baseline
 * also fails until the baseline is lowered, so the list only shrinks.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@typescript-eslint/parser'
import { describe, expect, it } from 'vitest'

const frontend = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const NAME_ATTRS = ['aria-label', 'aria-labelledby']
const EXEMPT_TAGS = new Set(['abbr', 'iframe', 'title'])

interface BaselineEntry {
  count: number
  reason: string
}
interface Baseline {
  files: Record<string, BaselineEntry>
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    if (name === '__tests__') return []
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    if (!/\.tsx$/.test(name) || /\.(?:test|stories)\./.test(name)) return []
    return [path]
  })
}

interface Node {
  type: string
  [key: string]: unknown
}

function hasVisibleText(children: readonly Node[]): boolean {
  return children.some(child => {
    if (child.type === 'JSXText') return String(child.value).trim() !== ''
    if (child.type === 'JSXElement' || child.type === 'JSXFragment')
      return hasVisibleText(child.children as Node[])
    return false
  })
}

function attributeNames(opening: Node): Set<string> {
  const names = new Set<string>()
  for (const attr of opening.attributes as Node[]) {
    if (attr.type === 'JSXAttribute') {
      const name = attr.name as Node
      names.add(name.type === 'JSXIdentifier' ? String(name.name) : '')
    }
  }
  return names
}

export function titleOnlyMatches(source: string): number[] {
  const ast = parse(source, { jsx: true, loc: true }) as unknown as Node
  const lines: number[] = []
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) return value.forEach(visit)
    if (!value || typeof value !== 'object') return
    const node = value as Node
    if (node.type === 'JSXElement') {
      const opening = node.openingElement as Node
      const tagName = opening.name as Node
      const tag = tagName.type === 'JSXIdentifier' ? String(tagName.name) : ''
      const names = attributeNames(opening)
      if (
        /^[a-z]/.test(tag) &&
        !EXEMPT_TAGS.has(tag) &&
        names.has('title') &&
        !NAME_ATTRS.some(a => names.has(a)) &&
        !hasVisibleText(node.children as Node[])
      ) {
        lines.push((node.loc as { start: { line: number } }).start.line)
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== 'loc' && key !== 'range' && key !== 'parent') visit(child)
    }
  }
  visit(ast)
  return lines
}

function scanAll(): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const path of sourceFiles(join(frontend, 'src'))) {
    const n = titleOnlyMatches(readFileSync(path, 'utf8')).length
    if (n > 0) counts[relative(frontend, path)] = n
  }
  return counts
}

const baseline: Baseline = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      'titleOnlyMeaning.baseline.json'
    ),
    'utf8'
  )
)

describe('title-only meaning guard', () => {
  it('flags self-closing and icon-only elements, not labelled or text ones', () => {
    expect(titleOnlyMatches('const a = <span title="x" />')).toHaveLength(1)
    expect(
      titleOnlyMatches('const a = <button title="x"><svg /></button>')
    ).toHaveLength(1)
    expect(
      titleOnlyMatches(
        'const a = <button title="x" aria-label="y"><svg /></button>'
      )
    ).toHaveLength(0)
    expect(
      titleOnlyMatches('const a = <span title="x">12</span>')
    ).toHaveLength(0)
    expect(
      titleOnlyMatches('const a = <span title="x">{n}</span>')
    ).toHaveLength(1)
    expect(
      titleOnlyMatches(
        'const a = <span title="x" aria-describedby="d">{n}</span>'
      )
    ).toHaveLength(1)
    expect(titleOnlyMatches('const a = <abbr title="x" />')).toHaveLength(0)
    expect(titleOnlyMatches('const a = <Card title="x" />')).toHaveLength(0)
  })

  it('has no new title-only meanings and the baseline is exact', () => {
    const actual = scanAll()
    const problems: string[] = []
    for (const file of new Set([
      ...Object.keys(actual),
      ...Object.keys(baseline.files),
    ])) {
      const found = actual[file] ?? 0
      const allowed = baseline.files[file]?.count ?? 0
      if (found > allowed)
        problems.push(`${file}: ${found} title-only, baseline ${allowed}`)
      if (found < allowed)
        problems.push(
          `${file}: baseline ${allowed} is too high, lower it to ${found}`
        )
      if (baseline.files[file] && !baseline.files[file].reason)
        problems.push(`${file}: baseline entry needs a reason`)
    }
    const total = Object.values(actual).reduce((a, b) => a + b, 0)
    expect({ total, problems }).toEqual({ total, problems: [] })
  })
})
