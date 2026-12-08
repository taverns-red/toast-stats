import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'
import { reportCls, type ClsShiftEntry } from './helpers/clsReport'

/* "Where this club stands" on a D61 club page (#3448).
 *
 * ── What this guards ─────────────────────────────────────────────────────
 * The card is a four-column table (scope × three measures). Its worldwide
 * row reads `global-club-race.json` after the card nears the viewport, so it
 * goes from "Loading…" to either one note across the three columns ("Not
 * available for this date") or three figures. The CSS reserves the row's
 * height (two lines, three below 480px) so that change never moves the page.
 * jsdom cannot measure line boxes, so the widths, the wrap and the shift are
 * checked here, at 320, 360, 375, 768 and 1280 px, light and dark. Below
 * about 370px the table keeps a min-width and scrolls inside its focusable
 * box, so a word never breaks mid-word on a narrow phone.
 *
 * ── Method ───────────────────────────────────────────────────────────────
 * The worldwide read is held so the loading state paints for certain, then
 * served in one of two shapes:
 *  - `longest`: the date's real file with spreads that put the club at the
 *    longest real wording, whatever its own figures are: "Ahead of 49%" for
 *    membership kept and Level awards (49 clubs below any figure, 51 above),
 *    and no net growth spread, so that cell reads "Not available".
 *  - `none`: the real file with every spread removed, as an older file reads:
 *    "Not available for this date".
 * The worldwide row must be the same height in all three states, and in each
 * one its text must fit inside the row. A `layout-shift` observer records
 * CLS; shifts of nodes inside the card are held to the hero's budget
 * (club-hero-cls.smoke.ts), the page to its page budget.
 *
 * Chromium only: `layout-shift` is a Chromium API.
 */

const CLUB_ID = '1269833'
const CLUB = `/district/61/club/${CLUB_ID}`
const WIDTHS = [320, 360, 375, 768, 1280] as const
/* Below about 370px the table is narrower than its min-width, so it scrolls
 * sideways inside its focusable box instead of breaking words (#3448). */
const SCROLLS_BELOW = 370
const SCHEMES = ['light', 'dark'] as const

const CARD_CLS_BUDGET = 0.01
const PAGE_CLS_BUDGET = 0.05

const CARD = '[data-testid="club-standing"]'
const WORLD_ROW = `${CARD} tr.club-standing__world`

type Shape = 'longest' | 'none'

const SPREAD_KEYS = ['membershipKeptPercent', 'netGrowth', 'levelAwards']

/* 49 clubs at a figure below any real one and 51 above: every club with a
 * figure reads "Ahead of 49%", the longest share wording a cell can show. */
const LONGEST_SPREAD = {
  values: [-1_000_000, 1_000_000],
  counts: [49, 51],
  withoutValue: 0,
}

declare global {
  interface Window {
    __standingShifts?: ClsShiftEntry[]
    __standingCardCls?: number
  }
}

const INSTALL_PROBES = (card: string) => {
  window.__standingShifts = []
  window.__standingCardCls = 0
  new PerformanceObserver(list => {
    for (const raw of list.getEntries()) {
      const e = raw as PerformanceEntry & {
        hadRecentInput: boolean
        value: number
        sources?: { node?: Node | null }[]
      }
      if (e.hadRecentInput) continue
      const nodes = (e.sources ?? [])
        .map(s => s.node)
        .filter((n): n is Element => n instanceof Element)
      if (nodes.some(n => n.closest(card) !== null)) {
        window.__standingCardCls = (window.__standingCardCls ?? 0) + e.value
      }
      window.__standingShifts?.push({
        t: Math.round(e.startTime),
        value: e.value,
        sources: nodes.map(
          n => `${n.tagName}.${n.className.toString().split(' ')[0]}`
        ),
      })
    }
  }).observe({ type: 'layout-shift', buffered: true })
}

