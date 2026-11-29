import { test, expect, type Page } from './fixtures/test'
import { ACTION_LIST_COLLAPSE_STORAGE_NAME } from '../src/utils/actionListData'
import { storageKey } from '../src/utils/localStorageStore'

/* The first action on the phone Action List sits above the fold (#3290).
 *
 * A collapsed first section hid every row on load: with officer training
 * leading (collapsed by default) the first row started at y=585 of 667 at
 * 375, behind the 56 px section bar. A collapsed first section now shows its
 * top three rows. "Above the fold" means the whole row clears the section
 * bar, not just its top edge inside the window.
 *
 * Seasonal order decides which section leads, and fixture dates can't pin
 * the training round open, so the collapsed case is the viewer's stored
 * collapse preference with every section closed. */

const PAGE = '/district/61/action-list?date=2026-08-15'
const ROW = '[data-testid="mobile-row"]'
const COLLAPSE_KEY = storageKey(ACTION_LIST_COLLAPSE_STORAGE_NAME)
const ALL_CLOSED = {
  'action-csp': false,
  'action-training': false,
  'action-close': false,
  'action-visits': false,
  'action-intervention': false,
}

async function load(page: Page): Promise<void> {
  await page.goto(PAGE, { waitUntil: 'networkidle', timeout: 60_000 })
  await page.locator('.action-list-section').first().waitFor()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

/** The first visible phone row's box, and where the usable window ends. */
function firstRow(page: Page) {
  return page.evaluate(sel => {
    const row = Array.from(document.querySelectorAll(sel)).find(
      el => el.getBoundingClientRect().height > 0
    )
    const bar = document.querySelector('[data-testid="district-section-bar"]')
    const barTop = bar?.getBoundingClientRect().top ?? window.innerHeight
    const r = row?.getBoundingClientRect()
    return {
      found: !!row,
      top: r ? Math.round(r.top) : null,
      bottom: r ? Math.round(r.bottom) : null,
      fold: Math.round(Math.min(window.innerHeight, barTop)),
    }
  }, ROW)
}

for (const theme of ['light', 'dark'] as const) {
  test(`first action row is above the fold with the first section collapsed at 375x667 (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript(
      ([key, value]) => window.localStorage.setItem(key, value),
      [COLLAPSE_KEY, JSON.stringify(ALL_CLOSED)] as const
    )
    await page.emulateMedia({ colorScheme: theme })
    await page.setViewportSize({ width: 375, height: 667 })
    await load(page)
    const g = await firstRow(page)
    const ctx = JSON.stringify(g)
    expect(g.found, ctx).toBe(true)
    expect(g.bottom!, ctx).toBeLessThanOrEqual(g.fold)
  })
}

test('first action row is above the fold by default at 375x667', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await load(page)
  const g = await firstRow(page)
  const ctx = JSON.stringify(g)
  expect(g.found, ctx).toBe(true)
  expect(g.bottom!, ctx).toBeLessThanOrEqual(g.fold)
})
