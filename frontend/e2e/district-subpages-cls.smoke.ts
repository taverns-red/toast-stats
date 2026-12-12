import { test, expect, type Page, type Route } from './fixtures/test'
import { reportCls } from './helpers/clsReport'
import { fixtureFetch } from './helpers/cdnFixtures'
import { newestMonthEndOnOrBefore } from '../src/utils/snapshotPoints'

/* CLS budget for the routed district subpages `/district/:id/*` (#1837).
 *
 * ── The blind spot this closes ───────────────────────────────────────────
 * `lighthouserc.js` loads only `/`, and `district-overview-cls.smoke.ts` only
 * the Overview hub. The eight subpages had no CLS gate at all, and on prod
 * 2.48.0 three of them shifted well past budget on a throttled cold load:
 * divisions 0.20, analytics 0.24, action-list 0.23 at 375px, analytics 0.30
 * at 1280px. Every source was a slot that rendered nothing (or an
 * empty-data state) while the per-district date index was still in flight —
 * the page's queries are disabled until the dates resolve, so `isLoading` is
 * false and the `isLoading && <Skeleton/>` arm never painted — followed by
 * the loaded content landing above content that was already on screen, and
 * at 1280px the shell footer being pushed off the short loading page.
 *
 * ── Method ───────────────────────────────────────────────────────────────
 * The Lighthouse mobile profile (150ms RTT, 1.6 Mbps, 4x CPU) on a cold
 * cache, a `layout-shift` observer installed before navigation via
 * `addInitScript`, against the deployed preview channel (BASE_URL). The
 * throttling is load-bearing: unthrottled, the dates and the data land in the
 * first frames and every 375px shift above read 0 on prod.
 *
 * Chromium-only: `layout-shift` and CDP throttling are Chromium APIs, so the
 * webkit project skips rather than silently passing.
 *
 * ── Reading a failure ────────────────────────────────────────────────────
 * The message prints every entry and its named sources. Read the sources,
 * not the total: a moved node means something above it changed height; the
 * node whose own height changed is the slot to reserve.
 */

const CLS_BUDGET = 0.1

/* The division and area entity pages (#1896) are held to 0.05, the issue's
 * acceptance bar: they are short pages, so a loading state that drops the page
 * chrome lets the shell footer show and then pushes it off (0.059 at 1280). */
const ENTITY_CLS_BUDGET = 0.05

const ENTITY_PAGES = [
  '/district/61/division/A',
  '/district/61/division/A/area/01',
] as const

const VIEWPORTS = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'desktop', width: 1280, height: 900 },
] as const

const SUBPAGES = [
  'changes',
  'clubs',
  'divisions',
  'grid',
  // The club map (#1784): the map box is reserved before MapLibre arrives.
  'map',
  // The Club Growth funnel (#1794).
  'growth',
  // Education awards PYTD (#1793).
  'education',
  // Meeting-time heatmap (#1796).
  'meetings',
  // Officer training (#2296).
  'training',
  // Council credentials (#2300): routed, not in the subnav.
  'council',
  // Charter cohort survival (#1817), under Growth: the loading slot is
  // reserved taller than the viewport.
  'growth/survival',
  // One prospective club's charter checklist (#2303), under Growth. A real
  // D61 prospective club on 2026-10-27; once it charters the page shows its
  // "not a prospective club" state, which is measured the same way.
  'growth/prospective/28679454',
  'trends',
  'rankings',
  'action-list',
  // The phone clubs list has two shapes (#1833): grouped by division in the
  // default view, one flat list once the user re-sorts or filters. The bare
  // `clubs` entry above is the grouped view; this is the flat one.
  'clubs?sort=name&dir=desc',
] as const

/* Lighthouse's mobile profile, applied through CDP. */
const LIGHTHOUSE_MOBILE_NETWORK = {
  offline: false,
  latency: 150,
  downloadThroughput: (1.6 * 1024 * 1024) / 8,
  uploadThroughput: (750 * 1024) / 8,
}
const LIGHTHOUSE_MOBILE_CPU_SLOWDOWN = 4

/* Every loading placeholder the subpages render. The number is read only
 * after none is left, so an all-zeros CLS cannot come from a page that never
 * left its loading state. */
const PENDING_SELECTOR =
  '[aria-label^="Loading"], .chart-skeleton, .animate-pulse'

interface ShiftEntry {
  t: number
  value: number
  sources: string[]
}

