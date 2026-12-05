import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * #3460 — the free-text `location` on published club and report records
 * (Find-a-Club Location, reports-sidecar `location`) can hold a person's
 * name, so the site never shows it. This guard fails on any read of a
 * `location` property in frontend source, except the browser's own
 * `window.location` and the router's `useLocation()` value.
 *
 * A read that never reaches the screen (for example, deriving meeting mode
 * from the text, #3458) goes in ALLOWED with the reason, as does a prop
 * that carries the router's location (none exists today). Anything shown to
 * readers comes from the structured `address` and parsed `meetingSchedule`.
 */
const ALLOWED: Record<string, string> = {}

const frontend = join(dirname(fileURLToPath(import.meta.url)), '../../..')

/** `.location` / `?.location` on anything but the browser globals. */
const PROPERTY_READ =
  /(?<!\b(?:window|globalThis|document|self))\??\.location\b/g
/** `['location']`, a `'location'` key in a Pick<> or a column list. */
const KEY_LITERAL = /(['"`])location\1/g
/**
 * A destructuring pattern naming `location`, on one line or several:
 * `const { location } = club`, `({ location }) =>`, `({ location }: Props)`
 * and `function Pin({ location }) {`. Matched on the whole file, since
 * Prettier breaks a long pattern across lines.
 */
const DESTRUCTURE =
  /\{[^{}]*(?<![.\w$])location\b[^{}]*\}\s*(?:=(?![=>])|:\s*[\w<{[]|\)\s*(?:=>|\{|:))/g

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    if (name === '__tests__') return []
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    if (!/\.tsx?$/.test(name) || /\.(?:test|stories)\./.test(name)) return []
    return [path]
  })
}

/** The 1-based line numbers of every `location` read in `source`. */
function readLines(source: string): number[] {
  const text = withoutComments(source)
  const lineOf = (offset: number) => text.slice(0, offset).split('\n').length
  const lines = [PROPERTY_READ, KEY_LITERAL, DESTRUCTURE].flatMap(pattern =>
    [...text.matchAll(pattern)].map(m =>
      lineOf(m.index + m[0].search(/location/))
    )
  )
  return [...new Set(lines)].sort((a, b) => a - b)
}

function locationReads(path: string): string[] {
  const file = relative(frontend, path)
  if (file in ALLOWED) return []
  const source = readFileSync(path, 'utf8')
  const lines = source.split('\n')
  return readLines(source).map(n => `${file}:${n}: ${lines[n - 1]!.trim()}`)
}

/** Blank out comments, keeping line numbers, so prose about the field
 *  ("the report's free-text `location`") is not a read. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, block => block.replace(/[^\n]/g, ' '))
    .replace(/(^|\s)\/\/.*$/gm, '$1')
}

describe('free-text location is never read for display (#3460)', () => {
  it('has no `location` property read outside the allow list', () => {
    const hits = sourceFiles(join(frontend, 'src')).flatMap(locationReads)
    expect(hits).toEqual([])
  })

  it('catches each way a record’s location could be read', () => {
    const reads = [
      'const where = club.location',
      'const where = record?.location ?? ""',
      "const where = club['location']",
      "type Row = Pick<ClubTrend, 'clubId' | 'location'>",
      'const { clubId, location } = club',
      '({ location }) => <span>{location}</span>',
      // Prettier's multi-line form, and typed or parameter destructuring.
      'const {\n  clubId,\n  location,\n} = club',
      'function Pin({ location }: Props) {',
      '({ location }: Props) => <span>{location}</span>',
      'function Pin({ location }) {',
    ]
    const notReads = [
      'const back = window.location.href',
      'const location = useLocation()',
      'navigate(canonicalRegionPath(location, id))',
      'const loc = location.get(clubKey)',
      // An object literal that passes the browser URL on (BasemapMap).
      'labels\n  ? f(style, {\n      origin: window.location.origin,\n    })\n  : style',
    ]
    const matches = (source: string) => readLines(source).length > 0
    expect(reads.filter(line => !matches(line))).toEqual([])
    expect(notReads.filter(matches)).toEqual([])
    expect(matches("/* the report's free-text `location` */")).toBe(false)
    expect(matches('club.location // shown')).toBe(true)
  })
})
