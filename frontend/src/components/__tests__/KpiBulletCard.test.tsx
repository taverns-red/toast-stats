import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

import { KpiBulletCard } from '../KpiBulletCard'
import type { MetricRankings, RecognitionTargets } from '../../types/districts'

const renderWithRouter = (ui: React.ReactElement) =>
  render(<MemoryRouter>{ui}</MemoryRouter>)

const standardTargets: RecognitionTargets = {
  distinguished: 158,
  select: 161,
  presidents: 164,
  smedley: 169,
}

const standardRankings: MetricRankings = {
  worldRank: 30,
  worldPercentile: 77, // (128-30)/128 * 100 ≈ 77 → "77th percentile"
  regionRank: 3,
  totalDistricts: 128,
  totalInRegion: 11,
  region: '05',
}

afterEach(() => cleanup())

describe('KpiBulletCard', () => {
  describe('basic rendering', () => {
    it('renders the title and current value', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      expect(screen.getByText('Paid Clubs')).toBeInTheDocument()
      expect(screen.getByTestId('kpi-value')).toHaveTextContent('149')
    })

    it('formats large current values with locale separators', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Membership Payments"
          current={5707}
          targets={{
            distinguished: 5822,
            select: 5937,
            presidents: 6053,
            smedley: 6226,
          }}
          rankings={standardRankings}
        />
      )
      expect(screen.getByTestId('kpi-value')).toHaveTextContent('5,707')
    })

    it('renders the info tooltip when tooltipContent is provided', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
          tooltipContent="How many clubs have paid this period."
        />
      )
      // The Tooltip wraps an <InfoIcon /> — assert by aria-label or role
      expect(screen.getByLabelText(/more info/i)).toBeInTheDocument()
    })
  })

  // #2581: worldPercentile = (total - rank) / total * 100 in analytics-core
  // (MetricRankingsCalculator.calculateWorldPercentile), so HIGHER IS BETTER:
  // 87.2 = outperforms 87.2% of districts. The label must show it as-is,
  // never as "100 - x" (which rendered 87.2 as "13th").
  describe('percentile label meaning (#2581)', () => {
    it.each([
      [87.2, /87th percentile/],
      [55.3, /55th percentile/],
      [99.1, /99th percentile/],
    ])('worldPercentile %s renders as the same number', (value, pattern) => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={{ ...standardRankings, worldPercentile: value }}
        />
      )
      expect(screen.getByTestId('world-percentile')).toHaveTextContent(pattern)
    })
  })

  // #2613: when every district has the same value, everyone is rank 1.
  // That is a tie, not a lead: no "#1 of N", no "99th percentile".
  describe('fully tied category (#2613)', () => {
    const tiedRankings: MetricRankings = {
      ...standardRankings,
      worldRank: 1,
      worldPercentile: 98.9,
      totalDistricts: 94,
      worldTied: true,
    }

    it('shows Tied instead of #1 of N and a percentile', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Distinguished Clubs"
          current={0}
          targets={standardTargets}
          rankings={tiedRankings}
        />
      )
      expect(screen.getByTestId('world-rank')).toHaveTextContent(/^Tied$/)
      expect(screen.queryByTestId('world-percentile')).not.toBeInTheDocument()
      expect(screen.queryByText(/#1 of 94/)).not.toBeInTheDocument()
      expect(screen.queryByText(/percentile/i)).not.toBeInTheDocument()
    })

    it('hides the region rank chip: a tied world is tied in every region', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Distinguished Clubs"
          current={0}
          targets={standardTargets}
          rankings={tiedRankings}
        />
      )
      expect(screen.queryByText(/#1/)).not.toBeInTheDocument()
      expect(screen.queryByRole('link')).not.toBeInTheDocument()
    })

    it('still shows rank and percentile when worldTied is false or absent', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Distinguished Clubs"
          current={0}
          targets={standardTargets}
          rankings={{ ...tiedRankings, worldTied: false }}
        />
      )
      expect(screen.getByTestId('world-rank')).toHaveTextContent('#1 of 94')
      expect(screen.getByTestId('world-percentile')).toHaveTextContent(
        /99th percentile/
      )
    })
  })

  // #2613: the rank is by a different measure than the figure on the card.
  describe('ranked measure is named (#2613)', () => {
    it('names the measure beside the rank and percentile', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
          rankedBy="club growth %"
        />
      )
      expect(screen.getByTestId('ranked-by')).toHaveTextContent(
        /ranked by club growth %/i
      )
    })

    it('says nothing about a measure when none is given', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      expect(screen.queryByTestId('ranked-by')).not.toBeInTheDocument()
    })
  })

  describe('inline rank line', () => {
    it('renders #rank of total, percentile, and region rank chips', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      expect(screen.getByText(/#30 of 128/)).toBeInTheDocument()
      expect(screen.getByText(/77th percentile/)).toBeInTheDocument()
      // Region chip — links to /region/05 when numeric
      const regionLink = screen.getByTestId('region-rank')
      expect(regionLink).toHaveTextContent('05')
      expect(regionLink).toHaveTextContent('#3')
    })

    it('centres the region rank text inside its touch-target box (#2387)', () => {
      // The global a[href] touch-target floor makes the link a 44–48px
      // block, which left "05: #3" floating above the rank line. The repo's
      // fix for that floor is inline-flex + items-center on the link.
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const link = screen.getByTestId('region-rank')
      expect(link).toHaveClass('inline-flex')
      expect(link).toHaveClass('items-center')
    })

    // #3281: the rank and percentile open their tooltips by keyboard, so a
    // screen reader needs to know what "#30 of 128" ranks.
    it('names the rank and percentile triggers for a screen reader', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      expect(
        screen.getByRole('button', { name: 'World rank #30 of 128' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: '77th percentile worldwide' })
      ).toBeInTheDocument()
    })

    it('names the triggers when the rank is tied or missing', () => {
      const { unmount } = renderWithRouter(
        <KpiBulletCard
          title="Distinguished Clubs"
          current={0}
          targets={standardTargets}
          rankings={{ ...standardRankings, worldTied: true }}
        />
      )
      expect(
        screen.getByRole('button', { name: 'World rank tied' })
      ).toBeInTheDocument()
      unmount()

      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={{
            ...standardRankings,
            worldRank: null,
            worldPercentile: null,
          }}
        />
      )
      expect(
        screen.getByRole('button', { name: 'World rank not available' })
      ).toBeInTheDocument()
      expect(
        screen.getByRole('button', { name: 'World percentile not available' })
      ).toBeInTheDocument()
    })

    it('shows "—" placeholders when rank data is missing', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={{
            worldRank: null,
            worldPercentile: null,
            regionRank: null,
            totalDistricts: 0,
            totalInRegion: 0,
            region: null,
          }}
        />
      )
      // World rank chip shows an em-dash fallback
      expect(screen.getByTestId('world-rank')).toHaveTextContent('—')
      // No region chip when region is null
      expect(screen.queryByTestId('region-rank')).not.toBeInTheDocument()
    })
  })

  describe('bullet bar', () => {
    it('renders a single progressbar with current as aria-valuenow', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const bar = screen.getByRole('progressbar')
      expect(bar).toHaveAttribute('aria-valuenow', '149')
      expect(bar).toHaveAttribute('aria-valuemin', '0')
      expect(bar).toHaveAttribute('aria-valuemax', '169') // Smedley
    })

    it('places each tier-tick as a direct child of the progressbar (no positioned Tooltip wrapper between)', () => {
      // Regression — the Tooltip component wraps children in
      // `<div className="relative inline-block">`. If the tier tick is
      // INSIDE the Tooltip wrapper instead of OUTSIDE it, its
      // `position: absolute` resolves against the zero-width Tooltip
      // wrapper rather than the progressbar — all four ticks collapse
      // to ~left:0 visually even though the inline `style.left` is
      // correct. (Shipped briefly with PR #559; caught by audit of
      // the live site, hotfixed.)
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const bar = screen.getByRole('progressbar')
      const distinguishedTick = screen.getByTestId('tier-tick-distinguished')
      // The positioned element (the one carrying style.left) must be a
      // direct child of the bar so its % offset resolves in the bar's
      // coordinate space.
      expect(distinguishedTick.parentElement).toBe(bar)
    })

    it('renders four tier readouts with short labels D, S, P, Sm', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const legend = screen.getByTestId('tier-legend')
      expect(
        within(legend).getByTestId('tier-legend-distinguished')
      ).toHaveTextContent('D')
      expect(
        within(legend).getByTestId('tier-legend-select')
      ).toHaveTextContent('S')
      expect(
        within(legend).getByTestId('tier-legend-presidents')
      ).toHaveTextContent('P')
      expect(
        within(legend).getByTestId('tier-legend-smedley')
      ).toHaveTextContent('Sm')
    })

    it('renders each tier threshold value in its tier readout', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const legend = screen.getByTestId('tier-legend')
      expect(
        within(legend).getByTestId('tier-legend-distinguished')
      ).toHaveTextContent('158')
      expect(
        within(legend).getByTestId('tier-legend-select')
      ).toHaveTextContent('161')
      expect(
        within(legend).getByTestId('tier-legend-presidents')
      ).toHaveTextContent('164')
      expect(
        within(legend).getByTestId('tier-legend-smedley')
      ).toHaveTextContent('169')
    })

    // 0-based scale (#2387): [0, 1.05 × Smedley], or [0, current] once
    // current reaches Smedley. #558's zoom started the scale at `current`
    // whenever current < 0.9 × D, pinning the marker to the left edge with
    // no fill — progress was invisible for every district below its tiers.
    it('positions the marker proportionally on a 0-based scale (#2387)', () => {
      //   maxScale = 1.05 × 169 = 177.45; position(149) = 149/177.45 ≈ 83.97%
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const marker = screen.getByTestId('current-marker')
      expect(marker).toHaveStyle({ left: '83.97%' })
    })

    it('fills the track up to the current value (#2387)', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      expect(screen.getByTestId('progress-fill')).toHaveStyle({
        width: '83.97%',
      })
    })

    it('places tier ticks at their proportional positions (#2387)', () => {
      //   D=158 → 89.04%, S=161 → 90.73%, P=164 → 92.42%, Sm=169 → 95.24%
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const bar = screen.getByRole('progressbar')
      expect(within(bar).getByTestId('tier-tick-distinguished')).toHaveStyle({
        left: '89.04%',
      })
      expect(within(bar).getByTestId('tier-tick-select')).toHaveStyle({
        left: '90.73%',
      })
      expect(within(bar).getByTestId('tier-tick-presidents')).toHaveStyle({
        left: '92.42%',
      })
      expect(within(bar).getByTestId('tier-tick-smedley')).toHaveStyle({
        left: '95.24%',
      })
    })

    it('shows real progress when current is far below the tier band (#2387)', () => {
      // D61 Distinguished-shaped: D=71, Sm=94, current=49.
      //   maxScale = 98.7; position(49) = 49/98.7 ≈ 49.65% — not pinned to 0.
      renderWithRouter(
        <KpiBulletCard
          title="Distinguished Clubs"
          current={49}
          targets={{
            distinguished: 71,
            select: 78,
            presidents: 86,
            smedley: 94,
          }}
          rankings={standardRankings}
        />
      )
      expect(screen.getByTestId('current-marker')).toHaveStyle({
        left: '49.65%',
      })
      expect(screen.getByTestId('progress-fill')).toHaveStyle({
        width: '49.65%',
      })
    })

    it('pins marker at 100% when current is exactly at Smedley (you-made-it signal)', () => {
      // For current=169 (= Smedley): maxScale = current → position 100%
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={169}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const marker = screen.getByTestId('current-marker')
      expect(marker).toHaveStyle({ left: '100%' })
      expect(marker).toHaveAttribute('data-all-achieved', 'true')
    })

    it('expands maxScale to include current when current exceeds Smedley', () => {
      // For current=200, targets D=158/Sm=169: maxScale = 200 → 100%
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={200}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const marker = screen.getByTestId('current-marker')
      expect(marker).toHaveStyle({ left: '100%' })
    })

    it('marks the marker as "all tiers achieved" when current >= Smedley', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={170}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const marker = screen.getByTestId('current-marker')
      expect(marker).toHaveAttribute('data-all-achieved', 'true')
    })

    it('does not render the bullet bar when Smedley threshold is zero', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={0}
          targets={{
            distinguished: 0,
            select: 0,
            presidents: 0,
            smedley: 0,
          }}
          rankings={standardRankings}
        />
      )
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    })

    it('does not render a bullet bar when targets is null', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={null}
          rankings={standardRankings}
        />
      )
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
      // Fallback message lives in a testable element
      expect(screen.getByTestId('targets-unavailable')).toBeInTheDocument()
    })
  })

  /* #1517 — the tier scale was unreadable in every district: `DSPSm` and
     overlapping values under the bar.
     The geometric proof lives in `e2e/kpi-tier-labels.smoke.ts`, which
     measures getBoundingClientRect() in a real engine — JSDOM has no layout,
     so nothing here can see the pixels. What these tests pin is the STRUCTURAL
     invariant the fix rests on, computed from live D61 numbers: the tier
     positions are demonstrably too crowded to carry text, therefore no text
     may be positioned by them. That is falsifiable in JSDOM and it is what
     stops the layout from regressing into per-tick absolute stacks again. */
  describe('tier scale layout (#1517)', () => {
    // D61 Membership Payments, live snapshot 2026-08-31 (CDN
    // snapshots/2026-08-31/analytics/district_61_performance-targets.json).
    // The reported card: #22 of 94, 23rd percentile, current 2,274.
    const d61Payments: RecognitionTargets = {
      distinguished: 5945,
      select: 6063,
      presidents: 6181,
      smedley: 6357,
    }
    const D61_PAYMENTS_CURRENT = 2274

    const tickPercent = (key: string): number => {
      const tick = screen.getByTestId(`tier-tick-${key}`)
      return Number.parseFloat(tick.style.left)
    }

    const renderD61Payments = () =>
      renderWithRouter(
        <KpiBulletCard
          title="Membership Payments"
          current={D61_PAYMENTS_CURRENT}
          targets={d61Payments}
          rankings={standardRankings}
        />
      )

    it('leaves the four tiers crowded into a sliver of the bar — the premise', () => {
      // Not a bug to fix by widening: on the 0-based scale (#2387) D→Sm
      // spans ~6% of the bar, which on the 2-column mobile card grid is a few
      // px for four ~30px labels. This test exists so the
      // premise of the fix is asserted, not assumed.
      renderD61Payments()
      const span = tickPercent('smedley') - tickPercent('distinguished')
      expect(span).toBeLessThan(10)
      expect(span).toBeGreaterThan(0)
    })

    it('positions no text on that crowded scale', () => {
      // The defect in one sentence: text was centred on a coordinate with no
      // width budget. Every element the bar positions by percentage must now
      // be a bare mark.
      renderD61Payments()
      const bar = screen.getByRole('progressbar')
      const positioned = Array.from(
        bar.querySelectorAll<HTMLElement>('[style*="left"]')
      ).filter(el => el.dataset['testid'] !== 'current-marker')
      expect(positioned.length).toBeGreaterThan(0)
      for (const el of positioned) {
        expect(
          el.textContent?.trim(),
          `${el.dataset['testid'] ?? el.className} carries text on the tier scale`
        ).toBe('')
      }
    })

    it('lays the tier readouts out in normal flow, outside the bar', () => {
      // Flow layout is what makes overlap impossible by construction at every
      // width and for every data shape — no width budget to tune, no scale to
      // re-zoom. Anything absolutely positioned in here reopens the bug.
      renderD61Payments()
      const legend = screen.getByTestId('tier-legend')
      expect(screen.getByRole('progressbar').contains(legend)).toBe(false)
      expect(legend.querySelectorAll('[style*="left"]')).toHaveLength(0)
      expect(legend.querySelectorAll('[style*="translateX"]')).toHaveLength(0)
      expect(legend.className).toContain('flex-wrap')
    })

    it('keeps every threshold value visible without interaction', () => {
      renderD61Payments()
      const legend = screen.getByTestId('tier-legend')
      for (const value of ['5,945', '6,063', '6,181', '6,357']) {
        expect(legend).toHaveTextContent(value)
      }
    })

    it('names each tier in full for assistive tech, with no hover required', () => {
      renderD61Payments()
      const smedley = screen.getByTestId('tier-legend-smedley')
      // `Sm` is aria-hidden; the full name is in the accessible text.
      expect(smedley).toHaveTextContent('Smedley Distinguished')
    })

    it('needs no hover, focus or pointer to reach a threshold', () => {
      // The old ticks hung a Tooltip off a 1px box with no focusable child:
      // unhittable by touch, unreachable by keyboard, so the value was
      // hover-only. Flow text is reachable by every input method at once.
      // A focusable readout would be a REGRESSION here, not an improvement —
      // four sub-44px tap targets per card, which e2e/touch-targets.smoke.ts
      // (and the 44px floor in styles/layers/base.css) rightly reds.
      renderD61Payments()
      const legend = screen.getByTestId('tier-legend')
      expect(
        legend.querySelectorAll('[tabindex]:not([tabindex="-1"])')
      ).toHaveLength(0)
      expect(within(legend).queryByRole('button')).not.toBeInTheDocument()
      expect(legend).toHaveTextContent("President's Distinguished 6,181")
    })

    it('renders the same flow legend when every tier is achieved', () => {
      // D122 at the close of PY 2025-26 — paid clubs over Smedley, so
      // allAchieved collapses maxScale onto current and the marker pins to
      // 100%. The tier ticks bunch at the far left; the readouts must not.
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={51}
          targets={{
            distinguished: 47,
            select: 48,
            presidents: 49,
            smedley: 50,
          }}
          rankings={standardRankings}
        />
      )
      expect(screen.getByTestId('current-marker')).toHaveAttribute(
        'data-all-achieved',
        'true'
      )
      const legend = screen.getByTestId('tier-legend')
      for (const value of ['47', '48', '49', '50']) {
        expect(legend).toHaveTextContent(value)
      }
      expect(legend.querySelectorAll('[style*="left"]')).toHaveLength(0)
    })
  })

  describe('aria labelling', () => {
    it('uses a sensible default aria-label that includes the title', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
        />
      )
      const bar = screen.getByRole('progressbar')
      expect(bar).toHaveAccessibleName(/paid clubs/i)
    })

    it('honors an explicit barAriaLabel prop when provided', () => {
      renderWithRouter(
        <KpiBulletCard
          title="Paid Clubs"
          current={149}
          targets={standardTargets}
          rankings={standardRankings}
          barAriaLabel="District 61 paid clubs progress to Distinguished tiers"
        />
      )
      const bar = screen.getByRole('progressbar')
      expect(bar).toHaveAccessibleName(
        'District 61 paid clubs progress to Distinguished tiers'
      )
    })
  })
})