declare global {
  interface Window {
    __clsEntries?: ShiftEntry[]
  }
}

const INSTALL_OBSERVER = () => {
  window.__clsEntries = []
  new PerformanceObserver(list => {
    for (const raw of list.getEntries()) {
      const e = raw as PerformanceEntry & {
        hadRecentInput: boolean
        value: number
        sources?: {
          node?: Element
          previousRect?: DOMRect
          currentRect?: DOMRect
        }[]
      }
      if (e.hadRecentInput) continue
      const rect = (r?: DOMRect) =>
        r
          ? `x${Math.round(r.x)} y${Math.round(r.y)} w${Math.round(r.width)} h${Math.round(r.height)}`
          : '-'
      const name = (el: Element) => {
        const cls = (el.className ?? '').toString().split(' ')[0]
        const label =
          el.getAttribute('data-testid') ?? el.getAttribute('aria-label')
        return `${el.tagName}.${cls}${label ? `[${label}]` : ''}`
      }
      window.__clsEntries?.push({
        t: Math.round(e.startTime),
        value: Number(e.value.toFixed(5)),
        sources: (e.sources ?? []).map(s => {
          const el = s.node as HTMLElement | undefined
          if (!el) {
            return `<DETACHED> ${rect(s.previousRect)} -> ${rect(s.currentRect)}`
          }
          // A bare `div.flex` names nothing; the ancestors and the opening
          // markup say which component moved.
          const path: string[] = []
          for (
            let p = el.parentElement, i = 0;
            p && i < 3;
            p = p.parentElement, i++
          ) {
            path.push(name(p))
          }
          const html = el.outerHTML.slice(0, 100).replace(/\s+/g, ' ')
          return `<${name(el)}> in ${path.join(' < ')} ${rect(s.previousRect)} -> ${rect(s.currentRect)} | ${html}`
        }),
      })
    }
  }).observe({ type: 'layout-shift', buffered: true })
}

/* Cold, throttled load of `path`; returns the summed CLS and a readable
 * per-entry breakdown. `ready` proves the page left its loading state. */
async function measureCls(
  page: Page,
  path: string,
  vp: { width: number; height: number },
  ready: string
): Promise<{ total: number; breakdown: string }> {
  await page.setViewportSize({ width: vp.width, height: vp.height })

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
  await cdp.send('Network.emulateNetworkConditions', LIGHTHOUSE_MOBILE_NETWORK)
  await cdp.send('Emulation.setCPUThrottlingRate', {
    rate: LIGHTHOUSE_MOBILE_CPU_SLOWDOWN,
  })

  await page.addInitScript(INSTALL_OBSERVER)
  // `networkidle`, not `load`: the data reads chain off the date index
  // after `load`, and a page still waiting on them renders no
  // placeholder at all on prod — the very bug — so the pending-selector
  // wait below would pass on a page that never loaded.
  await page.goto(path, { waitUntil: 'networkidle', timeout: 120_000 })

  // Sanity gate: the page rendered and every placeholder resolved.
  await page.locator(ready).first().waitFor({
    state: 'attached',
    timeout: 60_000,
  })
  await page.waitForFunction(
    sel => document.querySelector(sel) === null,
    PENDING_SELECTOR,
    { timeout: 120_000 }
  )
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  // Let late independent queries land before sampling.
  await page.waitForTimeout(3_000)

  const entries = await page.evaluate(() => window.__clsEntries ?? [])
  reportCls(test.info(), `${path} @${vp.width}px`, entries)
  const total = Number(entries.reduce((a, e) => a + e.value, 0).toFixed(5))
  const breakdown = entries
    .filter(e => e.value > 0.0005)
    .map(e => `  t=${e.t}ms value=${e.value}\n    ${e.sources.join('\n    ')}`)
    .join('\n')
  return { total, breakdown }
}

test.describe('district subpages CLS on a throttled cold load (#1837)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const vp of VIEWPORTS) {
    for (const sub of SUBPAGES) {
      const path = `/district/61/${sub}`
      test(`${path} at ${vp.width}px stays inside the 0.1 CLS budget`, async ({
        page,
      }) => {
        test.setTimeout(180_000)
        const { total, breakdown } = await measureCls(
          page,
          path,
          vp,
          '.district-detail-page'
        )
        expect(
          total,
          `${path} CLS at ${vp.width}px is ${total} (budget ${CLS_BUDGET}) on ${page.url()}\n` +
            `Largest contributors — read the sources, not the total:\n${breakdown}`
        ).toBeLessThan(CLS_BUDGET)
      })
    }
  }
})

