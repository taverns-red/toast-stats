import { test, expect } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* The KPI cards' rank and percentile triggers keep a clear 44px hit area
 * (#3281).
 *
 * The world rank and percentile open their tooltips by tap, so each is a
 * Tooltip-owned trigger with a 44px ::after hit area (tooltip.css,
 * .info-tooltip__trigger--fit) around 16px text. On a narrow card the rank
 * line wraps and the area reached over the next line; with no region chip it
 * reached down under the bar's current-value marker; two "—" values shared
 * the dot between them. The KPI strip only renders from 768px up (below that
 * the phone hub replaces it), so touch-targets.smoke.ts at 375 never sees it.
 *
 * For every such trigger, this checks the area is at least 44px and that a
 * tap at each corner and the centre lands on that trigger, not on a
 * neighbour or the marker.
 */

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
        const res = await fixtureFetch(route)
        const json = edgeCaseRankings((await res.json()) as Json)
        await route.fulfill({
          status: res.status(),
          json,
          headers: { 'access-control-allow-origin': '*' },
        })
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
    }
    expect(problems).toEqual([])
  })
}