/** Holds the worldwide read until `release()`, then serves it in `shape`. */
async function holdWorldRead(
  page: Page,
  shape: Shape
): Promise<{ release: () => void }> {
  let release = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  await page.route('**/snapshots/*/global-club-race.json', async route => {
    await gate
    const res = await fixtureFetch(route)
    if (res.status() !== 200) {
      throw new Error(`${route.request().url()} answered ${res.status()}`)
    }
    const body = (await res.json()) as {
      distribution?: Record<string, unknown>
    }
    const distribution = body.distribution ?? {}
    for (const key of SPREAD_KEYS) delete distribution[key]
    if (shape === 'longest') {
      distribution['membershipKeptPercent'] = LONGEST_SPREAD
      distribution['levelAwards'] = LONGEST_SPREAD
    }
    body.distribution = distribution
    await route.fulfill({
      status: 200,
      json: body,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  return { release: () => release() }
}

interface RowMeasure {
  rowH: number
  /** Cells whose text, plus padding, is taller than the cell. */
  overfull: string[]
}

/** The worldwide row's height, and any cell its text does not fit. */
const measureWorldRow = (page: Page): Promise<RowMeasure> =>
  page.locator(WORLD_ROW).evaluate(row => {
    const overfull: string[] = []
    for (const cell of [...row.children] as HTMLElement[]) {
      const box = cell.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(cell)
      const rects = [...range.getClientRects()].filter(r => r.height > 0)
      if (rects.length === 0) continue
      const top = Math.min(...rects.map(r => r.top))
      const bottom = Math.max(...rects.map(r => r.bottom))
      const cs = getComputedStyle(cell)
      const need =
        bottom - top + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
      if (need > box.height + 0.5) {
        overfull.push(
          `"${cell.textContent?.trim()}" needs ${need.toFixed(1)}px of ${box.height.toFixed(1)}px`
        )
      }
    }
    return {
      rowH: Math.round(row.getBoundingClientRect().height * 10) / 10,
      overfull,
    }
  })

interface LayoutMeasure {
  pageOverflow: number
  scrollOverflow: number
  /** Cells whose text runs past their own edges. */
  spills: string[]
  /** Words broken mid-word across two lines. */
  broken: string[]
}

const measureLayout = (page: Page): Promise<LayoutMeasure> =>
  page.locator(CARD).evaluate(card => {
    const spills: string[] = []
    const broken: string[] = []
    for (const cell of card.querySelectorAll<HTMLElement>('th, td')) {
      const box = cell.getBoundingClientRect()
      // Visible text only: the screen-reader-only header is clipped to 1px
      // on purpose, so its line box always runs past its cell.
      const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
      const rects: DOMRect[] = []
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.parentElement?.closest('.sr-only')) continue
        const range = document.createRange()
        range.selectNodeContents(n)
        rects.push(...range.getClientRects())
        // A word split over two lines ("Worldwid / e") means the column is
        // too narrow for it: overflow-wrap broke it mid-word.
        const text = n.textContent ?? ''
        for (const m of text.matchAll(/\S+/g)) {
          const word = document.createRange()
          word.setStart(n, m.index)
          word.setEnd(n, m.index + m[0].length)
          const lines = new Set(
            [...word.getClientRects()]
              .filter(r => r.width > 0)
              .map(r => Math.round(r.top))
          )
          if (lines.size > 1)
            broken.push(`"${m[0]}" splits over ${lines.size} lines`)
        }
      }
      for (const r of rects) {
        if (r.width === 0) continue
        if (r.left < box.left - 0.5 || r.right > box.right + 0.5) {
          spills.push(
            `"${cell.textContent?.trim()}" runs ${Math.round(r.right - box.right)}px past its cell`
          )
          break
        }
      }
      if (cell.scrollWidth > cell.clientWidth + 1) {
        spills.push(
          `"${cell.textContent?.trim()}" scrolls ${cell.scrollWidth - cell.clientWidth}px`
        )
      }
    }
    const scroller = card.querySelector<HTMLElement>('.club-standing__scroll')!
    return {
      pageOverflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      scrollOverflow: scroller.scrollWidth - scroller.clientWidth,
      spills,
      broken,
    }
  })

/** Loads the club page with the worldwide read held, and shows the card. */
async function openCard(page: Page, shape: Shape) {
  const held = await holdWorldRead(page, shape)
  await page.goto(CLUB, { waitUntil: 'load', timeout: 90_000 })
  const card = page.locator(CARD)
  await card.waitFor({ state: 'visible', timeout: 60_000 })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  await card.scrollIntoViewIfNeeded()
  await expect(page.locator(WORLD_ROW)).toContainText('Loading', {
    timeout: 30_000,
  })
  return held
}

test.describe('club standing card at three widths (#3448)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift is Chromium-only'
  )

  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      test(`${CLUB} at ${width}px (${scheme}): the card fits and holds still`, async ({
        page,
      }, testInfo) => {
        test.setTimeout(180_000)
        await page.emulateMedia({ colorScheme: scheme })
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript(INSTALL_PROBES, CARD)

        // 1. Loading, then the longest real wording.
        const longest = await openCard(page, 'longest')
        const loading = await measureWorldRow(page)
        longest.release()
        await expect(page.locator(WORLD_ROW)).toContainText('Ahead of 49%', {
          timeout: 30_000,
        })
        await expect(page.locator(WORLD_ROW)).toContainText('Not available')
        await page.waitForTimeout(500)
        const ready = await measureWorldRow(page)
        const layout = await measureLayout(page)
        const shifts = await page.evaluate(() => window.__standingShifts ?? [])
        const cardCls = await page.evaluate(() => window.__standingCardCls ?? 0)
        reportCls(testInfo, `club-standing ${width} ${scheme}`, shifts)

        // 2. A file without spreads: one note across the three columns.
        await page.unrouteAll({ behavior: 'ignoreErrors' })
        const none = await openCard(page, 'none')
        none.release()
        await expect(page.locator(WORLD_ROW)).toContainText(
          'Not available for this date',
          { timeout: 30_000 }
        )
        const note = await measureWorldRow(page)

        const states = { loading, ready, note }
        for (const [state, m] of Object.entries(states)) {
          expect(m.overfull, `${state}: text taller than its row`).toEqual([])
        }
        expect(
          Math.abs(ready.rowH - loading.rowH),
          `worldwide row ${loading.rowH}px loading, ${ready.rowH}px with the longest wording`
        ).toBeLessThanOrEqual(1)
        expect(
          Math.abs(note.rowH - loading.rowH),
          `worldwide row ${loading.rowH}px loading, ${note.rowH}px with the note`
        ).toBeLessThanOrEqual(1)

        expect(layout.pageOverflow, 'page scrolls sideways').toBe(0)
        expect(layout.spills, 'cell text outside its cell').toEqual([])
        expect(layout.broken, 'words broken mid-word').toEqual([])
        if (width < SCROLLS_BELOW) {
          expect(
            layout.scrollOverflow,
            'card table scrolls sideways in its box'
          ).toBeGreaterThan(0)
          // A keyboard can reach the box and scroll it.
          const scroller = page.locator(`${CARD} .club-standing__scroll`)
          await expect(scroller).toHaveAttribute('tabindex', '0')
          await scroller.focus()
          await expect(scroller).toBeFocused()
          await page.keyboard.press('ArrowRight')
          await expect
            .poll(() => scroller.evaluate(el => el.scrollLeft), {
              message: 'ArrowRight scrolls the table',
            })
            .toBeGreaterThan(0)
        } else {
          expect(layout.scrollOverflow, 'card table scrolls sideways').toBe(0)
        }

        const pageCls = shifts.reduce((a, e) => a + e.value, 0)
        expect(cardCls, 'CLS from the card').toBeLessThanOrEqual(
          CARD_CLS_BUDGET
        )
        expect(pageCls, 'page CLS').toBeLessThanOrEqual(PAGE_CLS_BUDGET)
      })
    }
  }
})
