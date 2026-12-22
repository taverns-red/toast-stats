/**
 * Test data and documents must use made-up addresses and phone numbers, and
 * fixtures hold no coordinate finer than we publish (#3593). Some meeting
 * streets are home addresses, and this repository and its CI logs are public,
 * so a failure gives only the file and a count, never the text it found.
 *
 * Not checked: postal codes, address formats other than English and French,
 * and addresses split over lines.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { gitEnv } from './gitEnv'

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
const ALLOWED_PHRASES = ['999th St', '9 W 9th St', '1234 56th Ave']

const IN_SCOPE =
  /(^|\/)(__tests__|__fixtures__|__snapshots__|fixtures|cdn-fixtures|testdata|mocks|test-utils|e2e)\/|\.(test|spec|smoke)\.[cm]?[jt]sx?$|^(docs|tasks)\/|\.(md|mdx|csv|tsv)$/
const FIXTURE =
  /(^|\/)(__fixtures__|__snapshots__|fixtures|cdn-fixtures|testdata|mocks)\//
const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|woff2?|pdf|mp4|pbf|pmtiles|gz)$/

/** `Road` also as `road` and `ROAD`. */
const anyCase = (w: string) =>
  [...w].map(c => `[${c.toUpperCase()}${c.toLowerCase()}]`).join('')

// A numbered step or sprint is prose, not a building number.
const NUMBER = String.raw`(?<!\b(?:Step|Phase|Part|Sprint|Lesson|Section|Chapter)[ \t])\b\d{1,6}[A-Za-z]?,?[ \t]+`
const WORD = String.raw`(?:\d+(?:st|nd|rd|th)|[A-ZÀ-Ý][\p{L}\p{N}'’.-]*)`
const SUFFIX = `(?:${[
  'St Street Ave Avenue Rd Road Blvd Boulevard Dr Drive Lane Ln Way Court Ct',
  'Crescent Cres Parkway Pkwy Highway Hwy Place Pl Terrace Circle Driveway',
  'Square Trail',
]
  .join(' ')
  .split(' ')
  .map(anyCase)
  // Capitals only: "June close" is how this repo names a month end.
  .concat('Close', 'CLOSE')
  .join('|')})\\b`
const FRENCH_KIND = String.raw`(?:[Bb]oulevard|[Bb]oul\.|[Cc]hemin|[Aa]venue|Ave\.?|Av\.|Rte|[Mm]ontée|[Pp]lace)`
const ARTICLES = String.raw`[ \t]+(?:(?:de|des|du|la)[ \t]+|l['’])*`
const ORDINAL = String.raw`(?:\d+e[ \t]+)?`
/** After these, a name counts even in lower case. */
const ANY_NAME = String.raw`(?:[Rr]ue|RUE|[Cc][ôo]te)`

const ADDRESS_PATTERNS = [
  new RegExp(`${NUMBER}(?:${WORD}[ \\t]+){1,4}?${SUFFIX}`, 'gu'),
  new RegExp(
    `${NUMBER}${ORDINAL}${FRENCH_KIND}${ARTICLES}${WORD}(?:[ \\t]+${WORD})?`,
    'gu'
  ),
  new RegExp(
    `${NUMBER}${ORDINAL}${ANY_NAME}${ARTICLES}\\p{L}[\\p{L}'’-]*(?:[ \\t]+${WORD})?`,
    'gu'
  ),
]

