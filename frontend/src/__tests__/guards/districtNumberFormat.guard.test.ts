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

function hits(path: string): string[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .flatMap((line, index) =>
      !COMMENT_LINE.test(line) && HAND_BUILT.test(line)
        ? [`${relative(frontend, path)}:${index + 1}`]
        : []
    )
}

describe('district names go through districtDisplayName', () => {
  it('has no hand-built "District <id>" text outside comments', () => {
    const found = ['src/pages', 'src/components', 'src/utils', 'src/hooks']
      .concat('src/services')
      .flatMap(dir => sourceFiles(join(frontend, dir)))
      .flatMap(hits)

    expect(found).toEqual([])
  })
})