/* The Action List intro on a cold load at an off-season pinned date (#2830).
 * The intro reserves the clauses the pinned date allows (#2524). While the date
 * index loaded the page used to reserve the longest sentence, so off-season
 * the final sentence was one line shorter and the controls and sections moved
 * up ~21px (CLS ~0.01) once the skeleton dropped. That is far inside the 0.1
 * budget above, so this asserts the cause: the reserve is one set of clauses
 * for its whole life, and it is the set the final sentence names. The font
 * swap is checked separately below (#2922). 2026-10-24 sits between
 * officer-training rounds. */
test.describe('Action List intro off-season, cold load (#2830)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const vp of VIEWPORTS) {
    test(`/district/61/action-list?date=2026-10-24 at ${vp.width}px reserves the clauses the final intro names`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      type IntroLog = { reserved: string[]; final: string }
      // The clauses, order-free: the reserve and the final sentence differ in
      // order only, and "and" joins the last clause.
      await page.addInitScript(() => {
        const log: IntroLog = { reserved: [], final: '' }
        ;(window as unknown as { __intro: IntroLog }).__intro = log
        const clauses = (t: string) =>
          t
            .replace(/^.*district:\s*/, '')
            .replace(/\.\s*Filter.*$/, '')
            .split(/,\s*(?:and\s+)?|\s+and\s+/)
            .sort()
            .join('|')
        const tick = () => {
          const el = document.querySelector('.action-list-page__subtitle')
          if (el) {
            const c = clauses(el.textContent ?? '')
            if (el.classList.contains('action-list-page__subtitle--reserved')) {
              if (!log.reserved.includes(c)) log.reserved.push(c)
            } else {
              log.final = c
            }
          }
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
      await measureCls(
        page,
        '/district/61/action-list?date=2026-10-24',
        vp,
        '.district-detail-page'
      )
      const intro = await page.evaluate(
        () => (window as unknown as { __intro: IntroLog }).__intro
      )
      // The reserve was up and then released: the page took the skeleton path.
      expect(
        intro.reserved.length,
        'the intro reserve never showed'
      ).toBeGreaterThan(0)
      expect(
        intro.reserved,
        `The reserve changed while the skeleton was up on ${page.url()}`
      ).toHaveLength(1)
      expect(
        intro.reserved[0],
        `The reserve names other clauses than the final sentence on ${page.url()}`
      ).toBe(intro.final)
    })
  }
})

/* The Action List intro across the web-font swap (#2922). When the swap lands
 * is a race, so the woff2 requests are held until the page settles on the
 * fallback faces, then released. Its old `max-width: 60ch` narrowed from
 * 438.8px to 417.5px at the swap and moved the controls down 21px (1280). At
 * 375 the column is narrower than the measure, so that case is a guard. */
test.describe('Action List intro across the web-font swap (#2922)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'measured in Chromium, like the CLS budgets above'
  )

  const introGeometry = (page: Page) =>
    page.evaluate(() => {
      const box = (sel: string) =>
        document.querySelector(sel)?.getBoundingClientRect()
      const intro = box('.action-list-page__subtitle')
      return {
        introW: Math.round(intro?.width ?? -1),
        introH: Math.round(intro?.height ?? -1),
        controlsY: Math.round(box('.action-list-page__controls')?.y ?? -1),
      }
    })

  for (const vp of VIEWPORTS) {
    test(`/district/61/action-list?date=2026-10-24 at ${vp.width}px keeps the controls in place when the fonts swap in`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const held: Route[] = []
      await page.route('**/*.woff2', route => {
        held.push(route)
      })
      await page.goto('/district/61/action-list?date=2026-10-24', {
        waitUntil: 'domcontentloaded',
        timeout: 120_000,
      })
      await page
        .locator(
          '.action-list-page__subtitle:not(.action-list-page__subtitle--reserved)'
        )
        .waitFor({ state: 'visible', timeout: 120_000 })
      await page.waitForFunction(
        sel => document.querySelector(sel) === null,
        PENDING_SELECTOR,
        { timeout: 120_000 }
      )
      // The settle measureCls uses. Not networkidle: the held fonts are
      // in-flight requests, so the page never goes idle until they are freed.
      await page.waitForTimeout(3_000)
      expect(
        held.some(route => route.request().url().includes('source-sans-3')),
        'the page requested no Source Sans 3 woff2'
      ).toBe(true)
      const fallback = await introGeometry(page)

      await page.unroute('**/*.woff2')
      await Promise.all(held.map(route => route.fallback()))
      const loaded = await page.evaluate(async () => {
        const faces = await document.fonts.load('400 14px "Source Sans 3"', 'a')
        await document.fonts.ready
        await new Promise(r => requestAnimationFrame(() => r(null)))
        await new Promise(r => requestAnimationFrame(() => r(null)))
        return faces.filter(f => f.status === 'loaded').length
      })
      expect(loaded, 'Source Sans 3 never loaded').toBeGreaterThan(0)
      const swapped = await introGeometry(page)

      expect(
        swapped,
        `The intro or controls moved at the font swap on ${page.url()}`
      ).toEqual(fallback)
    })
  }
})

