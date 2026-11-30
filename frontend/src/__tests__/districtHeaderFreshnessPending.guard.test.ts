/**
 * Every district page holds the freshness pill's place while its dates load
 * (#3400).
 *
 * The pill arrives with the dates. On a page that doesn't pass
 * `freshnessPending`, the header's controls widen when it lands, the intro
 * beside them rewraps and the page below moves down. Clubs did this at
 * 1024px (CLS 0.144, #3288) until it passed the flag.
 *
 * Presence check only: this source scan sees that the prop is passed and is
 * not a literal `false` or `undefined`. Whether the value is the page's own
 * dates-pending flag stays with each page's tests (DistrictClubsPage.test.tsx,
 * "reserves the freshness pill slot while dates are pending").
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

describe('district header freshnessPending presence (#3400)', () => {
  it('finds the district pages that render the header', () => {
    expect(headerPages.length).toBeGreaterThanOrEqual(10)
  })

  it.each(headerPages.map(p => [p.file, p.src] as const))(
    '%s passes freshnessPending (presence only)',
    (_file, src) => {
      const headers = src.match(/<DistrictDetailHeader[\s\S]*?\/>/g) ?? []
      expect(headers.length).toBeGreaterThan(0)
      for (const header of headers) {
        expect(header).toMatch(/freshnessPending=\{/)
        expect(header).not.toMatch(
          /freshnessPending=\{\s*(undefined|false)\s*\}/
        )
      }
    }
  )
})
