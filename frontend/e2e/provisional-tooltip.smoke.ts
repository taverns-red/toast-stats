import { test, expect, type Page } from './fixtures/test'

/* The one tappable "provisional" tooltip on a page must open fully inside the
 * visible area: not past the viewport, not cut by a card that clips its
 * overflow, and without making the page scroll sideways. */

const PAGES = [
  '/',
  '/regions',
  '/region/5',
  '/district/61',
  '/district/61/divisions',
] as const

/** On a phone the district Overview's note is in the Distinguished sheet. */
async function openSheetIfNeeded(page: Page, path: string, width: number) {
  if (path !== '/district/61' || width >= 768) return
  await page
    .locator('[data-testid="district-hub-mobile"]:not(.district-hub--loading)')
    .waitFor({ state: 'visible', timeout: 30_000 })
  await page.getByTestId('district-hub-tile').nth(2).click()
}

for (const width of [375, 768]) {
  for (const path of PAGES) {
    test(`provisional tooltip stays visible on ${path} at ${width}px`, async ({
      page,
    }) => {
      test.setTimeout(90_000)
      await page.setViewportSize({ width, height: 812 })
      await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })
      await openSheetIfNeeded(page, path, width)

      const term = page
        .getByRole('button', { name: 'provisional', exact: true })
        .first()
      await term.waitFor({ state: 'visible', timeout: 30_000 })
      await term.evaluate(el => el.scrollIntoView({ block: 'center' }))
      const before = await page.evaluate(
        () => document.documentElement.scrollWidth
      )
      await term.click()
      const tip = page.getByRole('tooltip')
      await expect(tip).toBeVisible()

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
    })
  }
}
