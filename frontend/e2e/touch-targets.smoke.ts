import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'
import {
  NOT_PROSE_LINKS,
  describeTarget,
  measureInteractiveTargets,
} from './helpers/mobile-measure'
import {
  INTERACTIVE_SELECTORS,
  MIN_TOUCH_TARGET_PX,
} from '../src/utils/touchTargetUtils'

/* Dual-engine 44×44px touch-target tripwire (#887, epic #888 "Epic G" Sprint 3).
 *
 * Locks in the Sprint-2 fix (#886): every interactive element on every routed
 * page must keep the WCAG 2.5.5 / handoff 44px floor in BOTH Chromium and
 * WebKit. The audit (#885) found 45 sub-44 instances in three component
 * families — A (chip-select overlays, 30–34px tall), B (landing region chips,
 * 36px wide), C (/regions finder chips, 40–41px wide). #886 lifted all three;
 * this guard fails loudly if any regresses, or if a NEW sub-44 control ships.
 *
 * Why this shape (lessons 108 / 111 / 134 / 138):
 *  - BOTH engines. A native <select> ignores `min-height` in WebKit unless it
 *    opts out with `appearance:none` (L111); an `inset-0` overlay is 2px short
 *    of a bordered label's box (L138). Chromium-only is blind to both. The two
 *    playwright.config projects (`smoke`=Chromium, `webkit`=Safari) run this
 *    file in each; a WebKit-only regression reds `webkit` while `smoke` stays
 *    green — exactly the #710 class.
 *  - Real geometry, not `toBeVisible` or a className (L108/134/138). A jsdom
 *    class-contract test asserts `min-h-[44px]` is *present*; only a live
 *    `boundingBox()` proves the rendered pixels. We measure the box.
 *  - The selector set is imported from the PRODUCT's own `INTERACTIVE_SELECTORS`
 *    (touchTargetUtils.ts) so the guard cannot drift from what the app, the
 *    audit, and `useTouchTarget` consider interactive (R20 spirit).
 *
 * Exemptions (faithful to the #885 audit method):
 *  - Inline prose links (`<a>` with computed `display:inline`, no `role=button`)
 *    are WCAG 2.5.5-exempt — they live in flowing text, not as tap chrome.
 *  - sr-only collapsed controls (≤1px box — e.g. `.tm-skip-link` is 1×1
 *    off-screen at rest) are not real tap targets until focused; skipped. Real
 *    defects are 30–42px (well above 1px), so this can't mask one.
 */

const FLOOR = MIN_TOUCH_TARGET_PX // px, WCAG 2.5.5 / mobile handoff floor
const VIEWPORT = { width: 375, height: 812 } // iPhone-class portrait

// One concrete instance of every route shape in App.tsx (the #885 audit set).
// District 61 / club 01479548 / division A / region 1 are representative; the
// three defect families are component-level, so params don't change them.
//
// `mustRender` is a CONTENT sentinel (not chrome): a selector for a control the
// page is REQUIRED to mount before we measure. It does double duty — (1) it is
// the content-ready wait (so we don't measure a half-rendered page, cf.
// regions-legibility.smoke), and (2) it closes the vacuous-green hole: nav/theme
// chrome renders even when a route's real content fails to load, so a bare
// `found.length > 0` would pass having measured nothing relevant. Pinning the
// family-bearing control means "the toolbar/finder #886 fixed didn't render" is
// a loud red, not a silent pass. Routes the #885 audit found clean (no family
// control) carry no sentinel — they still get the ≥1 non-vacuity floor.
const CHIP_SELECT = '[data-testid$="-chip-select"]' // family A (shared toolbar)
// #1831: below 768 the district header's toolbar (family A) is replaced by the
// phone context bar; its PY/date chip is the required control at 375 there.
const CONTEXT_CHIP = '[data-testid="context-bar-chip"]'
const ROUTES: { path: string; mustRender?: string }[] = [
  // #1846: below 768 the landing's toolbar (family A) moved into the context
  // sheet; its region chips (family B) are the required content control.
  { path: '/', mustRender: '.districts-toolbar__region-chip' },
  { path: '/district/61', mustRender: CONTEXT_CHIP },
  { path: '/district/61/clubs', mustRender: CONTEXT_CHIP },
  { path: '/district/61/changes', mustRender: CHIP_SELECT },
  { path: '/district/61/divisions', mustRender: CONTEXT_CHIP },
  { path: '/district/61/rankings', mustRender: CONTEXT_CHIP },
  { path: '/district/61/trends', mustRender: CONTEXT_CHIP },
  { path: '/district/61/division/A' },
  { path: '/district/61/club/01479548' },
  { path: '/club/01479548' },
  { path: '/history' },
  { path: '/history/countries', mustRender: '.wm-table__select' }, // #1797
  { path: '/methodology' },
  { path: '/mcp' },
  { path: '/videos', mustRender: '.videos-page__link' }, // #2310
  { path: '/awards' },
  { path: '/regions', mustRender: '.region-finder__chip' }, // family C
  { path: '/region/1' },
  // #1839: routes the 2.48.0 prod sweep flagged that the #885 set lacked.
  { path: '/clubs', mustRender: '.race-podium__district' },
  { path: '/clubs/race/distinguished' },
  { path: '/district/61/grid', mustRender: '.club-grid-toggle__btn' },
  { path: '/district/61/action-list' },
  // #2303: a prospective club's page (back link, TI link-out).
  { path: '/district/61/growth/prospective/28679454' },
  { path: '/district/61/club/7238597/history' },
  // #1944: the map's ODbL credit links were 14px tall. The credit is the
  // sentinel, so the measure waits for MapLibre to mount it.
  { path: '/district/61/map', mustRender: '.maplibregl-ctrl-attrib a' },
]

