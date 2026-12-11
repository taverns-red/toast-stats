import { describe, it, expect } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ClubRecentChangesPanel } from '../ClubRecentChangesPanel'
import {
  formatFeedWindow,
  type ClubChangeFeed,
} from '../../../utils/clubChangeFeed'

/**
 * #2430 — "Recent changes" on the club page: one dated line per change,
 * newest first, bounded, with a link to the full history of changes for the
 * same dates (What Changed). PR #2446: the page keeps ONE multi-year-history
 * link (club-page-mobile smoke), so the card does not add a second. A reason shows
 * only when the feed carries one, and the panel then cites the TI rule.
 */
const FEED: ClubChangeFeed = {
  entries: [
    {
      key: '2026-10-31:membership',
      category: 'membership',
      fromDate: '2026-10-22',
      toDate: '2026-10-31',
      text: 'Gained 1 member',
      magnitude: 1,
      spansMissingData: false,
    },
    {
      key: '2026-10-08:membership',
      category: 'membership',
      fromDate: '2026-09-30',
      toDate: '2026-10-08',
      text: 'Lost 7 members',
      magnitude: -7,
      spansMissingData: true,
      reason: {
        text: 'Across the October 1 dues renewal deadline',
        source:
          'Distinguished Club Program, Item 1111 Rev. 06/2026, p. 8 (goal 10); https://www.toastmasters.org/footer/faq/Renewal-Dues',
      },
    },
  ],
  totalEvents: 11,
  truncated: true,
  comparable: true,
  hasReasons: true,
  windowStart: '2026-08-11',
  windowEnd: '2026-10-31',
  unavailableDates: ['2026-10-03'],
}

function renderPanel(
  props: Partial<React.ComponentProps<typeof ClubRecentChangesPanel>> = {}
) {
  return render(
    <MemoryRouter>
      <ClubRecentChangesPanel
        feed={FEED}
        isLoading={false}
        districtId="61"
        clubId="7238597"
        {...props}
      />
    </MemoryRouter>
  )
}

describe('formatFeedWindow (#2430)', () => {
  it('shortens a same-month window and spells out a cross-month one', () => {
    expect(formatFeedWindow('2026-10-22', '2026-10-31')).toBe('Oct 22–31')
    expect(formatFeedWindow('2026-09-30', '2026-10-08')).toBe('Sep 30 – Oct 8')
    expect(formatFeedWindow('2025-12-28', '2026-01-04')).toBe(
      'Dec 28, 2025 – Jan 4, 2026'
    )
  })
})

