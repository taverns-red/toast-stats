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
  // Gap rows are set in mono and the legend word in italics.
  await expect(tip).toHaveCSS('font-style', 'normal')
  await expect(tip).not.toHaveCSS('font-family', /mono/i)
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

/* The club page and clubs table (#3642). Make every club a provisional
 * Distinguished club that has met its tier, so each surface draws the word
 * whatever the month. */
const CLUB_PAGE = '/district/61/club/7238597'
const CLUBS_TABLE = '/district/61/clubs'
const PHONE_LIST = '/district/61/division/B'

type Club = Record<string, unknown> & {
  membershipTrend?: { count: number }[]
  dcpGoalsTrend?: { goalsAchieved: number }[]
}

async function routeProvisionalClubs(page: Page) {
  await page.route('**/analytics/district_61_analytics.json', async route => {
    const res = await fixtureFetch(route)
    const json = (await res.json()) as { data?: { allClubs?: Club[] } }
    for (const club of json.data?.allClubs ?? []) {
      club['distinguishedLevel'] = 'Distinguished'
      club['isProvisionallyDistinguished'] = true
      club['cspSubmitted'] = true
      const members = club.membershipTrend?.at(-1)
      if (members) members.count = 22
      const goals = club.dcpGoalsTrend?.at(-1)
      if (goals) goals.goalsAchieved = 5
    }
    await route.fulfill({
      status: res.status(),
      json,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
}

async function open(page: Page, path: string, width: number) {
  await routeProvisionalClubs(page)
  await page.setViewportSize({ width, height: 812 })
  await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })
}

/** Hover a row's word: the panel shows whole, stays when the pointer moves
 *  onto it, and leaves with the mouse. */
async function checkHover(page: Page, word: Locator) {
  await word.evaluate(el => el.scrollIntoView({ block: 'center' }))
  const before = await page.evaluate(() => document.documentElement.scrollWidth)
  await word.hover()
  const tip = page.getByRole('tooltip')
  await expect(tip).toBeVisible()
  const panel = (await tip.boundingBox())!
  const viewport = page.viewportSize()!
  expect(panel.x).toBeGreaterThanOrEqual(0)
  expect(panel.x + panel.width).toBeLessThanOrEqual(viewport.width)
  expect(panel.y).toBeGreaterThanOrEqual(0)
  expect(panel.y + panel.height).toBeLessThanOrEqual(viewport.height)
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth)
  ).toBeLessThanOrEqual(before)
  await tip.hover()
  await expect(tip).toBeVisible()
  // Gap rows are set in mono and the legend word in italics.
  await expect(tip).toHaveCSS('font-style', 'normal')
  await expect(tip).not.toHaveCSS('font-family', /mono/i)
  await page.mouse.move(0, 0)
  await expect(tip).toBeHidden()
}

for (const width of [375, 768, 1280]) {
  test(`every "provisional" on the club page explains itself at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await open(page, CLUB_PAGE, width)
    const terms = page.getByRole('button', { name: /^provisional$/i })
    // The hero chip, the DCP Status level and its gap row.
    await expect(terms).toHaveCount(3, { timeout: 30_000 })
    for (const term of await terms.all()) await checkTooltip(page, term)
  })

  test(`the clubs table legend explains "provisional" at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await open(page, CLUBS_TABLE, width)
    const term = page.getByRole('button', { name: 'Provisional', exact: true })
    await term.waitFor({ state: 'visible', timeout: 30_000 })
    await checkTooltip(page, term)
  })
}

for (const width of [768, 1280]) {
  test(`the Tier column explains "provisional" on hover at ${width}px`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await open(page, CLUBS_TABLE, width)
    const row = page
      .getByRole('row')
      .filter({ has: page.locator('.dt-tier__provisional') })
      .first()
    await row.waitFor({ state: 'visible', timeout: 30_000 })
    const word = row
      .locator('.dt-tier__provisional')
      .getByText('provisional', { exact: true })
    await checkHover(page, word)
    await row.locator('a.clubs-name-link').first().click()
    await expect(page).toHaveURL(/\/district\/61\/club\/\d+/)
  })
}

test('a phone club row explains on hover and still opens the club at 375px', async ({
  page,
}) => {
  test.setTimeout(90_000)
  await open(page, PHONE_LIST, 375)
  const word = page
    .locator('ul[aria-label="Clubs"] [data-testid="mobile-row"]')
    .getByText('provisional', { exact: true })
    .first()
  await word.waitFor({ state: 'visible', timeout: 30_000 })
  await checkHover(page, word)
  await word.click()
  await expect(page).toHaveURL(/\/district\/61\/club\/\d+/)
})
