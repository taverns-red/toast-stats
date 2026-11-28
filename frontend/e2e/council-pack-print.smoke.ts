import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* Council print packs (#2299): the page count is the acceptance criterion.
 *
 * An area pack is one page and a division pack is two (a one-page summary,
 * then the full club roster on a forced second page), on both A4 and Letter:
 * print.css sets `@page { size: auto }`, so the paper follows the printer and
 * the layout is designed to the box both papers share (698 x 931 CSS px at
 * the print.css margins).
 *
 * Chromium renders a real PDF at each paper size and counts its pages. WebKit
 * has no `page.pdf`, so it lays the pack out in print media at the printable
 * width and checks each printed page's content fits the printable height.
 *
 * Division B is D61's largest (28 clubs over 5 areas), so it is the roster's
 * worst case; every area of it gets an area pack check.
 */

const LARGEST_DIVISION = '/district/61/division/B'
const OTHER_DIVISION = '/district/61/division/A'

/* print.css `@page` margins, passed explicitly so the PDF matches a real
   print dialog regardless of how headless Chromium treats CSS margins. */
const MARGIN = { top: '0.6in', right: '0.5in', bottom: '0.7in', left: '0.5in' }

/* The box A4 and Letter share at those margins, in CSS px (96/in):
   width min(7.5in, 7.27in), height min(9.7in, 10.39in). */
const PRINT_BOX = { width: 698, height: 931 }

async function openPack(page: Page, path: string): Promise<void> {
  await page.goto(path, { waitUntil: 'networkidle', timeout: 60_000 })
  await page
    .locator('[data-testid="council-pack"]:not([aria-busy="true"])')
    .waitFor({ state: 'visible', timeout: 30_000 })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

/** Page objects in a Chromium (Skia) PDF: `/Type /Page`, not `/Pages`. */
function pdfPageCount(pdf: Buffer): number {
  return (pdf.toString('latin1').match(/\/Type\s*\/Page(?!s)\b/g) ?? []).length
}

/** Horizontal overflow of the document in px (> 0: wider than the paper). */
function printOverflow(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
}

/** Marks every club "Intervention required", the longest health label, so a
 *  roster's widest health cell is in every row whatever the live mix is. */
async function interventionHeavy(page: Page): Promise<void> {
  await page.route('**/analytics/district_61_analytics.json', async route => {
    const res = await fixtureFetch(route)
    const file = (await res.json()) as {
      data?: { allClubs?: { currentStatus: string }[] }
    }
    const clubs = file.data?.allClubs
    if (!clubs?.length) {
      throw new Error(
        `interventionHeavy: ${route.request().url()} has no allClubs to mark`
      )
    }
    for (const club of clubs) club.currentStatus = 'intervention-required'
    await route.fulfill({
      status: res.status(),
      json: file,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
}

/** Health cells of the printed roster that wrap onto a second line or whose
 *  text is wider than the cell (it would print over the Members column). */
function badHealthCells(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const table = document.querySelector('[data-testid="council-pack-roster"]')
    const col = [...(table?.querySelectorAll('thead th') ?? [])].findIndex(
      th => th.textContent?.trim() === 'Health'
    )
    const rows = [
      ...(table?.querySelectorAll<HTMLTableRowElement>('tbody tr') ?? []),
    ]
    if (col < 0 || rows.length === 0) return ['no Health column']
    return rows
      .map(tr => {
        const cell = tr.children[col] as HTMLElement | undefined
        if (!cell) return 'no Health cell'
        const range = document.createRange()
        range.selectNodeContents(cell)
        const rects = [...range.getClientRects()]
        const lines = new Set(rects.map(r => Math.round(r.top))).size
        const style = getComputedStyle(cell)
        const box = cell.getBoundingClientRect()
        const right = box.right - parseFloat(style.paddingRight)
        const textRight = Math.max(...rects.map(r => r.right))
        const text = cell.textContent ?? ''
        if (lines > 1) return `${text}: ${lines} lines`
        if (textRight > right + 0.5)
          return `${text}: ${Math.round(textRight - right)}px past its cell`
        return null
      })
      .filter((t): t is string => t !== null)
  })
}

async function areaPackPaths(page: Page): Promise<string[]> {
  await openPack(page, `${LARGEST_DIVISION}/print`)
  const ids = await page
    .locator('[data-testid="council-pack-areas"] [data-area-id]')
    .evaluateAll(rows => rows.map(r => r.getAttribute('data-area-id') ?? ''))
  expect(ids.length).toBeGreaterThan(0)
  return ids.map(id => `${LARGEST_DIVISION}/area/${id}/print`)
}

test.describe('council packs print to their page budget (Chromium PDF)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'chromium',
    'page.pdf is Chromium-only; WebKit runs the height check below'
  )

  for (const division of [LARGEST_DIVISION, OTHER_DIVISION]) {
    test(`division pack ${division} is 2 pages on Letter and A4`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: PRINT_BOX.width, height: 1000 })
      await openPack(page, `${division}/print`)
      await page.emulateMedia({ media: 'print' })
      // Chromium's PDF shrinks an over-wide page to fit, which would hide a
      // roster wider than the paper; measure the width at the printable box.
      expect(
        await printOverflow(page),
        `${division} width`
      ).toBeLessThanOrEqual(0)
      for (const format of ['Letter', 'A4'] as const) {
        const pdf = await page.pdf({ format, margin: MARGIN })
        expect(pdfPageCount(pdf), `${division} on ${format}`).toBe(2)
      }
    })
  }

  test('every area pack of the largest division is 1 page on Letter and A4', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    for (const path of await areaPackPaths(page)) {
      await page.setViewportSize({ width: PRINT_BOX.width, height: 1000 })
      await page.emulateMedia({ media: 'screen' })
      await openPack(page, path)
      await page.emulateMedia({ media: 'print' })
      expect(await printOverflow(page), `${path} width`).toBeLessThanOrEqual(0)
      for (const format of ['Letter', 'A4'] as const) {
        const pdf = await page.pdf({ format, margin: MARGIN })
        expect(pdfPageCount(pdf), `${path} on ${format}`).toBe(1)
      }
    }
  })

  // #2707: "Intervention required" broke onto two lines in the 84px health
  // column and doubled rows. Every health cell of the largest roster must be
  // one line in print, whatever the club mix.
  test('the printed roster never wraps a health cell (#2707)', async ({
    page,
  }) => {
    await page.setViewportSize({ width: PRINT_BOX.width, height: 1000 })
    await openPack(page, `${LARGEST_DIVISION}/print`)
    await page.emulateMedia({ media: 'print' })
    const wrapped = await page.evaluate(() => {
      const table = document.querySelector(
        '[data-testid="council-pack-roster"]'
      )
      const col = [...(table?.querySelectorAll('thead th') ?? [])].findIndex(
        th => th.textContent?.trim() === 'Health'
      )
      const rows = [
        ...(table?.querySelectorAll<HTMLTableRowElement>('tbody tr') ?? []),
      ]
      return rows
        .map(tr => {
          const cell = tr.children[col]
          if (!cell || col < 0) return 'no Health column'
          // Lines of text, not the cell's height: a tall neighbour stretches
          // the whole row.
          const range = document.createRange()
          range.selectNodeContents(cell)
          const tops = new Set(
            [...range.getClientRects()].map(r => Math.round(r.top))
          )
          return tops.size > 1 ? (cell.textContent ?? '') : null
        })
        .filter((t): t is string => t !== null)
    })
    expect(wrapped).toEqual([])
  })

  // #3312: with every club at "Intervention required", each health cell is
  // still one line inside its own column, and the packs keep their pages.
  test('an all-intervention roster keeps one-line health cells and its page budget (#3312)', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    await interventionHeavy(page)
    const division = `${LARGEST_DIVISION}/print`
    const packs: [string, number][] = [
      [division, 2],
      ...(await areaPackPaths(page)).map((p): [string, number] => [p, 1]),
    ]
    for (const [path, pages] of packs) {
      await page.setViewportSize({ width: PRINT_BOX.width, height: 1000 })
      await page.emulateMedia({ media: 'screen' })
      await openPack(page, path)
      await page.emulateMedia({ media: 'print' })
      expect(await badHealthCells(page), `${path} health cells`).toEqual([])
      expect(await printOverflow(page), `${path} width`).toBeLessThanOrEqual(0)
      for (const format of ['Letter', 'A4'] as const) {
        const pdf = await page.pdf({ format, margin: MARGIN })
        expect(pdfPageCount(pdf), `${path} on ${format}`).toBe(pages)
      }
    }
  })

  test('the printed pack carries its dates and source, and no app chrome', async ({
    page,
  }) => {
    await openPack(page, `${LARGEST_DIVISION}/print`)
    await page.emulateMedia({ media: 'print' })
    const footer = page.locator('[data-testid="council-pack-footer"]')
    await expect(footer).toContainText('Toastmasters International')
    await expect(footer).toContainText('Data as of')
    await expect(footer).toContainText('Printed')
    for (const chrome of [
      '.app-shell-top-bar',
      '.context-bar',
      '.section-bar',
      '.district-subnav',
      '.council-pack__screen-only',
    ]) {
      const visible = await page
        .locator(chrome)
        .evaluateAll(els =>
          els.some(el => getComputedStyle(el).display !== 'none')
        )
      expect(visible, `${chrome} prints`).toBe(false)
    }
  })
})

