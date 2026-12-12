import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch, relayCdnRead } from './helpers/cdnFixtures'
import { reportCls, type ClsShiftEntry } from './helpers/clsReport'

/* "Recent changes" on a club page holds its height while its feed loads.
 *
 * The panel swaps three skeleton rows for the club's change feed when it nears
 * the viewport. The feed's reads are held here, the reader scrolls past the
 * panel to the standing card below it, and only then are the reads released.
 * Whatever the loaded feed holds, nothing below the panel may move: page CLS
 * from release on stays within the budget, at 320, 360, 768 and 1280px, in
 * light and dark. A second case rewrites the feed so every note shows at once
 * (truncation, missing dates, the Dues citation), at 320 and 1280px. Opening
 * "Show all" is the reader's own action and is not tested here.
 *
 * `layout-shift` is Chromium-only, so WebKit skips the CLS checks. Shifts
 * whose every moving node sits inside the mini-map panel are left out: its
 * map loads on its own, as in club-standing-card.smoke.ts.
 */

const CLUB_ID = '7238597'
const CLUB = `/district/61/club/${CLUB_ID}`
const WIDTHS = [320, 360, 768, 1280] as const
const WORST_CASE_WIDTHS = [320, 1280] as const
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

const FEED_WINDOW_DAYS = 90
const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS

/** The test's own copy of the dues deadlines the panel cites: October 1 and
 *  April 1 (clubChangeFeed.ts, programYearDeadlines.ts), as UTC ms, for the
 *  years the 90 days before `pageDate` touch. */
function duesDeadlines(pageDate: number): number[] {
  const from = new Date(pageDate - FEED_WINDOW_DAYS * DAY_MS)
  const to = new Date(pageDate)
  const found: number[] = []
  for (let y = from.getUTCFullYear(); y <= to.getUTCFullYear(); y++) {
    for (const month of [3, 9]) found.push(Date.UTC(y, month, 1))
  }
  return found
}

/** Whether the Dues citation must show, must not, or may either way, given
 *  the `toDate`s of the rows on screen (ms, UTC).
 *
 *  The citation follows the rows, not the 90-day window: it shows only when a
 *  row on screen is a membership drop across a deadline (`hasReasons` is read
 *  from the shown entries; product-spec, Club Recent changes feed: "A reason
 *  is shown only for a membership drop across the October 1 / April 1 dues
 *  deadline"). Only 8 rows show, so on weekly dates they reach back about 8
 *  weeks, not the 13 of the window.
 *  - A deadline after the oldest shown `toDate` and up to the newest one lies
 *    inside some shown row's window: the citation is required.
 *  - A deadline after the newest shown `toDate`, or more than two weeks (the
 *    widest row: a weekly step plus the one missing date) before the oldest,
 *    is outside every shown window: no citation.
 *  - A deadline in the two weeks before the oldest `toDate` may fall in the
 *    oldest row's window, whose start the page prints only as a short range. */
function duesCitationExpectation(
  pageDate: number,
  shownToDates: number[]
): 'required' | 'forbidden' | 'either' {
  const newest = Math.max(...shownToDates)
  const oldest = Math.min(...shownToDates)
  let either = false
  for (const d of duesDeadlines(pageDate)) {
    if (d > oldest && d <= newest) return 'required'
    if (d <= oldest && d > oldest - 14 * DAY_MS) either = true
  }
  return either ? 'either' : 'forbidden'
}

interface Held {
  release: () => void
  /** The page's own date, once its snapshot has been read (ms, UTC). */
  pageDate: () => number
}

/** Holds only the feed's reads until `release()`: dated snapshots in the 90
 *  days before the page's own date. The page reads its own date first (the
 *  feed waits for the hero), so the newest date seen is the page's. The page
 *  date itself, and the older year-end snapshots the history panel reads from
 *  768px up, pass.
 *
 *  `worstCase` also rewrites what the feed reads, so every note shows at once:
 *  - the club's membership falls by 2 each week, so every window is a drop,
 *    there are about 11 lines, over the 8 shown (the "Showing the latest 8 of
 *    N" note), and any drop across October 1 or April 1 carries the Dues
 *    citation;
 *  - one snapshot, six weeks back, answers 404, so a date is missing (the "No
 *    data for N dates" note) without costing more than one line.
 *  The Dues citation shows only when a shown row crosses a deadline, which
 *  depends on the page's date: see `duesCitationExpectation`. */
