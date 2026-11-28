import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* Phone club rows on the Division page show the whole member count and the
 * whole tier (#3309).
 *
 * Readers check the count against the 20-member threshold, so it must never
 * ellipsize, and "provisional" is the word the legend explains. Line 2 (health
 * and "N members") was too narrow for "· Distinguished, provisional" at 375
 * px, so a row with a tier gives it a third line (up to 82 px). Rows without a
 * tier keep the 56–64 px contract. jsdom cannot measure any of this.
 */

const DIVISION_ID = 'B'
const DIVISION = `/district/61/division/${DIVISION_ID}`
const ROW = 'ul[aria-label="Clubs"] [data-testid="mobile-row"]'
const TIER = /\b(Distinguished|Select|President|Smedley)\b/

/** Make the division's first club a provisional Distinguished club, the
 *  widest tier text. Tiers reset at the July rollover, so real data can have
 *  no tiered club for months; this keeps the tier row measured all year.
 *  Returns the club's name, which the test must then find with a tier. */
async function forceTier(page: Page): Promise<() => string> {
  let name = ''
  await page.route('**/analytics/district_61_analytics.json', async route => {
    const res = await fixtureFetch(route)
    const body = (await res.json()) as {
      data?: { allClubs?: Record<string, unknown>[] }
    }
    const club = body.data?.allClubs?.find(c => c['divisionId'] === DIVISION_ID)
    if (!club) {
      throw new Error(
        `forceTier: ${route.request().url()} has no club in Division ${DIVISION_ID}`
      )
    }
    club['distinguishedLevel'] = 'Distinguished'
    club['isProvisionallyDistinguished'] = true
    name = String(club['clubName'])
    await route.fulfill({
      status: res.status(),
      json: body,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  return () => name
}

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
      const forced = await forceTier(page)
      await open(page)
      const g = await measure(page)
      expect(g.docOverflow).toBeLessThanOrEqual(0)
      expect(forced(), 'the fixture marked a club').not.toBe('')
      const row = g.rows.find(r => r.text.startsWith(forced()))
      expect(row?.hasTier, `forced tier row for ${forced()}`).toBe(true)
      expect(row?.text).toMatch(/Distinguished, provisional/)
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
