/**
 * Test data and documents must use made-up addresses (#3593). Some meeting
 * streets are home addresses, and this repository and its CI logs are public,
 * so a failure gives only the file and a count, never the text it found.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../..')

/** A street is made up if its name has one of these words. Extend as needed. */
const INVENTED_STREET_WORDS = [
  'Main',
  'Example',
  'Exemple',
  'Exemples',
  'Sample',
  'Sampletown',
  'Placeholder',
  'Principale',
  'Secret',
  'Hidden',
  'New Way',
  'Redacted',
]

/** Other clearly made-up forms, and one room name that reads like an address. */
const ALLOWED_PHRASES = ['999th St', '9 W 9th St', '1234 56th Ave', '1274 Cafe']

const IN_SCOPE =
  /(^|\/)(__tests__|__fixtures__|__snapshots__|fixtures|e2e)\/|\.(test|spec|smoke)\.[cm]?[jt]sx?$|^(docs|tasks)\/|\.(md|mdx|csv|tsv)$/
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|pdf|mp4|pbf|pmtiles|gz)$/

const NUMBER = String.raw`\b\d{1,6}[A-Za-z]?,?[ \t]+`
const WORD = String.raw`(?:\d+(?:st|nd|rd|th)|[A-ZÀ-Ý][\p{L}\p{N}'’.-]*)`
const SUFFIX = String.raw`(?:St|Street|STREET|Ave|AVE|Avenue|Rd|Road|ROAD|Blvd|Boulevard|Dr|Drive|Lane|Ln|Way|Court|Ct|Crescent|Cres|Parkway|Pkwy|Highway|Hwy|Place|Terrace|Circle|Driveway)\b`
const FRENCH = String.raw`(?:\d+e[ \t]+)?(?:[Rr]ue|[Bb]oulevard|[Bb]oul\.|[Cc]hemin|[Aa]venue|Ave\.?|Rte|[Mm]ontée)[ \t]+(?:(?:de|des|du|la)[ \t]+|l['’])*`

const ADDRESS_PATTERNS = [
  new RegExp(`${NUMBER}(?:${WORD}[ \\t]+){1,4}?${SUFFIX}`, 'gu'),
  new RegExp(`${NUMBER}${FRENCH}${WORD}(?:[ \\t]+${WORD}){0,3}`, 'gu'),
]

/** A value under a street key, whatever its shape. */
const STREET_ASSIGNMENT =
  /\b(?:street|address_?line\d?)["']?[ \t]*[:=][ \t]*(["'`])((?:(?!\1).)*)\1/gi
/** A free-text place that opens with a building number. */
const PLACE_OPENING = /(?:^|<br\s*\/?>)\s*\d{2,6},?[ \t]+[A-ZÀ-Ý][^,<]*/gu

const word = (w: string) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, 'iu')
const INVENTED = INVENTED_STREET_WORDS.map(word)

const isInvented = (candidate: string) =>
  INVENTED.some(re => re.test(candidate)) ||
  ALLOWED_PHRASES.some(p => candidate.includes(p))

const withoutLinks = (text: string) =>
  text.replace(/(?:https?:\/\/|bit\.ly\/|zoom\.us\/)\S*/gi, ' ')

