import { test, expect, type Page } from './fixtures/test'

/* Phone club rows on the Division page show the whole member count and the
 * whole tier (#3309).
 *
 * Readers check the count against the 20-member threshold, so it must never
 * ellipsize, and "provisional" is the word the legend explains. Line 2 (health
 * and "N members") was too narrow for "· Distinguished, provisional" at 375
 * px, so a row with a tier gives it a third line (up to 82 px). Rows without a
 * tier keep the 56–64 px contract. jsdom cannot measure any of this.
 */

const DIVISION = '/district/61/division/B'
const ROW = 'ul[aria-label="Clubs"] [data-testid="mobile-row"]'
const TIER = /\b(Distinguished|Select|President|Smedley)\b/

async function open(page: Page): Promise<void> {
  await page.goto(DIVISION, { waitUntil: 'networkidle', timeout: 60_000 })
  await page.locator(ROW).first().waitFor({ state: 'visible', timeout: 30_000 })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

interface RowGeometry {
  text: string
  hasTier: boolean
  clipped: string[]
  height: number
  /** px the body spills past the row's padding box (0 when it fits). */
  spill: number
}

function measure(page: Page) {
  return page.evaluate(
    ([sel, tierSrc]) => {
      const tier = new RegExp(tierSrc)
      const rows: RowGeometry[] = Array.from(document.querySelectorAll(sel))
        .filter(el => el.getBoundingClientRect().height > 0)
        .map(row => {
          const parts = Array.from(
            row.querySelectorAll<HTMLElement>(
              '.mobile-row__meta, .mobile-row__meta *, .mobile-row__line3, .mobile-row__line3 *'
            )
          )
          return {
            text: row.textContent ?? '',
            // Joined with a space: adjacent lines' textContent runs together.
            hasTier: tier.test(
              Array.from(
                row.querySelectorAll('.mobile-row__meta, .mobile-row__line3')
              )
                .map(el => el.textContent ?? '')
                .join(' ')
            ),
            clipped: parts
              .filter(el => el.scrollWidth > el.clientWidth + 0.5)
              .map(el => `${el.className}: ${el.textContent}`),
            height: Math.round(row.getBoundingClientRect().height),
            spill: (() => {
              const r = row.getBoundingClientRect()
              const cs = getComputedStyle(row)
              const b = (
                row.querySelector('.mobile-row__body') as HTMLElement
              ).getBoundingClientRect()
              const top = r.top + parseFloat(cs.paddingTop) - b.top
              const bottom =
                b.bottom - (r.bottom - parseFloat(cs.paddingBottom))
              return Math.max(0, Math.round(Math.max(top, bottom) * 10) / 10)
            })(),
          }
        })
      return {
        docOverflow: document.documentElement.scrollWidth - window.innerWidth,
        rows,
      }
    },
    [ROW, TIER.source] as const
  )
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [320, 375]) {
    test(`division phone rows show the whole count and tier at ${width}px (${theme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme: theme })
      await page.setViewportSize({ width, height: 844 })
      await open(page)
      const g = await measure(page)
      expect(g.docOverflow).toBeLessThanOrEqual(0)
      const tiered = g.rows.filter(r => r.hasTier)
      expect(tiered.length, 'a row with a tier to check').toBeGreaterThan(0)
      for (const r of g.rows) {
        const rc = JSON.stringify(r)
        expect(r.text, rc).toMatch(/\d+ members?/)
        expect(r.clipped, rc).toEqual([])
        expect(r.height, rc).toBeGreaterThanOrEqual(56)
        expect(r.height, rc).toBeLessThanOrEqual(r.hasTier ? 82 : 64)
        // The 82 px cap must hold the lines, not squeeze them past the
        // padding (line 2 counts 20 px, as in #2335).
        if (r.hasTier) expect(r.spill, rc).toBeLessThanOrEqual(0.5)
      }
    })
  }
}
