import { test, expect, type Locator, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* The one tappable "provisional" tooltip on a page must open fully inside the
 * visible area: not past the viewport, not cut by a card that clips its
 * overflow, and without making the page scroll sideways. */

const PAGES = [
  '/',
  '/regions',
  '/region/5',
  '/district/61',
  '/district/61/divisions',
  '/district/61/division/A',
  '/district/61/changes',
] as const

/** On a phone the district Overview's note is in the Distinguished sheet. */
async function openSheetIfNeeded(page: Page, path: string, width: number) {
  if (path !== '/district/61' || width >= 768) return
  await page
    .locator('[data-testid="district-hub-mobile"]:not(.district-hub--loading)')
    .waitFor({ state: 'visible', timeout: 30_000 })
  await page.getByTestId('district-hub-tile').nth(2).click()
}

type Json = Record<string, unknown>

/* Some pages only explain "provisional" while a club is provisional, which
 * live data is not all year: add one to every published count. */
function addProvisional(node: unknown): void {
  if (!node || typeof node !== 'object') return
  const obj = node as Json
  const tiers = obj['byTier'] as Record<string, Json> | undefined
  const tier = tiers?.['distinguished']
  if (tier) {
    obj['provisional'] = Number(obj['provisional']) + 1
    tier['provisional'] = Number(tier['provisional']) + 1
  }
  Object.values(obj).forEach(addProvisional)
}

async function routeProvisionalCounts(page: Page) {
  await page.route('**/analytics/district_61_analytics.json', async route => {
    const res = await fixtureFetch(route)
    const json = (await res.json()) as Json
    addProvisional(json)
    await route.fulfill({
      status: res.status(),
      json,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
}

/** Open `term`'s tooltip and check it shows whole, then close it. */
async function checkTooltip(page: Page, term: Locator) {
  await term.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const before = await page.evaluate(() => document.documentElement.scrollWidth)
  await term.click()
  const tip = page.getByRole('tooltip')
  await expect(tip).toBeVisible()
  // The tooltip sits over or under its word, not off to one side.
  const word = (await term.boundingBox())!
  const panel = (await tip.boundingBox())!
  const middle = word.x + word.width / 2
  expect(panel.x).toBeLessThanOrEqual(middle)
  expect(panel.x + panel.width).toBeGreaterThanOrEqual(middle)
  const result = await tip.evaluate(el => {
    const r = el.getBoundingClientRect()
    const inset = 4
    const corners = [
      [r.left + inset, r.top + inset],
      [r.right - inset, r.top + inset],
      [r.left + inset, r.bottom - inset],
      [r.right - inset, r.bottom - inset],
    ] as const
    return {
      left: r.left,
      right: r.right,
      viewport: document.documentElement.clientWidth,
      hidden: corners.filter(([x, y]) => {
        const hit = document.elementFromPoint(x, y)
        return !hit || !el.contains(hit)
      }).length,
      scrollWidth: document.documentElement.scrollWidth,
    }
  })
  expect(result.left).toBeGreaterThanOrEqual(0)
  expect(result.right).toBeLessThanOrEqual(result.viewport)
  expect(result.hidden, 'tooltip corners cut off or covered').toBe(0)
  expect(result.scrollWidth, 'the page grew sideways').toBeLessThanOrEqual(
    before
  )
  await page.keyboard.press('Escape')
  await expect(tip).toBeHidden()
}

for (const width of [375, 768, 1280]) {
  for (const path of PAGES) {
    test(`provisional tooltip stays visible on ${path} at ${width}px`, async ({
      page,
    }) => {
      test.setTimeout(90_000)
      await routeProvisionalCounts(page)
      await page.setViewportSize({ width, height: 812 })
      await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })
      await openSheetIfNeeded(page, path, width)

      const terms = page.getByRole('button', {
        name: 'provisional',
        exact: true,
      })
      await terms.first().waitFor({ state: 'visible', timeout: 30_000 })
      for (const term of await terms.all()) {
        if (await term.isVisible()) await checkTooltip(page, term)
      }
    })
  }
}
