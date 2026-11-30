import { test, expect, type Page } from './fixtures/test'

/* Text centring in the Awards meta row and the /clubs podium rows (#3315,
 * split from #2754 item 1, first measured in #2645 as REF-10/REF-11/UNIT-41).
 *
 * The base layer floors `a[href]` at a 44px min-height (48px from 1024 up).
 * A link that is a FLEX ITEM is blockified, so the floor applies and its one
 * line of text paints at the TOP of the tall box, while its neighbours are
 * centred by `align-items: center`. Two places did this:
 *  - the Awards card meta row: "✓ N achieved" and the "Methodology" link;
 *  - the /clubs podium: the club name link and its district chip.
 *
 * Why this shape (same as breadcrumb-alignment.smoke.ts, #1387):
 *  - jsdom has no layout, so only real geometry proves the pixels line up.
 *  - We measure the TEXT (a Range over each text node), not the box: the bug
 *    is that the link's box and its glyphs disagree, so a box check passes.
 *  - Only rows whose parts are all one line are compared; a wrapped club name
 *    has its own centre and is skipped rather than guessed at.
 *  - The link boxes must keep the tap floor exactly: the fix moves the text,
 *    never the box, so mouse sizes and row heights don't change.
 */

const VIEWPORTS = [
  { label: '375', width: 375, height: 812 },
  { label: '768', width: 768, height: 1024 },
  { label: '1280', width: 1280, height: 900 },
]

/** The issue's acceptance tolerance. */
const TOLERANCE_PX = 2

interface Part {
  text: string
  /** Vertical centre of the rendered text, across all its text nodes. */
  centre: number
  /** Distinct line tops: 1 means the part renders on one line. */
  lines: number
  isLink: boolean
  boxHeight: number
}

interface Row {
  where: string
  parts: Part[]
}

/** Measures the direct children of every element matching `rowSelector`.
 *  `linkSelector` marks the link whose box must keep the tap floor. */
async function measureRows(
  page: Page,
  rowSelector: string,
  linkSelector: string
): Promise<Row[]> {
  return page.evaluate(
    ([selector, linkSelector]) => {
      function measurePart(el: Element) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let top = Infinity
        let bottom = -Infinity
        const tops = new Set<number>()
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          if (!(n.textContent || '').trim()) continue
          const range = document.createRange()
          range.selectNodeContents(n)
          for (const r of Array.from(range.getClientRects())) {
            if (r.height === 0) continue
            top = Math.min(top, r.top)
            bottom = Math.max(bottom, r.bottom)
            tops.add(Math.round(r.top))
          }
        }
        if (tops.size === 0) return null
        return {
          text: (el.textContent || '').trim().slice(0, 40),
          centre: (top + bottom) / 2,
          lines: tops.size,
          isLink: el.matches(linkSelector),
          boxHeight: el.getBoundingClientRect().height,
        }
      }

      return Array.from(document.querySelectorAll(selector)).map((row, i) => ({
        where: `${selector}[${i}]`,
        parts: Array.from(row.children)
          .map(measurePart)
          .filter((p): p is NonNullable<typeof p> => p !== null),
      }))
    },
    [rowSelector, linkSelector] as const
  )
}

function assertCentred(rows: Row[], label: string): number {
  let compared = 0
  for (const row of rows) {
    if (row.parts.length < 2) continue
    if (row.parts.some(p => p.lines > 1)) continue
    compared++
    const centres = row.parts.map(p => p.centre)
    const spread = Math.max(...centres) - Math.min(...centres)
    expect(
      spread,
      `${label} ${row.where}: text centres differ by ${spread.toFixed(1)}px — ` +
        row.parts.map(p => `"${p.text}" ${p.centre.toFixed(1)}`).join('; ')
    ).toBeLessThanOrEqual(TOLERANCE_PX)
  }
  return compared
}

/** The base layer's floor for `a[href]` at this width (responsive.css). */
function linkFloor(width: number): number {
  return width >= 1024 ? 48 : 44
}

function assertLinkBoxesKeepFloor(rows: Row[], width: number, label: string) {
  const floor = linkFloor(width)
  for (const row of rows) {
    for (const p of row.parts.filter(p => p.isLink && p.lines === 1)) {
      expect(
        Math.round(p.boxHeight),
        `${label} ${row.where}: "${p.text}" box is ${p.boxHeight}px, not ${floor}`
      ).toBe(floor)
    }
  }
}

async function load(page: Page, path: string, sentinel: string) {
  await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })
  await page.locator(sentinel).first().waitFor({ timeout: 30_000 })
  // Font swaps reflow text; measure after they settle.
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(300)
}

for (const { label, width, height } of VIEWPORTS) {
  test.describe(`${label}px`, () => {
    test.use({ viewport: { width, height } })

    test(`Awards meta row text is centred — ${label}`, async ({ page }) => {
      test.setTimeout(90_000)
      await load(page, '/awards', '.awards-page-card__methodology-link')

      const rows = await measureRows(
        page,
        '.awards-page-card__meta',
        '.awards-page-card__methodology-link'
      )
      // Non-vacuity: the meta row only has a neighbour to compare against when
      // an award has winners, and the three award cards normally do.
      expect(
        assertCentred(rows, label),
        'no meta row had two one-line parts to compare'
      ).toBeGreaterThan(0)
      assertLinkBoxesKeepFloor(rows, width, label)
    })

    test(`/clubs podium row text is centred — ${label}`, async ({ page }) => {
      test.setTimeout(90_000)
      await load(page, '/clubs', '.race-podium__club-link')

      const rows = await measureRows(
        page,
        '.race-podium__club',
        '.race-podium__club-link'
      )
      expect(
        assertCentred(rows, label),
        'no podium row had a one-line club name to compare'
      ).toBeGreaterThan(0)
      assertLinkBoxesKeepFloor(rows, width, label)
    })
  })
}
