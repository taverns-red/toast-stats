import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The Playwright smokes in e2e/ sit outside the base tsconfig, so a typo or an
// undefined name in one reached review unnoticed (#3551, from #3545).
const frontend = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const e2eConfig = join(frontend, 'e2e/tsconfig.json')

function typecheckScript(): string {
  const pkg = JSON.parse(readFileSync(join(frontend, 'package.json'), 'utf8'))
  return pkg.scripts.typecheck as string
}

describe('e2e typecheck (#3551)', () => {
  it('runs in the frontend typecheck script, which pre-commit and CI call', () => {
    expect(typecheckScript()).toContain('e2e/tsconfig.json')
  })

  it('has a config that covers every smoke', () => {
    const config = JSON.parse(readFileSync(e2eConfig, 'utf8'))
    expect(config.include).toContain('./**/*.ts')
  })

  it('reports an undefined name in a smoke', () => {
    const directory = mkdtempSync(join(frontend, '.tmp-e2e-typecheck-'))
    try {
      writeFileSync(
        join(directory, 'tsconfig.json'),
        JSON.stringify({
          extends: '../e2e/tsconfig.json',
          include: ['./*.ts'],
        })
      )
      writeFileSync(
        join(directory, 'undefined-name.smoke.ts'),
        'export const same = (id: string) => id === CLUB_ID\n'
      )
      let output = ''
      try {
        execFileSync(
          join(frontend, 'node_modules/.bin/tsc'),
          ['--noEmit', '-p', directory],
          { encoding: 'utf8', stdio: 'pipe' }
        )
      } catch (error) {
        output = String((error as { stdout?: string }).stdout ?? '')
      }
      expect(output).toContain("TS2304: Cannot find name 'CLUB_ID'")
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }, 60_000)
})
