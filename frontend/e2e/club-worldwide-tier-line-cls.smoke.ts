import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'
import { reportCls, type ClsShiftEntry } from './helpers/clsReport'
import { tierLineFit } from './helpers/tierLineFit'

/* The worldwide card's tier line must not move the page (#3517).
 *
 * A club that has reached a tier gets a "Nth club in the world to reach …"
 * line at the top of the worldwide standing card, and only
 * `global-club-race.json` says which clubs those are. The pending shell holds
 * a box for it when the district snapshot already shows the club at a tier
 * (`reserveReachedLine`); app-shell.css sizes that box at 2, 3 and 4 lines by
 * width. Those line counts are estimates, so this measures them.
 *
 * ── Method ───────────────────────────────────────────────────────────────
 * Club 7238597 (the club club-standing-card.smoke.ts uses, so its CDN files
 * are already in the fixture set). Its district analytics are answered with
 * the club at `Distinguished`, and the world file is held, then answered with
 * a reached row for the club in one of two wordings:
 *  - `longest`: President's Distinguished, a five-digit rank and a window
 *    "between … and …", the longest sentence the line can say;
 *  - `shortest`: Distinguished, rank 1, a window "by …".
 * The card is the same height pending and loaded in both, and page CLS stays
 * within the budget at fourteen widths from 320 to 1280 px, either side of each
 * breakpoint, light and dark. The longest wording (a year-long window) must
 * fit its box and leave at most one line spare; the shortest only leaves a
 * gap.
 * `layout-shift` is Chromium-only, so WebKit skips the CLS checks.
 */

const CLUB_ID = '7238597'
const CLUB = `/district/61/club/${CLUB_ID}`
/* Either side of each reserve's breakpoint (369.98, 439.98, 640, 1023.98 px),
 * a width where the wrap is widest (558), and the phone and desktop widths. */
const WIDTHS = [
  320, 360, 370, 375, 400, 439, 440, 558, 641, 768, 920, 1023, 1024, 1280,
] as const
const SCHEMES = ['light', 'dark'] as const
const PAGE_CLS_BUDGET = 0.01

const PENDING = '[data-testid="worldwide-standing-pending"]'
const LOADED = '[data-testid="worldwide-standing"]'
const REACHED_LINE = `${LOADED} p.worldwide-standing__reached`

type Wording = 'longest' | 'shortest'

const TIER_STANDING = {
  longest: {
    President: {
      reachedOn: '2026-05-28',
      observedAfter: '2025-05-28',
      rank: 12345,
    },
  },
  shortest: {
    Distinguished: { reachedOn: '2026-08-19', observedAfter: null, rank: 1 },
  },
} as const

declare global {
  interface Window {
    __tierLineShifts?: ClsShiftEntry[]
    __tierLinePageCls?: number
  }
}

const INSTALL_PROBES = () => {
  window.__tierLineShifts = []
  window.__tierLinePageCls = 0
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
        // The mini-map loads its own tiles; its inner shifts are not ours.
        const moved = (e.sources ?? []).filter(
          (s): s is typeof s & { node: Element } => s.node instanceof Element
        )
        const minimapOnly =
          moved.length > 0 &&
          moved.every(s => {
            const panel = s.node.closest('.club-minimap')
            return panel !== null && panel !== s.node
          })
        if (!minimapOnly) {
          window.__tierLinePageCls = (window.__tierLinePageCls ?? 0) + e.value
        }
        window.__tierLineShifts?.push({
          t: Math.round(e.startTime),
          value: e.value,
          sources: moved.map(
            s =>
              `${s.node.tagName}.${s.node.className.toString().split(' ').join('.')} ` +
              `dy ${Math.round(s.currentRect.top - s.previousRect.top)}`
          ),
        })
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {
    // WebKit has no layout-shift entries.
  }
}