describe('ClubRecentChangesPanel (#2430)', () => {
  it('lists one dated line per change, newest first', () => {
    renderPanel()
    const region = screen.getByRole('region', { name: /recent changes/i })
    const items = within(region).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Oct 22–31')
    expect(items[0]).toHaveTextContent('Gained 1 member')
    expect(items[1]).toHaveTextContent('Sep 30 – Oct 8')
    expect(items[1]).toHaveTextContent('Lost 7 members')
    const time = items[0]!.querySelector('time')
    expect(time?.getAttribute('dateTime')).toBe('2026-10-31')
  })

  it('shows a reason only where the feed carries one, and cites the rule', () => {
    renderPanel()
    const items = screen.getAllByRole('listitem')
    expect(items[0]).not.toHaveTextContent(/dues/i)
    expect(items[1]).toHaveTextContent(
      'Across the October 1 dues renewal deadline'
    )
    const cite = screen.getByRole('link', { name: /renewal dues faq/i })
    expect(cite).toHaveAttribute(
      'href',
      'https://www.toastmasters.org/footer/faq/Renewal-Dues'
    )
  })

  it('cites nothing when no line has a reason', () => {
    renderPanel({
      feed: {
        ...FEED,
        hasReasons: false,
        entries: [FEED.entries[0]!],
      },
    })
    expect(
      screen.queryByRole('link', { name: /renewal dues faq/i })
    ).not.toBeInTheDocument()
  })

  it('marks a window that bridges missing data, and says how much is missing', () => {
    renderPanel()
    const items = screen.getAllByRole('listitem')
    expect(items[1]).toHaveTextContent(/includes a date with no data/i)
    expect(items[0]).not.toHaveTextContent(/no data/i)
    expect(
      screen.getByText(/no data for 1 date in this period/i)
    ).toBeInTheDocument()
  })

  it("is bounded: says how many changes there were and links to this club's changes for the same dates", () => {
    const { container } = renderPanel()
    expect(
      screen.getByText(/showing the latest 2 of 11 changes/i)
    ).toBeInTheDocument()
    // What Changed narrowed to this club (#2452), not the whole district.
    expect(
      screen.getByRole('link', { name: /all this club.s changes/i })
    ).toHaveAttribute(
      'href',
      '/district/61/changes?from=2026-08-11&to=2026-10-31&club=7238597'
    )
    // The page's one multi-year-history link stays the only one (#1843).
    expect(container.querySelector('a[href$="/history"]')).toBeNull()
  })

  it('offers no changes link when there is nothing to compare', () => {
    renderPanel({
      feed: { ...FEED, entries: [], comparable: false, totalEvents: 0 },
    })
    expect(
      screen.queryByRole('link', { name: /all this club.s changes/i })
    ).not.toBeInTheDocument()
  })

  it('says so when nothing changed', () => {
    renderPanel({
      feed: {
        ...FEED,
        entries: [],
        totalEvents: 0,
        truncated: false,
        hasReasons: false,
        unavailableDates: [],
      },
    })
    expect(
      screen.getByText(/no changes recorded between aug 11 and oct 31/i)
    ).toBeInTheDocument()
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })

  it('says so when there is too little data to compare', () => {
    renderPanel({
      feed: { ...FEED, entries: [], comparable: false, totalEvents: 0 },
    })
    expect(
      screen.getByText(/not enough recorded dates in the last 90 days/i)
    ).toBeInTheDocument()
  })

  it('reserves its rows while loading', () => {
    renderPanel({ feed: null, isLoading: true })
    const region = screen.getByRole('region', { name: /recent changes/i })
    expect(region).toHaveAttribute('aria-busy', 'true')
    expect(
      region.querySelectorAll('.club-changes__row--skeleton').length
    ).toBeGreaterThan(0)
  })

  // PR #2446 smoke: the card waits, unread, until it nears the viewport.
  // Nothing is loading then, so it must not hold the page aria-busy (the
  // club-hero-cls smoke waits for no [aria-busy="true"] on the page).
  it('holds its rows but is not busy while it waits to be scrolled near', () => {
    renderPanel({ feed: null, isLoading: false })
    const region = screen.getByRole('region', { name: /recent changes/i })
    expect(region).not.toHaveAttribute('aria-busy')
    expect(
      region.querySelectorAll('.club-changes__row--skeleton').length
    ).toBeGreaterThan(0)
  })

  // #3516: the loaded feed ran 199px to 518px taller than its skeleton and
  // moved the page below it. The skeleton and every loaded state share one
  // fixed-height scroll area and one reserved footer, which the stylesheet
  // sizes (jsdom cannot measure it; club-changes-cls.smoke.ts does).
  describe('reserves the loaded height (#3516)', () => {
    const states: [
      string,
      Partial<React.ComponentProps<typeof ClubRecentChangesPanel>>,
    ][] = [
      ['loading', { feed: null, isLoading: true }],
      ['waiting', { feed: null, isLoading: false }],
      ['loaded', {}],
      [
        'no changes',
        {
          feed: { ...FEED, entries: [], truncated: false, hasReasons: false },
        },
      ],
      [
        'too little data',
        { feed: { ...FEED, entries: [], comparable: false } },
      ],
    ]

    it.each(states)('%s: one scroll area and one footer slot', (_n, props) => {
      const { container } = renderPanel(props)
      expect(container.querySelectorAll('.club-changes__scroll')).toHaveLength(
        1
      )
      expect(container.querySelectorAll('.club-changes__foot')).toHaveLength(1)
    })

    it('only a loaded list scrolls by keyboard, and it is named', () => {
      const { container, unmount } = renderPanel()
      const area = container.querySelector('.club-changes__scroll')!
      expect(area).toHaveAttribute('tabindex', '0')
      expect(area).toHaveAttribute('role', 'region')
      expect(area).toHaveAttribute('aria-label', 'Latest changes, scrollable')
      unmount()
      const loading = renderPanel({ feed: null, isLoading: true })
      const skeleton = loading.container.querySelector('.club-changes__scroll')!
      expect(skeleton).not.toHaveAttribute('tabindex')
      expect(skeleton).not.toHaveAttribute('role')
    })

    it('keeps the What Changed link in the footer slot', () => {
      const { container } = renderPanel()
      const foot = container.querySelector('.club-changes__foot')!
      expect(foot.querySelector('a[href*="/changes?"]')).not.toBeNull()
    })
  })
})