/** A value under a street key, whatever its shape. */
const STREET_ASSIGNMENT =
  /\b(?:street|address(?:_?line_?\d)?)["']?[ \t]*[:=][ \t]*(["'`])((?:(?!\1).)*)\1/gi
/** The same in YAML, where the value needs no quotes. */
const YAML_STREET =
  /^[ \t]*(?:-[ \t]+)?(?:street|address(?:_?line_?\d)?)[ \t]*:[ \t]+([^"'\s{[|>&*][^#\n]*)/gim
const STREET_KEY = /^(?:street|address(?:_?line_?\d)?)$/i
/** A free-text place that opens with a building number. */
const PLACE_OPENING = /(?:^|<br\s*\/?>)\s*\d{2,6},?[ \t]+[A-ZÀ-Ý][^,<]*/gu

const word = (w: string) => new RegExp(`(?<![\\p{L}])${w}(?![\\p{L}])`, 'iu')
const INVENTED = INVENTED_STREET_WORDS.map(word)

const isInvented = (candidate: string) =>
  INVENTED.some(re => re.test(candidate)) ||
  ALLOWED_PHRASES.some(p => candidate.includes(p))

const plain = (text: string) =>
  text
    .replace(/(?:https?:\/\/|bit\.ly\/|zoom\.us\/)\S*/gi, ' ')
    .replace(/&nbsp;|[\u00a0\u2007\u202f]/g, ' ')

// An invented word excuses the street it names, never the text after it.
function hasAddress(text: string): boolean {
  const clean = plain(text)
  return ADDRESS_PATTERNS.some(pattern =>
    [...clean.matchAll(pattern)].some(match => !isInvented(match[0]))
  )
}

/** A street value with a number in it that is not made up. */
function hasRealStreetValue(value: string): boolean {
  const clean = plain(value).replace(
    /^\s*(?:suite|ste\.?|unit|apt\.?|bureau|room|#)[ \t]*[\w-]+[ \t]*[,;-]?[ \t]*/i,
    ''
  )
  const number =
    /^\s*\d+[A-Za-z]?(?:-\d+)?,?[ \t]+(?=\p{L}|\d+(?:e|st|nd|rd|th))/u.exec(
      clean
    )
  if (!number) return false
  const name = clean.slice(number[0].length).split(/[,;<(]| [-–] /)[0]!
  return !isInvented(number[0] + name)
}

function hasRealPlaceOpening(value: string): boolean {
  return [...plain(value).matchAll(PLACE_OPENING)].some(m => !isInvented(m[0]))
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
          (STREET_KEY.test(key) && hasRealStreetValue(v)) ||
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
  const joined = text.replace(/:[ \t]*\n[ \t]*/g, m => m.replace(/\n/g, ' '))
  for (const m of joined.matchAll(STREET_ASSIGNMENT)) {
    if (hasRealStreetValue(m[2]!)) out.add(lineOf(m.index))
  }
  if (/\.(ya?ml|mdx?)$/.test(file)) {
    for (const m of text.matchAll(YAML_STREET)) {
      if (hasRealStreetValue(m[1]!)) out.add(lineOf(m.index))
    }
  }
  return out.size
}

/**
 * Toastmasters International's own published numbers (renewals line, and the
 * head office numbers on its saved error page). Exact values, digits only.
 */
const PUBLISHED_PHONES = ['17204395050', '9498588255', '9498581207']

const PHONE_PATTERNS = [
  /(?<![\w.-])(?:\+?1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}(?![\w-])/g,
  /(?<![\w+\\])\+\d[\d ().-]{6,18}\d/g,
  /(?<=\b(?:phone|tel|fax|mobile|telephone)(?:number)?["']?[ \t]*[:=][ \t]*["'`]?)\+?[\d(][\d ().-]{5,18}\d/gi,
]

/** 555 numbers and runs of zeros cannot ring anyone. */
function isPlaceholderPhone(number: string): boolean {
  const digits = number.replace(/\D/g, '')
  if (PUBLISHED_PHONES.includes(digits) || /^\d{0,3}0{7,}$/.test(digits))
    return true
  if (/^1?555/.test(digits)) return true
  const nanp = /^1?(\d{3})(\d{3})\d{4}$/.exec(digits)
  if (nanp) return nanp[1] === '555' || nanp[2] === '555'
  return digits.includes('555')
}

function countPhones(text: string): number {
  const clean = text.replace(/&nbsp;|[\u00a0\u2007\u202f]/g, ' ')
  const found = new Set<number>()
  for (const pattern of PHONE_PATTERNS) {
    for (const m of clean.matchAll(pattern)) {
      // Keyed by where it ends, so two patterns count one number once.
      if (!isPlaceholderPhone(m[0])) found.add(m.index + m[0].length)
    }
  }
  return found.size
}

/** A latitude or longitude with more decimals than the builder publishes. */
const FINE_COORDINATES = [
  /\b(?:lat|lng|lon|latitude|longitude)["']?\s*[:=]\s*-?\d+\.\d{4,}/gi,
  /["']coordinates["']\s*:\s*\[\s*-?\d+\.\d{4,}/g,
  /["']\w+["']\s*,\s*-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/g,
]

const countCoordinates = (file: string, text: string) =>
  FIXTURE.test(file)
    ? FINE_COORDINATES.reduce((n, re) => n + [...text.matchAll(re)].length, 0)
    : 0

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

/** The failure lines for a file: its name and a count, nothing else. */
function report(file: string, text: string, pinned = PINNED): string[] {
  const pin = pinned[file]
  if (pin === blobHash(text)) return []
  const why =
    pin === undefined
      ? ''
      : ' (changed since it was read in full, so it is scanned; read the new version before updating the hash)'
  return [
    [countAddresses(file, text), ''],
    [countPhones(text), ' phone numbers'],
    [countCoordinates(file, text), ' coordinates over 3 decimals'],
  ]
    .filter(([count]) => count)
    .map(([count, what]) => `${file}: ${count}${what}${why}`)
}

describe('test data and documents use made-up addresses (#3593)', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    env: gitEnv(),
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

  it('finds only made-up addresses, phones and published precision', () => {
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

  const flat = (...parts: string[]) => parts.join(' ')
  const lavigne = (...suffix: string[]) => flat('12', 'Lavigne', ...suffix)

  it.each([
    ['lower-case street word', 'a.md', lavigne('road')],
    ['all-caps street word', 'a.md', lavigne('AVENUE')],
    ['Square', 'a.md', lavigne('Square')],
    ['Trail', 'a.md', lavigne('Trail')],
    ['Close', 'a.md', lavigne('Close')],
    ['Pl', 'a.md', lavigne('Pl')],
    ['French place', 'a.md', flat('45', 'place', 'Lavigne')],
    ['côte', 'a.md', flat('45', 'côte', 'Lavigne')],
    ['Av.', 'a.md', flat('45', 'Av.', 'Lavigne')],
    ['lower-case name', 'a.md', flat('45', 'rue', 'lavigne')],
    ['non-breaking spaces', 'a.md', ['12', 'Lavigne', 'Road'].join('\u00a0')],
    ['&nbsp;', 'a.md', ['12', 'Lavigne', 'Road'].join('&nbsp;')],
    ['unquoted YAML', 'fixtures/a.yml', `street: ${bare}`],
    ['addressLine1', 'a.json', JSON.stringify({ addressLine1: bare })],
    ['address', 'a.json', JSON.stringify({ address: bare })],
    ['suite first', 'a.json', JSON.stringify({ Street: `Suite 2, ${bare}` })],
    [
      'invented word after the street',
      'a.md',
      `${lavigne('Road')} Example Hall`,
    ],
    [
      'invented word after the value',
      'a.json',
      JSON.stringify({ Street: `${bare}, Example Hall` }),
    ],
  ])('reports an address: %s', (_name, file, text) => {
    expect(report(file, text)).toEqual([`${file}: 1`])
  })

  it.each(['Step 2 Google Drive', 'the 2026 June close'])(
    'does not take %j for an address',
    text => {
      expect(report('a.md', text)).toEqual([])
    }
  )

  const phone = (...parts: string[]) => parts.join('-')

  it.each([
    phone('613', '234', '5678'),
    `(613) ${phone('234', '5678')}`,
    ['+44', '20', '7946', '0958'].join(' '),
    `phone: '${['613234', '5678'].join('')}'`,
  ])('reports a phone number that could ring', text => {
    expect(report('a.md', text)).toEqual(['a.md: 1 phone numbers'])
  })

  it.each([
    '613-555-0100',
    '+16135550000',
    'phone: 000-000-0000',
    '+1 720-439-5050',
  ])('accepts the phone number %j', text => {
    expect(report('a.md', text)).toEqual([])
  })

  const fine = ['45', '12345'].join('.')

  it.each([
    `{"lat":${fine},"lng":-75.5}`,
    `{"coordinates":[${fine},-75.5]}`,
    `{"points":[["9",${fine},${fine}]]}`,
  ])('reports a fine coordinate in a fixture only', text => {
    const [first] = report('fixtures/a.json', text)
    expect(first).toMatch(/^fixtures\/a\.json: \d coordinates over 3 decimals$/)
    expect(report('a.test.ts', text)).toEqual([])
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
      env: gitEnv(),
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