/* The Clubs table picks its columns from the width tier (#2676, risk R-4:
 * CLS <= 0.1 at 768, 1024 and 1280). 1280 is covered by the `clubs` entry in
 * SUBPAGES above; 375 renders the phone list instead. This adds the tablet
 * and laptop tiers, gated on the table itself having rendered rows. */
const CLUBS_TIER_VIEWPORTS = [
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'laptop', width: 1024, height: 768 },
] as const

test.describe('Clubs table CLS at the tablet and laptop tiers (#2676)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const vp of CLUBS_TIER_VIEWPORTS) {
    test(`/district/61/clubs at ${vp.width}px stays inside the 0.1 CLS budget`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      const { total, breakdown } = await measureCls(
        page,
        '/district/61/clubs',
        vp,
        '#clubs-table tbody tr'
      )
      expect(
        total,
        `Clubs table CLS at ${vp.width}px is ${total} (budget ${CLS_BUDGET}) on ${page.url()}\n` +
          `Largest contributors — read the sources, not the total:\n${breakdown}`
      ).toBeLessThan(CLS_BUDGET)
    })
  }
})

/* Every other subpage at 1024px (#3400). At this width the header's intro
 * shares a row with the date controls, so a freshness pill that lands with
 * the dates narrows the intro, rewraps it and moves the page down. Clubs is
 * measured above. */
const LAPTOP_VIEWPORT = { width: 1024, height: 768 } as const
const LAPTOP_SUBPAGES = SUBPAGES.filter(sub => !sub.startsWith('clubs'))

test.describe('district subpages CLS at 1024px (#3400)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const sub of LAPTOP_SUBPAGES) {
    const path = `/district/61/${sub}`
    test(`${path} at 1024px stays inside the 0.1 CLS budget`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      const { total, breakdown } = await measureCls(
        page,
        path,
        LAPTOP_VIEWPORT,
        '.district-detail-page'
      )
      expect(
        total,
        `${path} CLS at 1024px is ${total} (budget ${CLS_BUDGET}) on ${page.url()}\n` +
          `Largest contributors — read the sources, not the total:\n${breakdown}`
      ).toBeLessThan(CLS_BUDGET)
    })
  }
})

/* Side by side (980px+) the note's row is empty until the revisions index
 * lands, then one line tall; on a page with no lede (growth/survival) the
 * header follows the action column, so the section tabs dropped about 6px. The
 * CLS budgets are too loose to see it, so this compares the tab row's y before
 * and after the note fills. The row is `district-subnav` (>= 768px);
 * `district-section-bar` is the phone-only bottom bar and is never in the DOM
 * at these widths (DistrictSubnav.tsx, PHONE_SECTION_BAR_QUERY). */
