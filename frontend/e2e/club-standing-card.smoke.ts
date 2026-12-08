import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'
import { reportCls, type ClsShiftEntry } from './helpers/clsReport'

/* "Where this club stands" on a D61 club page (#3448).
 *
 * ── What this guards ─────────────────────────────────────────────────────
 * From 370px the card is a four-column table (scope × three measures).
 * Below 370px four columns are too narrow for "Membership" and "Worldwide",
 * so the card shows one stacked table per measure instead (review of #3514).
 * Nothing scrolls sideways at any width. The worldwide row reads
 * `global-club-race.json` after the card nears the viewport, so it goes from
 * "Loading…" to a note ("Not available for this date") or to figures. The
 * CSS reserves that row's height, so the change never moves the page. jsdom
 * cannot measure line boxes, so the widths, the wrap and the shift are
 * checked here, at 280, 320, 360, 375, 768 and 1280 px, light and dark.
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
 * Every visible worldwide row must be the same height in all three states,
 * and in each one its text must fit inside the row.
 *
 * The card itself must be the same height in all three states, so its late
 * read cannot push the panels below it. A `layout-shift` observer also
 * records CLS, held to the hero's budget (club-hero-cls.smoke.ts) twice:
 *  - shifts of nodes inside the card;
 *  - the whole page, leaving out shifts whose every moving node sits
 *    inside the mini-map panel (its map loads on its own). The panel itself
 *    still counts: at 768px and up "More about this club" is hidden, so the
 *    panel is the only thing below the worldwide slot, and a late mount
 *    shows up as the panel moving. The worldwide standing card reads the
 *    same file, so its arrival is covered too.
 * A third load answers the file with a 404, as the CDN does for a date
 * without one, and the page must still hold still.
 * `layout-shift` is Chromium-only, so WebKit skips the CLS checks.
 *
 * Club 7238597 is the club the other club-page smokes use (club-page-mobile,
 * club-hero-cls, club-hero-facts-wrap), so its CDN files are already in the
 * PR Preview fixture set and a staging change to it shows up there first.
 */

const CLUB_ID = '7238597'
const CLUB = `/district/61/club/${CLUB_ID}`
/* 280px is the Galaxy Fold's folded screen, the narrowest phone in use.
 * The site never lays out narrower than 320px (`body { min-width: 320px }`
 * in index.css), so there the page scrolls sideways by the difference and
 * the card is the 320px card. */
const WIDTHS = [280, 320, 360, 375, 768, 1280] as const
const SITE_MIN_WIDTH = 320
/* Below 370px the card shows the stacked tables (app-shell.css). */
const STACKS_BELOW = 370
const SCHEMES = ['light', 'dark'] as const

const CARD_CLS_BUDGET = 0.01
const PAGE_CLS_BUDGET = 0.01
const MINIMAP = '.club-minimap'

const CARD = '[data-testid="club-standing"]'
const WORLD_ROW = `${CARD} tr.club-standing__world`
const MEASURES = ['Membership kept', 'Net growth', 'Level awards']

type Shape = 'longest' | 'none' | 'missing'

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
    __standingPageCls?: number
  }
}

