import { test, expect } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* KPI rank and percentile triggers keep a clear 44px hit area (#3281): a tap
 * at each corner and the centre must land on the trigger, not on a wrapped
 * neighbour, the region link or the bar's marker. The KPI strip renders only
 * from 768px up, so touch-targets.smoke.ts (375, landscape phone) never sees
 * it. */

const WIDTHS = [768, 1024, 1280] as const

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

for (const { width, edge } of CASES) {
  const label = edge ? ' (no region, tied, no rank)' : ''
  test(`KPI rank hit areas are clear at ${width}px${label}`, async ({
    page,
  }) => {
    test.setTimeout(90_000)
    if (edge) {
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
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/district/61', {
      waitUntil: 'networkidle',
      timeout: 60_000,
    })
    const card = page.getByTestId('kpi-bullet-card').first()
    await card.waitFor({ state: 'visible', timeout: 30_000 })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    const { checked, problems } = await page.evaluate(() => {
      const out: string[] = []
      const triggers = [
        ...document.querySelectorAll<HTMLElement>(
          '[data-testid="kpi-bullet-card"] .info-tooltip__trigger--fit'
        ),
      ]
      for (const el of triggers) {
        el.scrollIntoView({ block: 'center', behavior: 'instant' })
        const r = el.getBoundingClientRect()
        const after = getComputedStyle(el, '::after')
        const w = parseFloat(after.width) || 0
        const h = parseFloat(after.height) || 0
        const name = el.getAttribute('aria-label') ?? el.textContent ?? ''
        if (w < 44 || h < 44) {
          out.push(`${name}: hit area ${w}x${h} is under 44px`)
        }
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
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
      }
      return { checked: triggers.length, problems: out }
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
