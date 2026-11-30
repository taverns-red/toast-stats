import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* KPI rank and percentile triggers keep a clear 44px hit area (#3281): a tap
 * at each corner and the centre must land on the trigger, not on a wrapped
 * neighbour, the region link or the bar's marker. The KPI strip renders only
 * from 768px up, so touch-targets.smoke.ts (375, landscape phone) never sees
 * it. Below 768 the same card opens in a tile's bottom sheet, checked at 375
 * at the end of this file (#3398).
 *
 * The hit areas must not cost the card any height either. At 1024 the region
 * link wraps under the rank line, and a row gap wide enough to clear centred
 * hit areas left a blank band of about 36px there (PR #3353).
 *
 * 980 is the narrowest four-column strip (216px cards), where the rank line
 * is most likely to wrap (#3398). */

const WIDTHS = [768, 980, 1024, 1100, 1280] as const

type Json = Record<string, unknown>

/* No live district is tied or lacks a region, so the edge cases are made by
 * rewriting district 61's performance targets: paid clubs lose the region
 * chip, payments are tied, Distinguished clubs have no rank at all. */
function edgeCaseRankings(body: Json): Json {
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const obj = node as Json
    for (const [key, value] of Object.entries(obj)) {
      if (value && typeof value === 'object') {
        const r = value as Json
        if (key === 'paidClubsRankings') r['region'] = null
        if (key === 'membershipPaymentsRankings') r['worldTied'] = true
        if (key === 'distinguishedClubsRankings') {
          r['worldRank'] = null
          r['worldPercentile'] = null
          r['region'] = null
        }
        walk(value)
      }
    }
  }
  walk(body)
  return body
}

const CASES = [
  ...WIDTHS.map(width => ({ width, edge: false })),
  ...WIDTHS.map(width => ({ width, edge: true })),
]

/** Serve district 61's performance targets with the edge-case rankings. */
async function routeEdgeCaseRankings(page: Page) {
  await page.route('**/*performance-targets*', async route => {
    try {
      const res = await fixtureFetch(route)
      const json = edgeCaseRankings((await res.json()) as Json)
      await route.fulfill({
        status: res.status(),
        json,
        headers: { 'access-control-allow-origin': '*' },
      })
    } catch (err) {
      // Fail now, not after the 60s networkidle wait.
      await route.abort()
      throw err
    }
  })
}

/** Open district 61 at `width`, with the edge-case rankings when `edge`. */
async function openKpiStrip(page: Page, width: number, edge: boolean) {
  if (edge) await routeEdgeCaseRankings(page)
  await page.setViewportSize({ width, height: 900 })
  await page.goto('/district/61', {
    waitUntil: 'networkidle',
    timeout: 60_000,
  })
  const card = page.getByTestId('kpi-bullet-card').first()
  await card.waitFor({ state: 'visible', timeout: 30_000 })
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
}

interface HitAreaProbe {
  checked: number
  problems: string[]
  /** "<trigger name> WxH", for the record. */
  sizes: string[]
}

/** Measure each rank and percentile hit area in the cards `cardSelector`
 * matches: at least 44px, clear of the other hit areas, the region link and
 * the bar's marker, and a tap at each corner and the centre lands on its own
 * trigger. */
async function probeHitAreas(
  page: Page,
  cardSelector: string
): Promise<HitAreaProbe> {
  return page.evaluate(sel => {
    const out: string[] = []
    const sizes: string[] = []
    type Box = { left: number; top: number; right: number; bottom: number }
    // Touching edges is fine; sharing more than half a pixel is not.
    const overlaps = (a: Box, b: Box) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
    const cards = [...document.querySelectorAll<HTMLElement>(sel)]
    let checked = 0
    for (const card of cards) {
      const triggers = [
        ...card.querySelectorAll<HTMLElement>('.info-tooltip__trigger--fit'),
      ]
      // One scroll per card, so every box below shares one scroll position.
      card
        .querySelector('.kpi-rank-line')
        ?.scrollIntoView({ block: 'center', behavior: 'instant' })
      const areas: { name: string; box: Box }[] = []
      for (const el of triggers) {
        const r = el.getBoundingClientRect()
        const after = getComputedStyle(el, '::after')
        const w = parseFloat(after.width) || 0
        const h = parseFloat(after.height) || 0
        // Probe the hit area where it is, not where a centred one would be:
        // its resolved offsets plus any translate (a percentage there is of
        // the hit area's own size).
        const [tx = '0', ty = '0'] =
          after.translate === 'none' ? [] : after.translate.split(' ')
        const shift = (v: string, size: number) =>
          v.endsWith('%') ? (parseFloat(v) / 100) * size : parseFloat(v) || 0
        const left = r.left + parseFloat(after.left) + shift(tx, w)
        const top = r.top + parseFloat(after.top) + shift(ty, h)
        const name = el.getAttribute('aria-label') ?? el.textContent ?? ''
        sizes.push(`${name} ${Math.round(w)}x${Math.round(h)}`)
        if (w < 44 || h < 44) {
          out.push(`${name}: hit area ${w}x${h} is under 44px`)
        }
        const cx = left + w / 2
        const cy = top + h / 2
        const points: [string, number, number][] = [
          ['centre', cx, cy],
          ['top-left', cx - w / 2 + 1, cy - h / 2 + 1],
          ['top-right', cx + w / 2 - 1, cy - h / 2 + 1],
          ['bottom-left', cx - w / 2 + 1, cy + h / 2 - 1],
          ['bottom-right', cx + w / 2 - 1, cy + h / 2 - 1],
        ]
        for (const [where, x, y] of points) {
          const hit = document.elementFromPoint(x, y)
          if (hit !== el && !el.contains(hit)) {
            const what = hit
              ? `${hit.tagName.toLowerCase()}${hit.getAttribute('data-testid') ? `[${hit.getAttribute('data-testid')}]` : ''} "${(hit.getAttribute('aria-label') ?? hit.textContent ?? '').slice(0, 30)}"`
              : 'nothing'
            out.push(`${name}: tap at ${where} hits ${what}`)
          }
        }
        const box = { left, top, right: left + w, bottom: top + h }
        for (const other of areas) {
          if (overlaps(box, other.box)) {
            out.push(`${name}: hit area overlaps ${other.name}'s`)
          }
        }
        areas.push({ name, box })
        const neighbours: [string, Element | null][] = [
          [
            'the region link',
            card.querySelector('[data-testid="region-rank"]'),
          ],
          [
            "the bar's marker",
            card.querySelector('[data-testid="current-marker"]'),
          ],
        ]
        for (const [what, n] of neighbours) {
          if (n && overlaps(box, n.getBoundingClientRect())) {
            out.push(`${name}: hit area overlaps ${what}`)
          }
        }
      }
      checked += triggers.length
    }
    return { checked, problems: out, sizes }
  }, cardSelector)
}

for (const { width, edge } of CASES) {
  const label = edge ? ' (no region, tied, no rank)' : ''
  test(`KPI rank hit areas are clear at ${width}px${label}`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await openKpiStrip(page, width, edge)

    const { checked, problems, sizes } = await probeHitAreas(
      page,
      '[data-testid="kpi-bullet-card"]'
    )
    test.info().annotations.push({
      type: 'hit areas',
      description: sizes.join('; '),
    })
    expect(checked, 'no KPI rank triggers rendered').toBeGreaterThan(0)
    if (edge) {
      // Prove the rewrite took: the edge states are on the page.
      await expect(
        page.getByRole('button', { name: 'World rank tied' })
      ).toBeVisible()
      await expect(
        page.getByRole('button', { name: 'World rank not available' })
      ).toBeVisible()
      await expect(
        page.locator(
          '[data-testid="kpi-bullet-card"] [data-testid="region-rank"]'
        )
      ).toHaveCount(0)
    }
    expect(problems).toEqual([])
  })
}

/* No blank band: the lines of the rank row sit the row's 6px gap apart, and
 * the row adds no padding under its last line, as before #3281. */
for (const { width, edge } of CASES) {
  const label = edge ? ' (no region, tied, no rank)' : ''
  test(`KPI rank line adds no blank band at ${width}px${label}`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    await openKpiStrip(page, width, edge)
    const rows = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="kpi-bullet-card"] [data-testid="world-rank"]'
        ),
      ].map(rank => {
        const card = rank.closest('[data-testid="kpi-bullet-card"]')
        let row: HTMLElement = rank
        while (row.parentElement && row.parentElement !== card) {
          row = row.parentElement
        }
        const boxes = [...row.children]
          .map(k => k.getBoundingClientRect())
          .filter(b => b.width > 1 && b.height > 1)
          .sort((a, b) => a.top - b.top)
        // Group the items into lines, then measure between the lines.
        const lines: { top: number; bottom: number }[] = []
        for (const b of boxes) {
          const line = lines[lines.length - 1]
          if (line && b.top < line.bottom) {
            line.bottom = Math.max(line.bottom, b.bottom)
          } else {
            lines.push({ top: b.top, bottom: b.bottom })
          }
        }
        const gaps = lines
          .slice(1)
          .map((l, i) => Math.round(l.top - (lines[i]?.bottom ?? l.top)))
        const last = lines[lines.length - 1]
        const padding = last
          ? Math.round(row.getBoundingClientRect().bottom - last.bottom)
          : 0
        return {
          title: card?.querySelector('h3')?.textContent ?? '',
          gaps,
          padding,
        }
      })
    )
    expect(rows.length, 'no KPI rank lines rendered').toBeGreaterThan(0)
    const bands = rows.flatMap(r => [
      ...r.gaps.filter(g => g > 6).map(g => `${r.title}: ${g}px gap`),
      ...(r.padding > 0 ? [`${r.title}: ${r.padding}px under the line`] : []),
    ])
    expect(bands).toEqual([])
  })
}