function hasAddress(text: string): boolean {
  const clean = withoutLinks(text)
  return ADDRESS_PATTERNS.some(pattern =>
    [...clean.matchAll(pattern)].some(match => {
      // Read on to the end of the street name, so the invented word counts.
      const rest = clean.slice(match.index + match[0].length)
      const tail = /^(?:[ \t]+[\p{Lu}][\p{L}'’-]*){0,3}/u.exec(rest)![0]
      return !isInvented(match[0] + tail)
    })
  )
}

/** A street value with a number in it that is not made up. */
function hasRealStreetValue(value: string): boolean {
  const clean = withoutLinks(value)
  if (!/^\s*\d+[A-Za-z]?(?:-\d+)?,?[ \t]+\p{L}/u.test(clean)) return false
  return !isInvented(clean)
}

function hasRealPlaceOpening(value: string): boolean {
  return [...value.matchAll(PLACE_OPENING)].some(m => !isInvented(m[0]))
}

function jsonFindings(node: unknown, path: string, out: Set<string>): void {
  if (Array.isArray(node)) {
    node.forEach((v, i) => jsonFindings(v, `${path}[${i}]`, out))
  } else if (node !== null && typeof node === 'object') {
    for (const [key, v] of Object.entries(node)) {
      const at = `${path}.${key}`
      if (typeof v === 'string') {
        if (
          hasAddress(v) ||
          (/^street$/i.test(key) && hasRealStreetValue(v)) ||
          (/^location$/i.test(key) && hasRealPlaceOpening(v))
        )
          out.add(at)
      } else jsonFindings(v, at, out)
    }
  } else if (typeof node === 'string' && hasAddress(node)) out.add(path)
}

/** How many places in `text` hold an address: JSON values, else lines. */
function countAddresses(file: string, text: string): number {
  if (file.endsWith('.json')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = undefined
    }
    if (parsed !== undefined) {
      const out = new Set<string>()
      jsonFindings(parsed, '', out)
      return out.size
    }
  }
  const out = new Set<number>()
  const lineOf = (index: number) => text.slice(0, index).split('\n').length
  text.split('\n').forEach((line, i) => {
    if (hasAddress(line)) out.add(i + 1)
  })
  // A formatter may put the value on the line after the key.
  const joined = text.replace(/:[ \t]*\n[ \t]*/g, m => m.replace(/\n/, ' '))
  for (const m of joined.matchAll(STREET_ASSIGNMENT)) {
    if (hasRealStreetValue(m[2]!)) out.add(lineOf(m.index))
  }
  return out.size
}

/**
 * Files accepted whole, each only at one exact Git blob hash.
 * club-format-cases.json: made-up shared cases, read in full; if this changes,
 * read the new version before updating the hash.
 */
const PINNED: Record<string, string> = {
  'packages/collector-cli/src/services/__tests__/fixtures/club-format/club-format-cases.json':
    '6ef63841878e65c68b6982cc20ab9133abc2814d',
}

const blobHash = (text: string) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(text)}\0`)
    .update(text)
    .digest('hex')

/** The failure line for a file: its name and a count, nothing else. */
function report(file: string, text: string, pinned = PINNED): string[] {
  const pin = pinned[file]
  if (pin === blobHash(text)) return []
  const count = countAddresses(file, text)
  if (!count) return []
  const why =
    pin === undefined
      ? ''
      : ' (changed since it was read in full, so it is scanned; read the new version before updating the hash)'
  return [`${file}: ${count}${why}`]
}

describe('test data and documents use made-up addresses (#3593)', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split('\0')
    .filter(f => IN_SCOPE.test(f) && !BINARY.test(f))

  it('scans the tracked fixtures, tests and documents', () => {
    expect(tracked.length).toBeGreaterThan(500)
    expect(tracked.filter(f => f.includes('fixtures/')).length).toBeGreaterThan(
      20
    )
  })

  it('finds no address outside the made-up ones', () => {
    const findings = tracked.flatMap(f =>
      report(f, readFileSync(resolve(ROOT, f), 'utf8'))
    )
    expect(findings).toEqual([])
  }, 30_000)

  // Samples are joined at run time, so this file does not trip its own scan.
  const street = ['12', 'Harbour', 'Road'].join(' ')
  const french = ['45,', 'rue', 'Lavigne'].join(' ')
  const bare = ['4321', 'Lavigne'].join(' ')

  it.each([
    ['a.json', JSON.stringify({ a: [{ Street: bare }] })],
    ['b.json', JSON.stringify({ Location: bare })],
    ['c.json', JSON.stringify({ note: `Hall<br>${french}` })],
    ['d.ts', `const x = {\n  street:\n    '${bare}',\n}`],
    ['e.md', `Meet at ${street}.`],
    ['f.csv', `1,"${french}",Ottawa`],
  ])('reports %s by file and count only', (file, text) => {
    expect(report(file, text)).toEqual([`${file}: 1`])
  })

  it('accepts a pinned file only while its bytes are the ones read', () => {
    const file = 'fixtures/pinned.json'
    const text = JSON.stringify({ Street: bare })
    const pinned = { [file]: blobHash(text) }
    expect(report(file, text, pinned)).toEqual([])
    expect(report(file, `${text}\n`, pinned)).toEqual([
      expect.stringMatching(/^fixtures\/pinned\.json: 1 \(changed since/),
    ])
  })

  it('hashes the way Git does', () => {
    const git = execFileSync('git', ['hash-object', '--stdin'], {
      input: 'café\n',
      encoding: 'utf8',
    }).trim()
    expect(blobHash('café\n')).toBe(git)
  })

  it.each([
    '123 Main St',
    '123 rue Principale',
    '45, 2e Avenue Exemple',
    'Zoom',
    'https://us02web.zoom.us/j/812',
  ])('accepts %j', value => {
    expect(report('a.json', JSON.stringify({ street: value }))).toEqual([])
  })
})