test.describe('revised note on a page with no lede (#3474)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'measured in Chromium, like the CLS budgets above'
  )

  const CORS = { 'access-control-allow-origin': '*' }
  const nextDay = (iso: string) =>
    new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000)
      .toISOString()
      .slice(0, 10)

  for (const width of [980, 1024, 1280]) {
    test(`/district/61/growth/survival at ${width}px keeps the section tabs in place when the note fills`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      await page.setViewportSize({ width, height: 900 })

      // The newest month end: the only date the header asks revisions for.
      let latest = ''
      await page.route('**/v1/latest.json', async route => {
        const res = await fixtureFetch(route)
        const body = (await res.json()) as { latestSnapshotDate: string }
        latest = body.latestSnapshotDate
        await route.fulfill({ status: res.status(), json: body, headers: CORS })
      })
      await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 120_000 })
      await expect
        .poll(() => latest, { timeout: 60_000, message: 'no latest.json read' })
        .not.toBe('')
      const monthEnd = newestMonthEndOnOrBefore(latest)

      // Hold the index, then answer it with a district 61 revision.
      let requested = false
      let release: () => void = () => undefined
      const gate = new Promise<void>(resolve => (release = resolve))
      const revisedOn = nextDay(monthEnd)
      await page.route(
        `**/snapshots/${monthEnd}/revisions/index.json`,
        async route => {
          requested = true
          await gate
          const revision = (asOf: string, closing: boolean) => ({
            asOf,
            collectedAt: `${asOf}T06:00:00.000Z`,
            closing,
            successfulDistricts: ['61'],
          })
          await route.fulfill({
            status: 200,
            headers: CORS,
            json: {
              schemaVersion: 1,
              monthEnd,
              dataMonth: monthEnd.slice(0, 7),
              revisions: [revision(monthEnd, false), revision(revisedOn, true)],
              final: null,
            },
          })
        }
      )
      await page.route(
        `**/snapshots/${monthEnd}/metadata.json`,
        async route => {
          await route.fulfill({
            status: 200,
            headers: CORS,
            json: { collectionDate: revisedOn },
          })
        }
      )

      await page.goto(`/district/61/growth/survival?date=${monthEnd}`, {
        waitUntil: 'domcontentloaded',
        timeout: 120_000,
      })
      await page.locator('.district-detail-page').waitFor({
        state: 'attached',
        timeout: 60_000,
      })
      await page.waitForFunction(
        sel => document.querySelector(sel) === null,
        PENDING_SELECTOR,
        { timeout: 120_000 }
      )
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      await page.waitForTimeout(3_000)
      expect(
        requested,
        `The page never asked for ${monthEnd}'s revisions index on ${page.url()}`
      ).toBe(true)

      const barY = () =>
        page.evaluate(
          () =>
            document
              .querySelector('[data-testid="district-subnav"]')
              ?.getBoundingClientRect().y ?? -1
        )
      const before = await barY()
      expect(before, 'the section tabs never rendered').toBeGreaterThan(0)

      release()
      await page
        .locator('[data-testid="district-revised-note"] a')
        .waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(500)

      const note = await page.evaluate(() => {
        const el = document.querySelector(
          '[data-testid="district-revised-note"]'
        )
        return {
          height: el?.getBoundingClientRect().height ?? -1,
          lineHeight: el ? parseFloat(getComputedStyle(el).lineHeight) : -1,
        }
      })
      expect(
        note.height,
        `The filled note is ${note.height}px tall, not its one ${note.lineHeight}px line: it wrapped on ${page.url()}`
      ).toBe(note.lineHeight)
      expect(
        await barY(),
        `The section tabs moved when the revised note filled on ${page.url()}`
      ).toBe(before)
    })
  }
})

test.describe('division and area entity pages CLS (#1896)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const vp of VIEWPORTS) {
    for (const path of ENTITY_PAGES) {
      test(`${path} at ${vp.width}px stays inside the 0.05 CLS budget`, async ({
        page,
      }) => {
        test.setTimeout(180_000)
        // The loaded page's own heading; the loading state has no h1.
        const { total, breakdown } = await measureCls(
          page,
          path,
          vp,
          'h1.districts-page-header__title'
        )
        expect(
          total,
          `${path} CLS at ${vp.width}px is ${total} (budget ${ENTITY_CLS_BUDGET}) on ${page.url()}\n` +
            `Largest contributors — read the sources, not the total:\n${breakdown}`
        ).toBeLessThan(ENTITY_CLS_BUDGET)
      })
    }
  }
})

/* Region and world What Changed (#2476): the date index and the two dates'
 * rankings files resolve separately, so the controls and the result slot are
 * reserved while they load. Same throttled cold load and budget as the
 * district subpages. */
const CHANGES_PAGES = ['/region/05/changes', '/regions/changes'] as const

test.describe('region and world What Changed CLS (#2476)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const vp of VIEWPORTS) {
    for (const path of CHANGES_PAGES) {
      test(`${path} at ${vp.width}px stays inside the 0.1 CLS budget`, async ({
        page,
      }) => {
        test.setTimeout(180_000)
        // The loaded diff, not the page chrome: proves the pair resolved.
        const { total, breakdown } = await measureCls(
          page,
          path,
          vp,
          '[data-testid="rankings-changes"]'
        )
        expect(
          total,
          `${path} CLS at ${vp.width}px is ${total} (budget ${CLS_BUDGET}) on ${page.url()}\n` +
            `Largest contributors — read the sources, not the total:\n${breakdown}`
        ).toBeLessThan(CLS_BUDGET)
      })
    }
  }
})

