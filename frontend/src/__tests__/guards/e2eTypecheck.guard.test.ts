import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The Playwright smokes in e2e/ sit outside the base tsconfig, so a typo or an
// undefined name in one reached review unnoticed (#3551, from #3545).
const frontend = join(dirname(fileURLToPath(import.meta.url)), '../../..')
// typescript's exports map hides bin/tsc, so resolve the package.json instead.
const tsc = join(
  dirname(createRequire(import.meta.url).resolve('typescript/package.json')),
  'bin/tsc'
)

function typecheckScript(): string {
  const pkg = JSON.parse(readFileSync(join(frontend, 'package.json'), 'utf8'))
  return pkg.scripts.typecheck as string
}

function tsFilesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return tsFilesUnder(path)
    return entry.name.endsWith('.ts') ? [path] : []
  })
}

describe('e2e typecheck (#3551)', () => {
  it('runs in the frontend typecheck script, which pre-commit and CI call', () => {
    expect(typecheckScript()).toContain('e2e/tsconfig.json')
  })

  it('puts every e2e file and the Playwright config in the e2e project', () => {
    const listed = new Set(
      execFileSync(
        process.execPath,
        [tsc, '-p', 'e2e/tsconfig.json', '--listFilesOnly'],
        { cwd: frontend, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
      )
        .split('\n')
        .map(line => resolve(line.trim()))
    )
    const expected = [
      ...tsFilesUnder(join(frontend, 'e2e')),
      join(frontend, 'playwright.config.ts'),
    ]
    expect(expected.filter(file => !listed.has(file))).toEqual([])
  }, 60_000)
})