test.describe('council packs fit the printable box (WebKit print layout)', () => {
  test.skip(
    ({ browserName }) => browserName !== 'webkit',
    'Chromium measures real PDF pages above'
  )

  async function printedHeights(page: Page, path: string) {
    await page.setViewportSize({ width: PRINT_BOX.width, height: 1000 })
    await page.emulateMedia({ media: 'screen' })
    await openPack(page, path)
    await page.emulateMedia({ media: 'print' })
    return page.evaluate(() => {
      const h = (sel: string) => {
        const el = document.querySelector(sel)
        return el ? el.getBoundingClientRect().height : null
      }
      return {
        pack: h('[data-testid="council-pack"]'),
        page1: h('.council-pack__page'),
        roster: h('.council-pack__roster--own-page'),
        overflow:
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        chromeShown: [
          '.app-shell-top-bar',
          '.context-bar',
          '.council-pack__screen-only',
        ].some(sel =>
          [...document.querySelectorAll(sel)].some(
            el => getComputedStyle(el).display !== 'none'
          )
        ),
      }
    })
  }

  test('division packs: page 1 and the roster page each fit', async ({
    page,
  }) => {
    for (const division of [LARGEST_DIVISION, OTHER_DIVISION]) {
      const m = await printedHeights(page, `${division}/print`)
      expect(m.page1, `${division} page 1`).not.toBeNull()
      expect(m.page1!).toBeLessThanOrEqual(PRINT_BOX.height)
      expect(m.roster, `${division} roster`).not.toBeNull()
      expect(m.roster!).toBeLessThanOrEqual(PRINT_BOX.height)
      expect(m.overflow).toBeLessThanOrEqual(0)
      expect(m.chromeShown).toBe(false)
    }
  })

  test('area packs of the largest division each fit one page', async ({
    page,
  }) => {
    test.setTimeout(120_000)
    for (const path of await areaPackPaths(page)) {
      const m = await printedHeights(page, path)
      expect(m.pack, path).not.toBeNull()
      expect(m.pack!, path).toBeLessThanOrEqual(PRINT_BOX.height)
      expect(m.overflow).toBeLessThanOrEqual(0)
      expect(m.chromeShown).toBe(false)
    }
  })
})
