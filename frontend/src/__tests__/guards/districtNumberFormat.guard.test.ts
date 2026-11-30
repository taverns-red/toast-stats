import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const frontend = join(dirname(fileURLToPath(import.meta.url)), '../../..')
// TI ids are zero-padded ("09"), so text built as `District ${id}` reads
// "District 09" beside "District 9" elsewhere (#3136). Every district name a
// reader sees goes through `districtDisplayName` from shared-contracts.
const HAND_BUILT = /\bDistrict \$\{|\bDistrict \{|'District ' \+|"District " \+/
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|\{\/\*)/

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    if (name === '__tests__') return []
    const path = join(directory, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    if (!/\.tsx?$/.test(name) || /\.(?:test|stories)\./.test(name)) return []
    return [path]
  })
}

// Prettier's wrap of `District {id}`: the id opens the next line.
const WRAPPED_WORD = /\bDistrict\{' '\}\s*$/
const STARTS_WITH_EXPRESSION = /^\s*\{/

/** 1-based line numbers of hand-built "District <id>" text in a source. */
function handBuiltLines(source: string): number[] {
  const lines = source.split('\n')
  return lines.flatMap((line, index) => {
    if (COMMENT_LINE.test(line)) return []
    const wrapped =
      WRAPPED_WORD.test(line) &&
      STARTS_WITH_EXPRESSION.test(lines[index + 1] ?? '')
    return HAND_BUILT.test(line) || wrapped ? [index + 1] : []
  })
}

function hits(path: string): string[] {
  return handBuiltLines(readFileSync(path, 'utf8')).map(
    line => `${relative(frontend, path)}:${line}`
  )
}

// A stored `districtName` reads "District 09", so printing it raw beside a
// formatted id says the district twice in two spellings.
const INTERPOLATION = /\$\{([^{}]*)\}/g

function rawNameBesideFormatted(path: string): string[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line, index) => {
      if (COMMENT_LINE.test(line) || !line.includes('districtDisplayName('))
        return []
      const raw = [...line.matchAll(INTERPOLATION)].some(
        ([, body]) =>
          /\bdistrictName\b/.test(body!) &&
          !body!.includes('districtDisplayName(')
      )
      return raw ? [`${relative(frontend, path)}:${index + 1}`] : []
    })
}

const scanned = () =>
  ['src/pages', 'src/components', 'src/utils', 'src/hooks']
    .concat('src/services')
    .flatMap(dir => sourceFiles(join(frontend, dir)))

describe('district names go through districtDisplayName', () => {
  // Prettier wraps long JSX as `District{' '}` with the id on the next line.
  it('catches "District" whose id Prettier moved to the next line', () => {
    const wrapped = [
      '<p>',
      "  District{' '}",
      '  {districtId} is in no region',
      '</p>',
    ].join('\n')
    expect(handBuiltLines(wrapped)).toEqual([2])
  })

  it('leaves a wrapped "District" alone when no id follows', () => {
    const prose = ['<p>', "  District{' '}", '  leaders can print it', '</p>']
    expect(handBuiltLines(prose.join('\n'))).toEqual([])
  })

  it('has no hand-built "District <id>" text outside comments', () => {
    expect(scanned().flatMap(hits)).toEqual([])
  })

  it('never prints a raw districtName beside a formatted district', () => {
    expect(scanned().flatMap(rawNameBesideFormatted)).toEqual([])
  })
})
