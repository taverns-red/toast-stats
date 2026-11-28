import { test, expect } from './fixtures/test'

/* The deadline timeline's info buttons must not cover its links (#3283).
 *
 * Each InfoTooltip trigger is a 14px icon with a 44px ::after hit area
 * (tooltip.css). In the timeline the owner citation button sat 4px after
 * "(DLH)", so its hit area covered the end of the owner link, and the source
 * button's area reached down over the owner line. A tap there opened a
 * tooltip instead of the document. This opens the timeline at phone, tablet
 * and desktop widths and checks, for every link in it, that no trigger's hit
 * area overlaps it and that a tap anywhere on it lands on the link.
 */

const WIDTHS = [375, 768, 1280] as const

interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

for (const width of WIDTHS) {
  test(`timeline links stay tappable at ${width}px`, async ({ page }) => {
    test.setTimeout(90_000)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/district/61', {
      waitUntil: 'networkidle',
      timeout: 60_000,
    })
    const strip = page.locator(
      '[data-testid="next-deadline-strip"]:not([aria-busy="true"])'
    )
    await strip.waitFor({ state: 'visible', timeout: 30_000 })
    await strip.getByRole('button', { name: 'See all deadlines' }).click()
    const timeline = page.getByTestId('deadline-timeline')
    await timeline.waitFor({ state: 'visible' })
    await page.evaluate(() => document.fonts.ready.then(() => undefined))

    const problems = await timeline.evaluate(root => {
      const out: string[] = []
      const links = [...root.querySelectorAll<HTMLAnchorElement>('a')]
      const linkBoxes = (): { name: string; box: Box }[] =>
        links.flatMap(a =>
          [...a.getClientRects()].map(r => ({
            name: a.textContent ?? '',
            box: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
          }))
        )

      // Overlap, measured in one scroll position so every box shares a frame.
      const boxes = linkBoxes()
      for (const btn of root.querySelectorAll<HTMLElement>(
        'button.info-tooltip__trigger'
      )) {
        const r = btn.getBoundingClientRect()
        const after = getComputedStyle(btn, '::after')
        const hit: Box = {
          left: r.left + parseFloat(after.left),
          top: r.top + parseFloat(after.top),
          right: r.right - parseFloat(after.right),
          bottom: r.bottom - parseFloat(after.bottom),
        }
        const label = btn.getAttribute('aria-label')
        const w = hit.right - hit.left
        const h = hit.bottom - hit.top
        if (w < 44 || h < 44) {
          out.push(`${label}: hit area ${w}x${h} is under 44px`)
        }
        for (const { name, box } of boxes) {
          const overlapX =
            Math.min(hit.right, box.right) - Math.max(hit.left, box.left)
          const overlapY =
            Math.min(hit.bottom, box.bottom) - Math.max(hit.top, box.top)
          if (overlapX > 0 && overlapY > 0) {
            out.push(
              `${label}: hit area overlaps link "${name}" by ${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px`
            )
          }
        }
      }

      // A tap anywhere on a link, at its top, middle and bottom, opens it.
      for (const a of links) {
        a.scrollIntoView({ block: 'center', behavior: 'instant' })
        for (const r of a.getClientRects()) {
          for (const y of [r.top + 1, (r.top + r.bottom) / 2, r.bottom - 1]) {
            for (let x = r.left + 1; x < r.right - 1; x += 2) {
              const el = document.elementFromPoint(x, y)
              if (el?.closest('a') !== a) {
                out.push(
                  `tap at (${(x - r.left).toFixed(0)}, ${(y - r.top).toFixed(0)}) into link "${a.textContent}" hits ${el?.tagName ?? 'nothing'}`
                )
                break
              }
            }
          }
        }
      }
      return out
    })
    expect(problems).toEqual([])
  })
}
