import { test, expect, type Page } from './fixtures/test'
import { relayCdnRead } from './helpers/cdnFixtures'
import { reportCls, type ClsShiftEntry } from './helpers/clsReport'

/* "Recent changes" on a club page holds its height while its feed loads
 * (#3516).
 *
 * The panel swaps three skeleton rows for the club's change feed when it nears
 * the viewport. The feed read is held here, the reader scrolls past the panel
 * to the standing card below it, and only then is the read released. Whatever
 * height the loaded feed takes, nothing below the panel may move: page CLS
 * from release on stays within the budget, at 360, 768 and 1280px, in light
 * and dark. (Before the fix the panel grew 199px to 518px at 360px, and the
 * card below it moved 319px whenever scroll anchoring missed it, CLS 0.017.)
 *
 * `layout-shift` is Chromium-only, so WebKit skips the CLS checks. Shifts
 * whose every moving node sits inside the mini-map panel are left out: its
 * map loads on its own, as in club-standing-card.smoke.ts.
 */

const CLUB = '/district/61/club/7238597'
const WIDTHS = [360, 768, 1280] as const
const SCHEMES = ['light', 'dark'] as const
const CLS_BUDGET = 0.01
const CHANGES = '.club-changes'
const BELOW = '[data-testid="club-standing"]'
const MINIMAP = '.club-minimap'

declare global {
  interface Window {
    __changesShifts?: ClsShiftEntry[]
    __changesCls?: number
  }
}

const INSTALL_PROBE = ({ minimap }: { minimap: string }) => {
  window.__changesShifts = []
  window.__changesCls = 0
  try {
    new PerformanceObserver(list => {
      for (const raw of list.getEntries()) {
        const e = raw as PerformanceEntry & {
          hadRecentInput: boolean
          value: number
          sources?: {
            node?: Node | null
            previousRect: DOMRectReadOnly
            currentRect: DOMRectReadOnly
          }[]
        }
        if (e.hadRecentInput) continue
        const moved = (e.sources ?? []).filter(
          (s): s is typeof s & { node: Element } => s.node instanceof Element
        )
        const minimapOnly =
          moved.length > 0 &&
          moved.every(s => {
            const panel = s.node.closest(minimap)
            return panel !== null && panel !== s.node
          })
        if (minimapOnly) continue
        window.__changesCls = (window.__changesCls ?? 0) + e.value
        window.__changesShifts?.push({
          t: Math.round(e.startTime),
          value: e.value,
          sources: moved.map(
            s =>
              `${s.node.tagName}.${s.node.className.toString().split(' ').join('.')} ` +
              `dy ${Math.round(s.currentRect.top - s.previousRect.top)} ` +
              `dh ${Math.round(s.currentRect.height - s.previousRect.height)}`
          ),
        })
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {
    // WebKit has no layout-shift entries; the CLS checks are skipped there.
  }
}

/** Holds the feed's snapshot reads until `release()`. The page reads the
 *  district snapshot for its own date first (the feed waits for the hero), so
 *  that one passes; every other dated snapshot is the feed's. */
async function holdFeedReads(page: Page): Promise<{ release: () => void }> {
  let release = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  let pageRead: string | null = null
  await page.route('**/snapshots/*/district_61.json', async route => {
    const url = route.request().url()
    pageRead ??= url
    if (url !== pageRead) await gate
    await relayCdnRead(route)
  })
  return { release: () => release() }
}

test.describe('club Recent changes holds its height (#3516)', () => {
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      test(`${CLUB} at ${width}px (${scheme}): a late feed moves nothing`, async ({
        page,
        browserName,
      }, testInfo) => {
        test.setTimeout(180_000)
        await page.emulateMedia({ colorScheme: scheme })
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript(INSTALL_PROBE, { minimap: MINIMAP })

        const held = await holdFeedReads(page)
        await page.goto(CLUB, { waitUntil: 'load', timeout: 90_000 })
        const below = page.locator(BELOW)
        await below.waitFor({ state: 'visible', timeout: 60_000 })
        await page.evaluate(() => document.fonts.ready.then(() => undefined))

        // Near the viewport, so the feed starts reading; then scroll past it.
        const changes = page.locator(CHANGES)
        await changes.scrollIntoViewIfNeeded()
        await below.scrollIntoViewIfNeeded()
        await expect(page.locator('.club-changes__row--skeleton')).toHaveCount(
          3
        )
        const before = await below.evaluate(
          el => el.getBoundingClientRect().top + window.scrollY
        )
        // Count only what the feed's arrival causes.
        await page.evaluate(() => {
          window.__changesCls = 0
          window.__changesShifts = []
        })

        held.release()
        await expect(page.locator('.club-changes__row--skeleton')).toHaveCount(
          0,
          { timeout: 30_000 }
        )
        await page.waitForTimeout(1_000)

        const after = await below.evaluate(
          el => el.getBoundingClientRect().top + window.scrollY
        )
        expect(
          Math.abs(after - before),
          `the card below moved ${after - before}px in the page`
        ).toBeLessThanOrEqual(1)

        if (browserName === 'chromium') {
          const shifts = await page.evaluate(() => window.__changesShifts ?? [])
          reportCls(testInfo, `club-changes ${width} ${scheme}`, shifts)
          const cls = await page.evaluate(() => window.__changesCls ?? 0)
          expect(cls, 'page CLS after the feed loads').toBeLessThanOrEqual(
            CLS_BUDGET
          )
        }
      })
    }
  }
})