/* #2017: phone landscape. At 844×390 the footer links measured 17px and the
 * header search button 21px while 375/390 portrait passed: the width-only
 * mobile rules stop at 768, so a landscape phone got desktop-sized chrome.
 * The same routes run again on a touch landscape viewport. */
const LANDSCAPE = { width: 844, height: 390 } // iPhone 14-class landscape

const VIEWPORTS = [
  { label: '375px', viewport: VIEWPORT, hasTouch: false },
  { label: '844×390 touch landscape', viewport: LANDSCAPE, hasTouch: true },
] as const

for (const { label, viewport, hasTouch } of VIEWPORTS) {
  test.describe(label, () => {
    test.use({ viewport, hasTouch })
    for (const route of ROUTES) defineRouteTest(label, route)
  })
}

function defineRouteTest(
  label: string,
  { path, mustRender }: { path: string; mustRender?: string }
): void {
  test(`every interactive element clears ${FLOOR}px at ${label} — ${path}`, async ({
    page,
  }) => {
    // The global config timeout (30s) governs the whole test; raise it so the
    // 60s goto budget is actually reachable on a cold preview hitting the CDN.
    test.setTimeout(90_000)
    await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })

    // Wait for the page's REQUIRED content control to mount before measuring —
    // this is both the content-ready gate and the anti-vacuous-green guard.
    if (mustRender) {
      await page
        .locator(mustRender)
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
    }
    // Display-font reflow settles before we measure text-driven controls (L134).
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(500)

    const found = await measureInteractiveTargets(
      page,
      INTERACTIVE_SELECTORS,
      NOT_PROSE_LINKS
    )

    // Non-vacuity: a blank/broken page (zero interactive elements) must not pass
    // green. Every routed page has at least a nav/theme/menu control.
    expect(
      found.length,
      `${path}: found 0 measurable interactive elements — page did not render`
    ).toBeGreaterThan(0)

    const failing = found.filter(f => f.w < FLOOR || f.h < FLOOR)
    expect(
      failing,
      `${path}: ${failing.length} sub-${FLOOR}px target(s): ` +
        failing.map(describeTarget).join('; ')
    ).toEqual([])
  })
}

/* #2645: tablet-width touch. At 768-1023 a touch device gets the desktop table
 * chrome, whose name links were 17px tall (clubs 147x17, action list 164x17,
 * race-table district links 23x21). The same link families must clear the
 * floor under a coarse pointer at 768x1024. */
const TABLET = { width: 768, height: 1024 }
// The four table families tap-targets.css covers.
const TABLE_LINKS =
  ':is(.dt, .entity-table, .action-table, .race-table) :is(th, td) > a[href]'
const TABLET_ROUTES: { path: string; mustRender: string }[] = [
  { path: '/district/61/clubs', mustRender: TABLE_LINKS },
  { path: '/district/61/action-list', mustRender: TABLE_LINKS },
  { path: '/clubs/race/distinguished', mustRender: TABLE_LINKS },
]