const INSTALL_PROBES = ({
  card,
  minimap,
}: {
  card: string
  minimap: string
}) => {
  window.__standingShifts = []
  window.__standingCardCls = 0
  window.__standingPageCls = 0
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
        const nodes = moved.map(s => s.node)
        if (nodes.some(n => n.closest(card) !== null)) {
          window.__standingCardCls = (window.__standingCardCls ?? 0) + e.value
        }
        // Strictly inside the panel: the panel root moving is a shift of
        // the page above it, so it counts.
        const minimapOnly =
          nodes.length > 0 &&
          nodes.every(n => {
            const panel = n.closest(minimap)
            return panel !== null && panel !== n
          })
        if (!minimapOnly) {
          window.__standingPageCls = (window.__standingPageCls ?? 0) + e.value
        }
        window.__standingShifts?.push({
          t: Math.round(e.startTime),
          value: e.value,
          // Name, classes and how far it moved, so a report says which
          // panel shifted and whether the card was above it.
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
    if (shape === 'missing') {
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

/** The visible worldwide rows: one in the wide table, three when stacked. */
const visibleWorldRows = (page: Page) =>
  page.locator(WORLD_ROW).filter({ visible: true })

interface RowMeasure {
  /** The whole card's height. */
  cardH: number
  /** Each visible worldwide row's height, in page order. */
  rowH: number[]
  /** Cells whose text, plus padding, is taller than the cell. */
  overfull: string[]
}

/** The visible worldwide rows' heights, and any cell its text does not fit. */
const measureWorldRows = (page: Page): Promise<RowMeasure> =>
  page.locator(CARD).evaluate(card => {
    const rowH: number[] = []
    const overfull: string[] = []
    for (const row of card.querySelectorAll('tr.club-standing__world')) {
      if (row.getClientRects().length === 0) continue
      rowH.push(Math.round(row.getBoundingClientRect().height * 10) / 10)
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
          bottom -
          top +
          parseFloat(cs.paddingTop) +
          parseFloat(cs.paddingBottom)
        if (need > box.height + 0.5) {
          overfull.push(
            `"${cell.textContent?.trim()}" needs ${need.toFixed(1)}px of ${box.height.toFixed(1)}px`
          )
        }
      }
    }
    return {
      cardH: Math.round(card.getBoundingClientRect().height * 10) / 10,
      rowH,
      overfull,
    }
  })

interface LayoutMeasure {
  pageOverflow: number
  /** Visible tables wider than the card's content box. */
  tableOverflow: string[]
  /** Cells whose text runs past their own edges. */
  spills: string[]
  /** Words broken mid-word across two lines. */
  broken: string[]
  /** Which layout shows. */
  wideVisible: boolean
  stacksVisible: boolean
  /** Captions of the visible stacked tables that sit wholly in the card. */
  stacksInCard: string[]
  /** Focusable elements in the card other than links. */
  tabStops: number
}

const measureLayout = (page: Page): Promise<LayoutMeasure> =>
  page.locator(CARD).evaluate(card => {
    const shown = (el: Element | null) => !!el && el.getClientRects().length > 0
    const spills: string[] = []
    const broken: string[] = []
    for (const cell of card.querySelectorAll<HTMLElement>('th, td, caption')) {
      if (!shown(cell)) continue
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
    const body = card
      .querySelector('.club-panel__body')!
      .getBoundingClientRect()
    const tableOverflow: string[] = []
    for (const table of card.querySelectorAll('table')) {
      if (!shown(table)) continue
      const r = table.getBoundingClientRect()
      if (r.left < body.left - 0.5 || r.right > body.right + 0.5) {
        tableOverflow.push(
          `${table.className} spans ${Math.round(r.left)}–${Math.round(r.right)}px in ${Math.round(body.left)}–${Math.round(body.right)}px`
        )
      }
    }
    const stacksInCard = [
      ...card.querySelectorAll('table.club-standing__stack'),
    ]
      .filter(t => {
        if (!shown(t)) return false
        const r = t.getBoundingClientRect()
        return r.left >= body.left - 0.5 && r.right <= body.right + 0.5
      })
      .map(t => t.querySelector('caption')?.textContent?.trim() ?? '')
    return {
      pageOverflow:
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
      tableOverflow,
      spills,
      broken,
      wideVisible: shown(card.querySelector('.club-standing__table')),
      stacksVisible: shown(card.querySelector('.club-standing__stacks')),
      stacksInCard,
      tabStops: card.querySelectorAll('[tabindex]').length,
    }
  })

/** Waits until no layout shift has landed for two polls in a row (at least
 *  0.75 s). WebKit records no layout-shift entries, so there it only waits
 *  those 0.75 s. */
async function waitForShiftsToSettle(page: Page): Promise<void> {
  let last = -1
  let quiet = 0
  await expect
    .poll(
      async () => {
        const n = await page.evaluate(
          () => window.__standingShifts?.length ?? 0
        )
        quiet = n === last ? quiet + 1 : 0
        last = n
        return quiet
      },
      { message: 'layout shifts settle', intervals: [250], timeout: 15_000 }
    )
    .toBeGreaterThanOrEqual(2)
}

/** Loads the club page with the worldwide read held, and shows the card. */
async function openCard(page: Page, shape: Shape) {
  const held = await holdWorldRead(page, shape)
  await page.goto(CLUB, { waitUntil: 'load', timeout: 90_000 })
  const card = page.locator(CARD)
  await card.waitFor({ state: 'visible', timeout: 60_000 })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  // "Recent changes", above the card, swaps 3 skeleton rows for its feed
  // when it nears the viewport (199px to 518px at 360px). Scrolling straight
  // to the card, scroll anchoring usually hides that, but about one run in
  // four at 360px it moved the card 319px (0.017). That shift is the feed's,
  // not this card's, so it lands first, with the panel's foot at the
  // viewport's foot: it grows below the screen, so nothing on screen moves.
  const changes = page.locator('.club-changes')
  if ((await changes.count()) > 0) {
    await changes.evaluate(el => el.scrollIntoView({ block: 'end' }))
    await expect(page.locator('.club-changes__row--skeleton')).toHaveCount(0, {
      timeout: 30_000,
    })
  }
  await card.scrollIntoViewIfNeeded()
  await expect(visibleWorldRows(page).first()).toContainText('Loading', {
    timeout: 30_000,
  })
  return held
}

test.describe('club standing card at six widths (#3448)', () => {
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      test(`${CLUB} at ${width}px (${scheme}): the card fits and holds still`, async ({
        page,
        browserName,
      }, testInfo) => {
        test.setTimeout(180_000)
        await page.emulateMedia({ colorScheme: scheme })
        await page.setViewportSize({ width, height: 900 })
        await page.addInitScript(INSTALL_PROBES, {
          card: CARD,
          minimap: MINIMAP,
        })
        const stacked = width < STACKS_BELOW

        // 1. Loading, then the longest real wording.
        const longest = await openCard(page, 'longest')
        const loading = await measureWorldRows(page)
        longest.release()
        const rows = visibleWorldRows(page)
        await expect(rows.first()).toContainText('Ahead of 49%', {
          timeout: 30_000,
        })
        await expect(rows.nth(stacked ? 1 : 0)).toContainText('Not available')
        await waitForShiftsToSettle(page)
        const ready = await measureWorldRows(page)
        const layout = await measureLayout(page)
        const shifts = await page.evaluate(() => window.__standingShifts ?? [])
        const cardCls = await page.evaluate(() => window.__standingCardCls ?? 0)
        const pageCls = await page.evaluate(() => window.__standingPageCls ?? 0)
        if (browserName === 'chromium') {
          reportCls(testInfo, `club-standing ${width} ${scheme}`, shifts)
        }

        // 2. A file without spreads: the note in the worldwide row.
        await page.unrouteAll({ behavior: 'ignoreErrors' })
        const none = await openCard(page, 'none')
        none.release()
        await expect(rows.first()).toContainText(
          'Not available for this date',
          { timeout: 30_000 }
        )
        const note = await measureWorldRows(page)

        // The layout for the width.
        expect(layout.wideVisible, 'wide table shows').toBe(!stacked)
        expect(layout.stacksVisible, 'stacked tables show').toBe(stacked)
        if (stacked) {
          expect(
            layout.stacksInCard,
            'all three measures show, inside the card'
          ).toEqual(MEASURES)
        }
        expect(loading.rowH, 'visible worldwide rows').toHaveLength(
          stacked ? 3 : 1
        )

        // The worldwide rows hold their height and fit their text.
        for (const [state, m] of Object.entries({ loading, ready, note })) {
          expect(m.overfull, `${state}: text taller than its row`).toEqual([])
        }
        loading.rowH.forEach((h, i) => {
          for (const [state, m] of Object.entries({ ready, note })) {
            expect(
              Math.abs(m.rowH[i]! - h),
              `worldwide row ${i + 1}: ${h}px loading, ${m.rowH[i]}px ${state}`
            ).toBeLessThanOrEqual(1)
          }
        })

        // Nothing overflows, no word breaks, nothing scrolls sideways.
        expect(layout.pageOverflow, 'page scrolls sideways').toBe(
          Math.max(0, SITE_MIN_WIDTH - width)
        )
        expect(layout.tableOverflow, 'table wider than the card').toEqual([])
        expect(layout.spills, 'cell text outside its cell').toEqual([])
        expect(layout.broken, 'words broken mid-word').toEqual([])
        expect(layout.tabStops, 'extra tab stops in the card').toBe(0)

        // The card keeps its height, so nothing below it moves.
        for (const [state, m] of Object.entries({ ready, note })) {
          expect(
            Math.abs(m.cardH - loading.cardH),
            `card ${loading.cardH}px loading, ${m.cardH}px ${state}`
          ).toBeLessThanOrEqual(1)
        }
        if (browserName === 'chromium') {
          expect(cardCls, 'CLS from the card').toBeLessThanOrEqual(
            CARD_CLS_BUDGET
          )
          expect(
            pageCls,
            'page CLS, leaving out shifts inside the mini-map'
          ).toBeLessThanOrEqual(PAGE_CLS_BUDGET)
        }
      })
    }
  }
})

/* A date without global-club-race.json (the CDN answers 404) or a failed
 * read: the worldwide standing slot held a shell while the read was
 * pending, so it must keep that box and say so, not collapse. */
test.describe('worldwide standing without a file (#3448)', () => {
  for (const width of WIDTHS) {
    test(`${CLUB} at ${width}px: a 404 keeps the slot and says so`, async ({
      page,
      browserName,
    }, testInfo) => {
      test.setTimeout(180_000)
      await page.setViewportSize({ width, height: 900 })
      await page.addInitScript(INSTALL_PROBES, { card: CARD, minimap: MINIMAP })

      const missing = await openCard(page, 'missing')
      // Bring the slot into view too, so its change would be on screen.
      await page
        .locator('[data-lazy="worldwide-standing"]')
        .evaluate(el => el.scrollIntoView({ block: 'center' }))
      missing.release()
      await expect(visibleWorldRows(page).first()).not.toContainText(
        'Loading',
        { timeout: 30_000 }
      )
      await waitForShiftsToSettle(page)

      if (browserName === 'chromium') {
        const shifts = await page.evaluate(() => window.__standingShifts ?? [])
        reportCls(testInfo, `club-standing 404 ${width}`, shifts)
        const pageCls = await page.evaluate(() => window.__standingPageCls ?? 0)
        expect(
          pageCls,
          'page CLS, leaving out shifts inside the mini-map'
        ).toBeLessThanOrEqual(PAGE_CLS_BUDGET)
      }
      await expect(
        page.getByRole('region', { name: 'Worldwide standing' })
      ).toContainText('No worldwide comparison is available for this date.')
    })
  }
})
