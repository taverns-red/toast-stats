/**
 * Every district page hands its header a date prop (#3288).
 *
 * The header's date chip names the date on screen ("Nov 11, 2026 · latest")
 * only when the page passes `effectiveDate`; a page that leaves it out falls
 * back to "Latest in PY", which tells the reader nothing.
 *
 * Presence check only: this source scan sees that the prop is passed and is
 * not a literal `undefined`. It cannot tell whether the value is the date the
 * page fetched; that stays with each page's own tests. Rankings also hands
 * the same date to its tab, so the cards and the chip agree.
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

describe('district header date prop presence (#3288)', () => {
  it('finds the district pages that render the header', () => {
    expect(headerPages.length).toBeGreaterThanOrEqual(10)
  })

  it.each(headerPages.map(p => [p.file, p.src] as const))(
    '%s passes an effectiveDate prop (presence only)',
    (_file, src) => {
      const headers = src.match(/<DistrictDetailHeader[\s\S]*?\/>/g) ?? []
      expect(headers.length).toBeGreaterThan(0)
      for (const header of headers) {
        expect(header).toMatch(/effectiveDate=\{/)
        expect(header).not.toMatch(/effectiveDate=\{\s*undefined\s*\}/)
      }
    }
  )

  it('Rankings passes the header date to its tab (presence only)', () => {
    const rankings = headerPages.find(
      p => p.file === 'DistrictRankingsPage.tsx'
    )
    const header =
      rankings?.src.match(/<DistrictDetailHeader[\s\S]*?\/>/)?.[0] ?? ''
    const tab = rankings?.src.match(/<GlobalRankingsTab[\s\S]*?\/>/)?.[0] ?? ''
    const headerDate = header.match(/effectiveDate=\{([^}]*)\}/)?.[1]?.trim()
    expect(headerDate).toBeTruthy()
    expect(tab).toContain(`asOfDate={${headerDate}}`)
    expect(tab).toMatch(/snapshotDates=\{/)
  })
})