test.describe('768×1024 touch tablet (#2645)', () => {
  test.use({ viewport: TABLET, hasTouch: true })
  for (const { path, mustRender } of TABLET_ROUTES) {
    test(`table links clear ${FLOOR}px tall at 768×1024 touch — ${path}`, async ({
      page,
    }) => {
      test.setTimeout(90_000)
      await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })
      await page
        .locator(mustRender)
        .and(page.locator(':visible'))
        .first()
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.evaluate(() => document.fonts.ready)
      await page.waitForTimeout(500)
      const found = await measureInteractiveTargets(
        page,
        [TABLE_LINKS],
        [TABLE_LINKS]
      )
      expect(found.length).toBeGreaterThan(0)
      const failing = found.filter(f => f.h < FLOOR)
      expect(
        failing.slice(0, 10).map(describeTarget),
        `${path}: ${failing.length} table link(s) under ${FLOOR}px tall`
      ).toEqual([])

      // The race table must not add cell padding on top of the 44px link
      // (rows grew ~41 -> ~65px). Row height also follows wrapped text in
      // other cells at 768, so the check is on the cells' computed padding.
      if (path.includes('/clubs/race/')) {
        const pads = await page
          .locator('.race-table tbody :is(th, td)')
          .evaluateAll(cells =>
            cells.map(c => {
              const cs = getComputedStyle(c)
              return parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
            })
          )
        expect(pads.length).toBeGreaterThan(0)
        expect(
          pads.filter(p => p > 4),
          'race-table cells carry vertical padding on touch'
        ).toEqual([])
      }
    })
  }

  test('World pulse region links clear the floor at 768×1024 touch', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const sel = '.world-pulse__table tbody th a'
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 })
    await page
      .locator(sel)
      .first()
      .waitFor({ state: 'visible', timeout: 30_000 })
    await page.evaluate(() => document.fonts.ready)
    const found = await measureInteractiveTargets(page, [sel], [sel])
    expect(found.length).toBeGreaterThan(0)
    expect(found.filter(f => f.h < FLOOR).map(describeTarget)).toEqual([])
  })
})

/* #3317: two citation links that close a sentence. "Item 1490" in the trophy
 * case measured 57×15 at 768 touch, "How this is counted" 135×18. They are
 * inline, so the hit area has to grow without the line growing, and it must
 * not land on a neighbouring control. */
const CITE_ITEM_1490 =
  '[data-testid="distinguished-tier-gaps"] a[href$="1490-district-recognition-program.pdf"]'
const CITE_TRAINING_REGIONS =
  '.regions-training-world a[href="/methodology#officer-training"]'
const CITE_TRAINING_REGION =
  '.training-note a[href="/methodology#officer-training"]'
/* Every route loads at a pinned date, so the shards read fixed fixtures
 * (literal 2026-08-15 entries in scripts/smoke-fixtures.manifest.json), not
 * the latest snapshot, whose data moves. On that date D61 has a next tier and
 * every Region 1 district has round 1 training figures. */
const CITE_DATE = '2026-08-15'

/** A CDN file the link needs, at the pinned date, and what it must hold.
 *  `check` returns why the file cannot render the link, or null when it can. */
interface CiteData {
  file: string
  check: (body: unknown) => string | null
}
interface CiteRoute {
  path: string
  sel: string
  /** Scrolled to first: the trophy case reads its data only near the viewport. */
  reveal?: string
  /** Clicked when visible: below 768 the tier table folds behind "Every tier". */
  open?: string
  needs: CiteData[]
}
type Json = Record<string, unknown> | undefined
const obj = (v: unknown): Json =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : undefined
const ROLLUPS = `snapshots/${CITE_DATE}/region-rollups.json`
const CITE_ROUTES: CiteRoute[] = [
  {
    path: '/district/61',
    sel: CITE_ITEM_1490,
    reveal: '[data-testid="trophy-case-slot"]',
    open: 'button[aria-controls="distinguished-tier-gaps"]',
    needs: [
      {
        // DistinguishedDistrictTrophyCase renders the tier table only when
        // the district has a next tier.
        file: `snapshots/${CITE_DATE}/competitive-awards.json`,
        check: b =>
          obj(obj(obj(b)?.['distinguishedDistrict'])?.['61'])?.['nextTierGap']
            ? null
            : "no distinguishedDistrict['61'].nextTierGap",
      },
      {
        // ...and a rankings row to fill it.
        file: `snapshots/${CITE_DATE}/all-districts-rankings.json`,
        check: b => {
          const rows = obj(b)?.['rankings']
          return Array.isArray(rows) &&
            rows.some(r => String(obj(r)?.['districtId']) === '61')
            ? null
            : 'no rankings row for district 61'
        },
      },
    ],
  },
  {
    path: '/regions',
    sel: CITE_TRAINING_REGIONS,
    needs: [
      {
        file: ROLLUPS,
        check: b => (obj(obj(b)?.['world']) ? null : 'no world rollup'),
      },
    ],
  },
  {
    path: '/region/1/training',
    sel: CITE_TRAINING_REGION,
    needs: [
      {
        // RegionTrainingPage renders the note only when a district in the
        // region has training figures.
        file: ROLLUPS,
        check: b => {
          const ids = obj(obj(obj(b)?.['regions'])?.['01'])?.['districtIds']
          const districts = obj(obj(b)?.['districts'])
          if (!Array.isArray(ids)) return "no regions['01']"
          return ids.some(
            id => obj(districts?.[String(id)])?.['officerTraining']
          )
            ? null
            : "no officerTraining for any district in regions['01']"
        },
      },
    ],
  },
]

