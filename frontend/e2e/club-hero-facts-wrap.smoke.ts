import { test, expect, type Page } from './fixtures/test'
import { fixtureFetch } from './helpers/cdnFixtures'

/* Short facts in the phone club hero stay on one line (#3409).
 *
 * The hero's facts flow inline and wrap at spaces, so "Not on holidays" could
 * split as "Not on / holidays", and so could the time and the meeting mode.
 * The address and the season may wrap; they can be longer than a line. No
 * real club in the smoke set has a season long enough to show it, so this
 * gives the smoke club a long address, a long season and the holiday note.
 * jsdom cannot measure line boxes, so this runs in a real browser.
 */

const CLUB_ID = '7238597'
const CLUB = `/district/61/club/${CLUB_ID}`
const STREET = '1234 Lakeshore Boulevard West, Suite 1200'
const CITY = 'Mississauga'
const REGION = 'Ontario'

/** The items that must never break inside: day and time, holidays, mode. */
const SHORT_ITEMS = ['Tuesday · 7:00 pm', 'Not on holidays', 'Online or hybrid']

/* Seasons of different lengths move where the short items fall on the line,
 * so at least one lands across a line end at each width. */
const SEASONS: Record<string, number[]> = {
  'odd months': [1, 3, 5, 7, 9, 11],
  'even months': [2, 4, 6, 8, 10, 12],
  'three runs': [1, 3, 4, 9, 10, 11],
  'two runs': [1, 2, 6, 7, 11, 12],
  'one run': [9, 10, 11, 12, 1, 2, 3, 4, 5],
}

async function giveLongFacts(page: Page, months: number[]): Promise<void> {
  await page.route('**/analytics/district_61_analytics.json', async route => {
    const res = await fixtureFetch(route)
    const body = (await res.json()) as {
      data?: { allClubs?: Record<string, unknown>[] }
    }
    const club = body.data?.allClubs?.find(
      c => String(c['clubId']).replace(/^0+/, '') === CLUB_ID
    )
    if (!club) {
      throw new Error(`${route.request().url()} has no club ${CLUB_ID}`)
    }
    club['address'] = { street: STREET, city: CITY, region: REGION }
    club['meetingDay'] = 'Tuesday'
    club['meetingTime'] = '7:00 pm'
    club['allowsVirtualAttendance'] = true
    club['meetingSchedule'] = [
      { day: 'Tuesday', startTime: '19:00', months, exceptHolidays: true },
    ]
    await route.fulfill({
      status: res.status(),
      json: body,
      headers: { 'access-control-allow-origin': '*' },
    })
  })
}

for (const width of [375, 390]) {
  for (const [label, months] of Object.entries(SEASONS)) {
    test(`short hero facts keep to one line at ${width} (${label})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 812 })
      await giveLongFacts(page, months)
      await page.goto(CLUB, { waitUntil: 'networkidle', timeout: 60_000 })
      const facts = page.locator('.club-meets__facts')
      await expect(facts).toContainText('Not on holidays', { timeout: 30_000 })
      await expect(facts).toContainText(STREET)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))

      const m = await facts.evaluate((list, short) => {
        // One line box per distinct top: a text that wraps has two or more.
        const lines = (node: Node) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return new Set(
            [...range.getClientRects()]
              .filter(r => r.width > 0)
              .map(r => Math.round(r.top))
          ).size
        }
        const items = [...list.querySelectorAll('li')].map(li => ({
          text: (li.textContent ?? '').trim(),
          lines: lines(li),
        }))
        const lineH = parseFloat(getComputedStyle(list).lineHeight)
        return {
          short: items.filter(i => short.includes(i.text)),
          items,
          factLines: Math.round(list.getBoundingClientRect().height / lineH),
          listRight: Math.round(list.getBoundingClientRect().right),
          widest: Math.max(
            ...[...list.querySelectorAll('li')].flatMap(li =>
              [...li.getClientRects()].map(r => Math.round(r.right))
            )
          ),
          docOverflow:
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        }
      }, SHORT_ITEMS)

      test.info().annotations.push({
        type: 'hero-fact-lines',
        description: `${m.factLines} lines at ${width} (${label}): ${JSON.stringify(m.items)}`,
      })
      expect(m.short.map(i => i.text).sort()).toEqual([...SHORT_ITEMS].sort())
      for (const item of m.short) {
        expect(item.lines, `"${item.text}" lines`).toBe(1)
      }
      expect(m.widest, 'facts stay inside the hero').toBeLessThanOrEqual(
        m.listRight
      )
      expect(m.docOverflow).toBe(0)
    })
  }
}