/** Answers the district analytics with the club at a tier. */
async function showClubAtATier(page: Page): Promise<void> {
  await page.route('**/analytics/district_61_analytics.json', async route => {
    const res = await fixtureFetch(route)
    if (res.status() !== 200) {
      throw new Error(`${route.request().url()} answered ${res.status()}`)
    }
    // The file is { metadata, data: { allClubs } } (districtAnalyticsFileQuery.ts).
    const body = (await res.json()) as {
      data?: { allClubs?: { clubId: string; distinguishedLevel?: string }[] }
    }
    const club = body.data?.allClubs?.find(c => c.clubId === CLUB_ID)
    if (!club) {
      throw new Error(
        `${route.request().url()} has no club ${CLUB_ID} to show at a tier`
      )
    }
    club.distinguishedLevel = 'Distinguished'
    await route.fulfill({
      status: 200,
      json: body,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
}

/** Holds the world read until `release()`, then adds a reached row for the club. */
async function holdWorldRead(
  page: Page,
  wording: Wording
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
    const body = (await res.json()) as { reached?: unknown[] }
    body.reached = [
      ...(body.reached ?? []),
      {
        clubId: CLUB_ID,
        clubName: 'Smoke club',
        districtId: '61',
        current: null,
        tiers: TIER_STANDING[wording],
        official: null,
      },
    ]
    await route.fulfill({
      status: 200,
      json: body,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
  return { release: () => release() }
}

const height = (page: Page, selector: string): Promise<number> =>
  page
    .locator(selector)
    .first()
    .evaluate(el => Math.round(el.getBoundingClientRect().height * 10) / 10)

test.describe('the worldwide tier line holds still (#3517)', () => {
  for (const width of WIDTHS) {
    for (const scheme of SCHEMES) {
      for (const wording of ['longest', 'shortest'] as const) {
        test(`${CLUB} at ${width}px (${scheme}, ${wording} wording): the card keeps its height`, async ({
          page,
          browserName,
        }, testInfo) => {
          test.setTimeout(180_000)
          await page.emulateMedia({ colorScheme: scheme })
          await page.setViewportSize({ width, height: 900 })
          await page.addInitScript(INSTALL_PROBES)
          await showClubAtATier(page)
          const held = await holdWorldRead(page, wording)

          await page.goto(CLUB, { waitUntil: 'load', timeout: 90_000 })
          const pending = page.locator(PENDING)
          await pending.waitFor({ state: 'attached', timeout: 60_000 })
          await page.evaluate(() => document.fonts.ready.then(() => undefined))
          // Settle what sits above the card first ("Recent changes" swaps its
          // skeleton rows when it nears the viewport), as the standing-card
          // smoke does, so only this card's arrival is measured.
          const changes = page.locator('.club-changes')
          if ((await changes.count()) > 0) {
            await changes.evaluate(el => el.scrollIntoView({ block: 'end' }))
            await expect(
              page.locator('.club-changes__row--skeleton')
            ).toHaveCount(0, { timeout: 30_000 })
          }
          await pending.scrollIntoViewIfNeeded()
          const pendingH = await height(page, PENDING)
          const pendingLine = await height(
            page,
            `${PENDING} .worldwide-standing__reached`
          )
          await page.evaluate(() => {
            window.__tierLineShifts = []
            window.__tierLinePageCls = 0
          })

          held.release()
          await expect(page.locator(REACHED_LINE)).toContainText(
            'club in the world to reach',
            { timeout: 30_000 }
          )
          await page.waitForTimeout(1_000)
          const loadedH = await height(page, LOADED)
          const loadedLine = await height(page, REACHED_LINE)
          const fit = await page.locator(REACHED_LINE).evaluate(el => {
            const range = document.createRange()
            range.selectNodeContents(el)
            return {
              text: Math.round(range.getBoundingClientRect().height * 10) / 10,
              line: parseFloat(getComputedStyle(el).lineHeight),
            }
          })

          expect(
            loadedH,
            `card ${pendingH}px pending, ${loadedH}px loaded (line box ${pendingLine}px pending, ${loadedLine}px loaded, text ${fit.text}px)`
          ).toBe(pendingH)
          if (wording === 'longest') {
            // Whole lines, not pixels: a Range over n lines is a little under
            // n * line high and the remainder differs by platform (tierLineFit).
            const lines = tierLineFit({
              text: fit.text,
              box: pendingLine,
              line: fit.line,
            })
            const said = `${lines.textLines} lines of text (${fit.text}px) in a ${lines.boxLines}-line box (${pendingLine}px, line ${fit.line}px)`
            // Lower bound: the text fits the reserve.
            expect(
              lines.spare,
              `${said}: the text overflows`
            ).toBeGreaterThanOrEqual(0)
            // Upper bound: at most one line of gap (the rule allows it in
            // some bands, to cover Linux text running wider than macOS).
            expect(
              lines.spare,
              `${said}: more than a line spare`
            ).toBeLessThanOrEqual(1)
          }

          if (browserName === 'chromium') {
            const shifts = await page.evaluate(
              () => window.__tierLineShifts ?? []
            )
            const cls = await page.evaluate(() => window.__tierLinePageCls ?? 0)
            reportCls(
              testInfo,
              `${CLUB} ${width}px ${scheme} ${wording}`,
              shifts
            )
            expect(
              cls,
              `page CLS ${cls} (budget ${PAGE_CLS_BUDGET}):\n  ${shifts
                .flatMap(s => s.sources)
                .join('\n  ')}`
            ).toBeLessThan(PAGE_CLS_BUDGET)
          }
        })
      }
    }
  }
})