/** Reads each needed file through the CDN fixture (#2545) and records, per
 *  file, whether it was requested and why it cannot render the link. */
async function watchCiteData(
  page: Page,
  needs: CiteData[]
): Promise<Map<string, string[]>> {
  const seen = new Map<string, string[]>()
  for (const need of needs) {
    // Only the page's own date: copies at other dates (year end, month end)
    // feed other cards and do not decide whether this link renders.
    await page.route(`**/${need.file}`, async route => {
      const res = await fixtureFetch(route)
      let body: unknown
      let reason: string | null
      try {
        body = await res.json()
        reason = need.check(body)
      } catch (e) {
        reason = `unreadable (${res.status()}): ${String(e)}`
      }
      const list = seen.get(need.file) ?? []
      list.push(reason ?? '')
      seen.set(need.file, list)
      await route.fulfill({
        status: res.status(),
        ...(body === undefined ? { body: '' } : { json: body }),
        headers: { 'access-control-allow-origin': '*' },
      })
    })
  }
  return seen
}

/** Fails, naming the file and the gap, when the data cannot render the link. */
async function expectCiteData(
  seen: Map<string, string[]>,
  needs: CiteData[]
): Promise<void> {
  for (const { file } of needs) {
    await expect
      .poll(() => seen.get(file)?.length ?? 0, {
        message: `${file} was never requested`,
        timeout: 30_000,
      })
      .toBeGreaterThan(0)
    expect(
      seen.get(file)!.filter(Boolean),
      `${file} cannot render the link`
    ).toEqual([])
  }
}

interface CiteBox {
  h: number
  w: number
  offCentre: number
  misses: string[]
  overlaps: string[]
}

async function measureCite(
  page: Page,
  { path, sel, reveal, open, needs }: CiteRoute
): Promise<CiteBox[]> {
  const seen = await watchCiteData(page, needs)
  await page.goto(`${path}?date=${CITE_DATE}`, {
    waitUntil: 'networkidle',
    timeout: 60_000,
  })
  if (reveal) {
    const slot = page.locator(reveal).first()
    await slot.waitFor({ state: 'attached', timeout: 30_000 })
    await slot.scrollIntoViewIfNeeded()
  }
  await expectCiteData(seen, needs)
  if (open) {
    const toggle = page.locator(open)
    await toggle.first().waitFor({ state: 'attached', timeout: 30_000 })
    if (await toggle.first().isVisible()) await toggle.first().click()
  }
  await page.locator(sel).first().waitFor({ state: 'visible', timeout: 30_000 })
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(300)
  return page.locator(sel).evaluateAll(
    (els, interactive) => {
      const out: CiteBox[] = []
      for (const el of els as HTMLElement[]) {
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        const range = document.createRange()
        range.selectNodeContents(el)
        const textRects = Array.from(range.getClientRects())
        const others = Array.from(
          document.querySelectorAll(interactive.join(', '))
        ).filter(o => o !== el && !el.contains(o) && !o.contains(el))
        for (const [i, r] of Array.from(el.getClientRects()).entries()) {
          const t = textRects[i] ?? r
          const misses: string[] = []
          const points: [string, number, number][] = [
            ['centre', r.left + r.width / 2, r.top + r.height / 2],
            ['top-left', r.left + 1, r.top + 1],
            ['top-right', r.right - 1, r.top + 1],
            ['bottom-left', r.left + 1, r.bottom - 1],
            ['bottom-right', r.right - 1, r.bottom - 1],
          ]
          for (const [name, x, y] of points) {
            const hit = document.elementFromPoint(x, y)
            if (!(hit === el || (hit && el.contains(hit)))) {
              const c = (hit?.getAttribute('class') || '').split(/\s+/)[0]
              misses.push(`${name}→${hit?.tagName.toLowerCase()}.${c}`)
            }
          }
          const overlaps: string[] = []
          for (const o of others) {
            const cs = getComputedStyle(o)
            if (cs.display === 'none' || cs.visibility === 'hidden') continue
            for (const q of Array.from(o.getClientRects())) {
              if (q.width <= 1 || q.height <= 1) continue
              const ix = Math.min(r.right, q.right) - Math.max(r.left, q.left)
              const iy = Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top)
              if (ix > 0.5 && iy > 0.5) {
                overlaps.push(
                  `${o.tagName.toLowerCase()} "${(o.textContent || '').trim().slice(0, 24)}"`
                )
              }
            }
          }
          out.push({
            h: Math.round(r.height),
            w: Math.round(r.width),
            offCentre:
              Math.round(
                Math.abs(r.top + r.height / 2 - (t.top + t.height / 2)) * 10
              ) / 10,
            misses,
            overlaps,
          })
        }
      }
      return out
    },
    [...INTERACTIVE_SELECTORS]
  )
}