/* The phone bottom sheet (#3398). Below 768 the KPI strip gives way to the
 * hub's tiles, and tapping a tile opens the same card in a bottom sheet
 * (DistrictOverviewHub), so it carries the same hit areas at 375. */
const PHONE = { width: 375, height: 812 }
/** The first three hub tiles are the bullet-bar metrics; the fourth, Net
 * Member Change, has no rank line. */
const BULLET_TILES = 3

for (const edge of [false, true]) {
  const label = edge ? ' (no region, tied, no rank)' : ''
  test(`KPI rank hit areas are clear in the phone sheet at 375px${label}`, async ({
    page,
  }) => {
    test.setTimeout(120_000)
    if (edge) await routeEdgeCaseRankings(page)
    await page.setViewportSize(PHONE)
    await page.goto('/district/61', {
      waitUntil: 'networkidle',
      timeout: 60_000,
    })
    await page
      .locator(
        '[data-testid="district-hub-mobile"]:not(.district-hub--loading)'
      )
      .waitFor({ state: 'visible', timeout: 30_000 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    const tiles = page.locator('[data-testid="district-hub-tile"]')
    const sheetCard = '[role="dialog"] [data-testid="kpi-bullet-card"]'
    const problems: string[] = []
    const sizes: string[] = []
    const names: string[] = []
    let regionLinks = 0
    for (let i = 0; i < BULLET_TILES; i++) {
      await tiles.nth(i).click()
      const sheet = page.getByRole('dialog')
      await sheet
        .locator('[data-testid="kpi-bullet-card"]')
        .waitFor({ state: 'visible', timeout: 10_000 })
      // Measure once the sheet has finished sliding in.
      await page.waitForFunction(
        () =>
          document
            .getAnimations()
            .every(a => a.playState !== 'running' && !a.pending),
        undefined,
        { timeout: 10_000 }
      )
      const probe = await probeHitAreas(page, sheetCard)
      expect(
        probe.checked,
        `tile ${i + 1}: no rank triggers in the sheet`
      ).toBeGreaterThan(0)
      problems.push(...probe.problems.map(p => `tile ${i + 1}: ${p}`))
      sizes.push(...probe.sizes)
      names.push(
        ...(await sheet
          .locator('.info-tooltip__trigger--fit')
          .evaluateAll(els => els.map(e => e.getAttribute('aria-label') ?? '')))
      )
      regionLinks += await sheet.locator('[data-testid="region-rank"]').count()
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0, { timeout: 10_000 })
    }
    test.info().annotations.push({
      type: 'hit areas',
      description: sizes.join('; '),
    })
    if (edge) {
      // Prove the rewrite took: the edge states are in the sheets.
      expect(names).toContain('World rank tied')
      expect(names).toContain('World rank not available')
      expect(regionLinks).toBe(0)
    } else {
      // Live data has a region, so the link sits on the line being checked.
      expect(regionLinks).toBeGreaterThan(0)
    }
    expect(problems).toEqual([])
  })
}