async function holdFeedReads(page: Page, worstCase: boolean): Promise<Held> {
  let release = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  let pageDate = 0
  await page.route('**/snapshots/*/district_61.json', async route => {
    const m = /\/snapshots\/(\d{4}-\d{2}-\d{2})\/district_61\.json/.exec(
      route.request().url()
    )
    const date = m ? Date.parse(`${m[1]}T00:00:00Z`) : NaN
    if (!Number.isNaN(date)) pageDate = Math.max(pageDate, date)
    const inFeedWindow =
      !Number.isNaN(date) &&
      date < pageDate &&
      date >= pageDate - FEED_WINDOW_DAYS * DAY_MS
    if (inFeedWindow) await gate
    if (!worstCase || !inFeedWindow) {
      await relayCdnRead(route)
      return
    }
    const weeksBefore = Math.round((pageDate - date) / WEEK_MS)
    if (weeksBefore === 6) {
      await route.fulfill({
        status: 404,
        body: 'Not Found',
        headers: { 'access-control-allow-origin': '*' },
      })
      return
    }
    const res = await fixtureFetch(route)
    if (res.status() !== 200) {
      throw new Error(`${route.request().url()} answered ${res.status()}`)
    }
    const body = (await res.json()) as {
      data?: { clubs?: { clubId: string; membershipCount: number }[] }
    }
    for (const club of body.data?.clubs ?? []) {
      if (club.clubId.replace(/^0+/, '') === CLUB_ID) {
        club.membershipCount = 10 + 2 * weeksBefore
      }
    }
    await route.fulfill({
      status: 200,
      json: body,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  return { release: () => release(), pageDate: () => pageDate }
}

/** Loads the club page with the feed held, scrolls past "Recent changes" to
 *  the card below it, releases the feed, and checks that nothing moved. */
async function feedArrivesLate(
  page: Page,
  browserName: string,
  testInfo: Parameters<typeof reportCls>[0],
  { width, scheme, worstCase }: Scenario
) {
  await page.emulateMedia({ colorScheme: scheme })
  await page.setViewportSize({ width, height: 900 })
  await page.addInitScript(INSTALL_PROBE, { minimap: MINIMAP })

  const held = await holdFeedReads(page, worstCase)
  await page.goto(CLUB, { waitUntil: 'load', timeout: 90_000 })
  const below = page.locator(BELOW)
  await below.waitFor({ state: 'visible', timeout: 60_000 })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))

  // Near the viewport, so the feed starts reading; then scroll past it.
  const changes = page.locator(CHANGES)
  await changes.scrollIntoViewIfNeeded()
  await below.scrollIntoViewIfNeeded()
  await expect(page.locator('.club-changes__row--skeleton')).toHaveCount(3)
  const before = await below.evaluate(
    el => el.getBoundingClientRect().top + window.scrollY
  )
  // Count only what the feed's arrival causes.
  await page.evaluate(() => {
    window.__changesCls = 0
    window.__changesShifts = []
  })

  held.release()
  await expect(page.locator('.club-changes__row--skeleton')).toHaveCount(0, {
    timeout: 30_000,
  })
  await page.waitForTimeout(1_000)

  if (worstCase) {
    const notes = (
      await page.locator('.club-changes__note').allTextContents()
    ).join(' | ')
    expect(notes, 'the truncation note shows').toMatch(/Showing the latest 8/)
    expect(notes, 'the missing-dates note shows').toMatch(
      /No data for \d+ date/
    )
    const shownToDates = (
      await page
        .locator('.club-changes__row time')
        .evaluateAll(els => els.map(el => el.getAttribute('datetime') ?? ''))
    ).map(iso => Date.parse(`${iso}T00:00:00Z`))
    expect(shownToDates, 'eight rows show').toHaveLength(8)
    expect(shownToDates.some(Number.isNaN), 'every row is dated').toBe(false)
    const reasonRows = await page.locator('.club-changes__reason').count()
    // The citation accompanies the reasons, and only them.
    expect(
      /Renewal Dues FAQ/.test(notes),
      'the citation shows exactly when a row carries a reason'
    ).toBe(reasonRows > 0)
    const expected = duesCitationExpectation(held.pageDate(), shownToDates)
    if (expected === 'required') {
      expect(reasonRows, 'a shown row crosses a dues deadline').toBeGreaterThan(
        0
      )
    } else if (expected === 'forbidden') {
      expect(reasonRows, 'no shown row crosses a dues deadline').toBe(0)
    }
  }

  const after = await below.evaluate(
    el => el.getBoundingClientRect().top + window.scrollY
  )
  expect(
    Math.abs(after - before),
    `the card below moved ${after - before}px in the page`
  ).toBeLessThanOrEqual(1)

  if (browserName === 'chromium') {
    const shifts = await page.evaluate(() => window.__changesShifts ?? [])
    reportCls(
      testInfo,
      `club-changes ${width} ${scheme}${worstCase ? ' worst' : ''}`,
      shifts
    )
    const cls = await page.evaluate(() => window.__changesCls ?? 0)
    expect(cls, 'page CLS after the feed loads').toBeLessThanOrEqual(CLS_BUDGET)
  }
}

interface Scenario {
  width: number
  scheme: (typeof SCHEMES)[number]
  worstCase: boolean
}

test.describe('club Recent changes holds its height', () => {
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      test(`${CLUB} at ${width}px (${scheme}): a late feed moves nothing`, async ({
        page,
        browserName,
      }, testInfo) => {
        test.setTimeout(180_000)
        await feedArrivesLate(page, browserName, testInfo, {
          width,
          scheme,
          worstCase: false,
        })
      })
    }
  }

  // Every note at once: the longest the panel can get.
  for (const width of WORST_CASE_WIDTHS) {
    test(`${CLUB} at ${width}px: every note at once moves nothing`, async ({
      page,
      browserName,
    }, testInfo) => {
      test.setTimeout(180_000)
      await feedArrivesLate(page, browserName, testInfo, {
        width,
        scheme: 'light',
        worstCase: true,
      })
    })
  }
})
