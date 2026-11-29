/**
 * Every district page hands its header the date on screen (#3288).
 *
 * The header's date chip names that date ("Nov 11, 2026 · latest") only when
 * the page passes `effectiveDate`; a page that leaves it out falls back to
 * "Latest in PY", which tells the reader nothing. The page knows the date it
 * fetches, so it passes it down (R3) and the header never works it out.
 *
 * Source guard, not a page mount (R22).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

const pagesDir = join(__dirname, '../pages')
const headerPages = readdirSync(pagesDir)
  .filter(f => f.endsWith('.tsx'))
  .map(f => ({
    file: f,
    src: stripComments(readFileSync(join(pagesDir, f), 'utf-8')),
  }))
  .filter(p => p.src.includes('<DistrictDetailHeader'))

describe('district header resolved date wiring (#3288)', () => {
  it('finds the district pages that render the header', () => {
    expect(headerPages.length).toBeGreaterThanOrEqual(10)
  })

  it.each(headerPages.map(p => [p.file, p.src] as const))(
    '%s passes the date on screen as effectiveDate',
    (_file, src) => {
      const headers = src.match(/<DistrictDetailHeader[\s\S]*?\/>/g) ?? []
      expect(headers.length).toBeGreaterThan(0)
      for (const header of headers) {
        expect(header).toMatch(/effectiveDate=\{/)
        expect(header).not.toMatch(/effectiveDate=\{\s*undefined\s*\}/)
      }
    }
  )
})