for (const { label, viewport, hasTouch } of [
  { label: '375px', viewport: VIEWPORT, hasTouch: false },
  { label: '768×1024 touch', viewport: TABLET, hasTouch: true },
] as const) {
  test.describe(`citation links at ${label} (#3317)`, () => {
    test.use({ viewport, hasTouch })
    // The data watch may still be serving a read when a test fails early.
    test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))
    for (const route of CITE_ROUTES) {
      const { path, sel } = route
      test(`${path} citation link clears ${FLOOR}px, centred, no overlap`, async ({
        page,
      }) => {
        test.setTimeout(90_000)
        const boxes = await measureCite(page, route)
        expect(boxes.length, `${sel} did not render`).toBeGreaterThan(0)
        for (const b of boxes) {
          expect(b.h, `${sel} box ${b.w}×${b.h}`).toBeGreaterThanOrEqual(FLOOR)
          expect(b.offCentre, `${sel} text off centre`).toBeLessThanOrEqual(2)
          expect(b.misses, `${sel} hit area not tappable`).toEqual([])
          expect(b.overlaps, `${sel} hit area overlaps`).toEqual([])
        }
      })
    }
  })
}

test.describe('citation links at 1280 mouse (#3317)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false })
  test.afterEach(({ page }) => page.unrouteAll({ behavior: 'ignoreErrors' }))
  for (const route of CITE_ROUTES) {
    const { path, sel } = route
    test(`${path} citation link keeps its compact mouse size`, async ({
      page,
    }) => {
      test.setTimeout(90_000)
      const boxes = await measureCite(page, route)
      expect(boxes.length, `${sel} did not render`).toBeGreaterThan(0)
      expect(boxes.filter(b => b.h > 24)).toEqual([])
    })
  }
})

test.describe('1280 mouse World pulse (#2645)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false })
  test('region rows keep the compact 32px pitch', async ({ page }) => {
    test.setTimeout(90_000)
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 })
    await page
      .locator('.world-pulse__table tbody tr')
      .first()
      .waitFor({ state: 'visible', timeout: 30_000 })
    await page.evaluate(() => document.fonts.ready)
    const rows = await page
      .locator('.world-pulse__table tbody tr')
      .evaluateAll(trs =>
        trs.map(tr => Math.round(tr.getBoundingClientRect().height))
      )
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.filter(h => h > 33)).toEqual([])
  })
})

test.describe('375px World pulse links (#2645)', () => {
  test.use({ viewport: VIEWPORT, hasTouch: false })
  test('region links in the World pulse clear the floor at 375', async ({
    page,
  }) => {
    test.setTimeout(90_000)
    const sel = '.world-pulse__table tbody th a'
    await page.goto('/', { waitUntil: 'networkidle', timeout: 60_000 })
    await page
      .locator(sel)
      .first()
      .waitFor({ state: 'visible', timeout: 30_000 })
    await page.evaluate(() => document.fonts.ready)
    const found = await measureInteractiveTargets(page, [sel], [sel])
    expect(found.length).toBeGreaterThan(0)
    expect(found.filter(f => f.h < FLOOR).map(describeTarget)).toEqual([])
  })
})