/* Count placeholders on the Divisions page take the same box as the counts
 * (#2793). District 86 has longer labels than District 61: "○ Not
 * distinguished" chips, a "Distinguished (Provisional)" badge with its info
 * button, and "+N qualifying today" in the area table. Placeholders sized to
 * D61's labels re-flowed those columns when the counts landed. The analytics
 * read is held so the placeholders paint for certain; then every area-table
 * column and every division chip must keep its width, and CLS stays in budget.
 * 375 shows the chips, 768 the compact table, 1280 the full table. */
const COUNT_BOX_DISTRICTS = ['61', '86'] as const
const COUNT_BOX_VIEWPORTS = [
  { name: 'phone', width: 375, height: 812 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'desktop', width: 1280, height: 900 },
] as const
const ANALYTICS_HOLD_MS = 2_000
/* Font metrics may nudge a box by a pixel or two; the D61-tuned sizes were
 * 50–70px off. */
const BOX_TOLERANCE_PX = 4

type BoxWidths = Record<string, number>
interface CountBoxLog {
  pending: BoxWidths | null
  final: BoxWidths | null
}

const INSTALL_COUNT_BOX_SAMPLER = () => {
  const log: CountBoxLog = { pending: null, final: null }
  ;(window as unknown as { __countBoxes: CountBoxLog }).__countBoxes = log
  const widths = (): BoxWidths => {
    const out: BoxWidths = {}
    document
      .querySelectorAll(
        'table.entity-table--areas, table.priority-columns__table'
      )
      .forEach((table, t) => {
        table.querySelectorAll('thead th').forEach((th, i) => {
          out[`table ${t + 1} column ${i + 1}`] = Math.round(
            th.getBoundingClientRect().width
          )
        })
      })
    document.querySelectorAll('.mobile-row__chip').forEach((chip, i) => {
      out[`chip ${i + 1}`] = Math.round(chip.getBoundingClientRect().width)
    })
    return out
  }
  const tick = () => {
    if (document.querySelector('[data-testid="distinguished-pending"]')) {
      log.pending = widths()
    } else if (log.pending) {
      log.final = widths()
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

test.describe('Divisions page count placeholders keep their box (#2793)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'layout-shift + CDP throttling are Chromium-only'
  )

  for (const district of COUNT_BOX_DISTRICTS) {
    for (const vp of COUNT_BOX_VIEWPORTS) {
      const path = `/district/${district}/divisions`
      test(`${path} at ${vp.width}px: placeholders and counts share one box`, async ({
        page,
      }) => {
        test.setTimeout(180_000)
        await page.addInitScript(INSTALL_COUNT_BOX_SAMPLER)
        await page.route(
          '**/analytics/district_*_analytics.json',
          async route => {
            await new Promise(r => setTimeout(r, ANALYTICS_HOLD_MS))
            await route.fallback()
          }
        )
        const { total, breakdown } = await measureCls(
          page,
          path,
          vp,
          '.district-detail-page'
        )
        const log = await page.evaluate(
          () =>
            (window as unknown as { __countBoxes: CountBoxLog }).__countBoxes
        )
        expect(log.pending, 'the count placeholders never painted').not.toBe(
          null
        )
        const boxes = Object.entries(log.pending ?? {})
          .filter(([key]) => log.final?.[key] !== undefined)
          .map(([key, before]) => ({
            key,
            before,
            after: log.final?.[key] ?? 0,
          }))
        const moved = boxes.filter(
          b => Math.abs(b.after - b.before) > BOX_TOLERANCE_PX
        )
        expect(
          moved,
          `Boxes that changed width when the counts landed on ${page.url()}:\n` +
            boxes
              .map(b => `  ${b.key}: ${b.before}px -> ${b.after}px`)
              .join('\n')
        ).toEqual([])
        expect(
          total,
          `${path} CLS at ${vp.width}px is ${total} (budget ${CLS_BUDGET}) on ${page.url()}\n` +
            `Largest contributors — read the sources, not the total:\n${breakdown}`
        ).toBeLessThan(CLS_BUDGET)
      })
    }
  }
})
