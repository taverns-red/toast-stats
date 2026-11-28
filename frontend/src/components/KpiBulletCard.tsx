import React from 'react'
import { Tooltip, InfoIcon } from './Tooltip'
import { RegionRankChip } from './RegionRankChip'
import { DistinguishedCount } from './DistinguishedCount'
import { toOrdinal } from '../utils/ordinal'
import type { MetricRankings, RecognitionTargets } from '../types/districts'

export interface KpiBulletCardProps {
  title: string
  current: number
  rankings: MetricRankings
  targets: RecognitionTargets | null
  tooltipContent?: string
  /**
   * Accessible name for the bullet bar. Falls back to a generated label
   * that includes the card title and the Smedley scale.
   */
  barAriaLabel?: string
  /**
   * The leader's own District Success Plan target for this metric, from the
   * `?targets=` link (#2297). Drawn as a Plan tick on the bar; the page owns
   * it (R3). Absent → no tick.
   */
  planTarget?: number | null | undefined
  /**
   * Distinguished card only (#2554): clubs that qualify on current membership
   * but are not yet confirmed. Present → `current` is the confirmed count and
   * the card draws it through `DistinguishedCount` ("3 +3 qualifying today"). The
   * rank, percentile and bar all sit on the confirmed basis.
   */
  provisional?: number | undefined
  /**
   * Distinguished card only (#2580): `qualifying-today` when `current` is not
   * a confirmed count (no confirmed source was available). The value is then
   * labelled, so it is not read as confirmed beside the confirmed-basis rank.
   */
  basis?: 'confirmed' | 'qualifying-today' | undefined
  /**
   * The measure the world rank is actually based on, when it is not the
   * figure on the card (#2613): Paid Clubs ranks by club growth %, not by the
   * paid-club count. Named beside the rank so the two are not read as one.
   */
  rankedBy?: string | undefined
}

type TierKey = keyof RecognitionTargets

interface TierTick {
  key: TierKey
  shortLabel: string
  fullLabel: string
  value: number
}

const TIERS: Omit<TierTick, 'value'>[] = [
  { key: 'distinguished', shortLabel: 'D', fullLabel: 'Distinguished' },
  { key: 'select', shortLabel: 'S', fullLabel: 'Select Distinguished' },
  {
    key: 'presidents',
    shortLabel: 'P',
    fullLabel: "President's Distinguished",
  },
  { key: 'smedley', shortLabel: 'Sm', fullLabel: 'Smedley Distinguished' },
]

function formatPercentile(percentile: number | null): string {
  if (percentile === null) return '—'
  // worldPercentile is already "percent of districts outperformed"
  // (higher = better); show it as-is (#2581).
  return `${toOrdinal(Math.round(percentile))} percentile`
}

function formatPct(n: number): string {
  if (n >= 100) return '100%'
  return `${n.toFixed(2)}%`
}

interface BulletBarProps {
  current: number
  targets: RecognitionTargets
  title: string
  ariaLabel: string | undefined
  planTarget: number | null
}

const BulletBar: React.FC<BulletBarProps> = ({
  current,
  targets,
  title,
  ariaLabel,
  planTarget,
}) => {
  // Real data always has Smedley > Distinguished > 0. Guard for synthetic
  // zero-target rows so tick positions never become NaN%.
  if (targets.smedley <= 0) return null

  // A 0-based scale (#2387), so the marker and fill show real progress:
  // 139 of a 171 Smedley reads as ~80% of the way, not as nothing. #558
  // zoomed the scale into the tier band to stop the tier LABELS colliding,
  // but its left edge followed `current` down, so any district below
  // 0.9 × Distinguished got its marker pinned to 0% with an empty fill —
  // progress was invisible exactly when it mattered. #1517 has since moved
  // the labels into the flow legend below, so the ticks are bare 1px marks
  // that can sit close together.
  //
  // The top expands to `current` once it reaches the top mark, so the
  // marker pins to 100% (a "you've made it" signal); the 5% headroom only
  // applies while there is still something to chase. A Success Plan target
  // (#2297) above Smedley raises the top so its tick stays on the bar.
  const allAchieved = current >= targets.smedley
  const top = Math.max(targets.smedley, planTarget ?? 0)
  const maxScale = current >= top ? current : 1.05 * top
  const positionAt = (v: number): number => (Math.max(0, v) / maxScale) * 100
  const markerPct = positionAt(current)

  const tiers: TierTick[] = TIERS.map(t => ({ ...t, value: targets[t.key] }))

  return (
    <>
      <div
        className="relative mt-8 pb-5"
        role="progressbar"
        aria-valuenow={current}
        aria-valuemin={0}
        aria-valuemax={targets.smedley}
        aria-label={
          ariaLabel ??
          `${title} — current ${current.toLocaleString()} of ${targets.smedley.toLocaleString()} (Smedley tier)`
        }
      >
        <div
          data-testid="current-marker"
          data-all-achieved={allAchieved ? 'true' : 'false'}
          className="absolute -top-7 flex flex-col items-center"
          style={{ left: formatPct(markerPct), transform: 'translateX(-50%)' }}
        >
          <span className="text-xs font-semibold leading-none text-gray-900">
            {current.toLocaleString()}
          </span>
          <span
            aria-hidden="true"
            className="text-xs leading-none text-tm-loyal-blue"
          >
            ▼
          </span>
        </div>

        <div className="relative h-2 rounded-full bg-gray-200">
          <div
            data-testid="progress-fill"
            className="absolute inset-y-0 left-0 rounded-full bg-tm-loyal-blue"
            style={{ width: formatPct(markerPct) }}
          />
        </div>

        {/* Bare marks. The bar positions a tier by its value, and on a scale
          that also has to reach down to `current` the four tiers can land
          inside a few percent of each other — 9.4% for D61's payments,
          ~12px on the 2-column mobile card grid. That is enough room for a
          1px rule and for nothing else, so no text rides these coordinates
          (#1517). Kept as a direct child of the bar so the % offset resolves
          in the bar's coordinate space, not a Tooltip wrapper's (#559). */}
        {tiers.map(t => (
          <div
            key={t.key}
            data-testid={`tier-tick-${t.key}`}
            aria-hidden="true"
            className={`absolute top-3 h-2 w-px ${
              current >= t.value ? 'bg-tm-loyal-blue' : 'bg-[var(--ink-3)]'
            }`}
            style={{
              left: formatPct(positionAt(t.value)),
              transform: 'translateX(-50%)',
            }}
          />
        ))}

        {planTarget !== null && (
          <div
            data-testid="plan-tick"
            aria-hidden="true"
            className="absolute top-1 h-4 w-0.5"
            style={{
              left: formatPct(positionAt(planTarget)),
              transform: 'translateX(-50%)',
              backgroundColor: 'var(--tm-true-maroon)',
            }}
          />
        )}
      </div>

      {/* The thresholds themselves, in normal flow. Flex + wrap means the
          browser guarantees the separation — there is no width budget to
          tune and no scale to re-zoom, so this holds at every viewport for
          every district, including one that has already passed Smedley.

          No tooltip and no focus stop here, deliberately. The old tick
          Tooltip carried the full tier name and value, but it hung off a 1px
          box that was unhittable by touch and — with no focusable child —
          unreachable by keyboard, so the value was hover-only in practice.
          Printing the value in the flow and the full name in an sr-only span
          makes both unconditional: no hover, no focus, no interaction. A
          focusable readout would also mint four sub-44px tap targets per
          card, which `e2e/touch-targets.smoke.ts` rightly reds. */}
      <ul
        data-testid="tier-legend"
        className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 text-xs leading-tight"
      >
        {tiers.map(t => (
          <li key={t.key} data-testid={`tier-legend-${t.key}`}>
            <span aria-hidden="true" className="font-medium text-gray-700">
              {t.shortLabel}
            </span>
            <span className="sr-only">{t.fullLabel}</span>{' '}
            <span className="text-gray-500">{t.value.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

/* The plan, in normal flow under the tier legend (#2297) — same reasoning as
   the tier values: printed, not hover-only. The swatch repeats the tick's
   colour; the word "Plan" carries the meaning, not the colour. */
const PlanLine: React.FC<{ current: number; planTarget: number }> = ({
  current,
  planTarget,
}) => {
  const gap = planTarget - current
  return (
    <p
      data-testid="plan-target"
      className="mt-1 flex items-center gap-1.5 text-xs leading-tight text-gray-700"
    >
      <span
        aria-hidden="true"
        className="inline-block h-3 w-0.5"
        style={{ backgroundColor: 'var(--tm-true-maroon)' }}
      />
      <span aria-hidden="true" className="font-medium">
        Plan
      </span>
      <span className="sr-only">Success Plan target</span>{' '}
      <span>{planTarget.toLocaleString()}</span>
      <span aria-hidden="true" className="text-[var(--ink-3)]">
        ·
      </span>
      <span className="text-gray-500">
        {gap > 0 ? `${gap.toLocaleString()} to go` : 'met'}
      </span>
    </p>
  )
}

const DotSep: React.FC = () => (
  <span aria-hidden="true" className="text-[var(--ink-3)]">
    ·
  </span>
)

/**
 * Single-metric KPI card with a bullet-bar tier-progress visualization.
 * One bar carries the current-value marker plus four tier ticks
 * (D / S / P / Sm) showing Distinguished District thresholds.
 */
export const KpiBulletCard: React.FC<KpiBulletCardProps> = ({
  title,
  current,
  rankings,
  targets,
  tooltipContent,
  barAriaLabel,
  planTarget = null,
  provisional,
  basis,
  rankedBy,
}) => {
  const tied = rankings.worldTied === true
  const plan = planTarget ?? null
  const worldRankLabel = tied
    ? 'Tied'
    : rankings.worldRank !== null && rankings.totalDistricts > 0
      ? `#${rankings.worldRank} of ${rankings.totalDistricts}`
      : '—'
  const byMeasure = rankedBy ? ` by ${rankedBy}` : ''
  const worldRankTooltip = tied
    ? `Every district has the same value${byMeasure}, so no district is ahead`
    : rankings.worldRank !== null
      ? `District's rank among all districts worldwide${byMeasure} (1 = best)`
      : 'Ranking data unavailable - district may not have sufficient data for ranking'
  const worldRankName = tied
    ? 'World rank tied'
    : worldRankLabel === '—'
      ? 'World rank not available'
      : `World rank ${worldRankLabel}`
  const percentileName =
    rankings.worldPercentile !== null
      ? `${formatPercentile(rankings.worldPercentile)} worldwide`
      : 'World percentile not available'
  const percentileTooltip =
    rankings.worldPercentile !== null
      ? `Percentage of districts this district outperforms worldwide${byMeasure}`
      : 'Percentile data unavailable - requires world rank data'

  return (
    <div
      className="rounded-lg border border-gray-200 bg-white p-4"
      data-testid="kpi-bullet-card"
    >
      {/* flex-wrap + min-w-0 (#1655): on a narrow card (113px at 375) the
          title and the 44px info button can't share a line — the button wraps
          under the title instead of pushing past the viewport. */}
      <div className="flex flex-wrap items-center gap-1">
        <h3 className="min-w-0 text-sm font-medium text-gray-700">{title}</h3>
        {tooltipContent && (
          <Tooltip content={tooltipContent}>
            <button
              type="button"
              aria-label="More info"
              className="inline-flex items-center justify-center rounded-full p-1 cursor-help focus:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <InfoIcon />
            </button>
          </Tooltip>
        )}
      </div>
      <p
        data-testid="kpi-value"
        className="mt-1 text-xl sm:text-3xl font-bold text-gray-900"
      >
        {provisional !== undefined || basis === 'qualifying-today' ? (
          <DistinguishedCount
            confirmed={current}
            provisional={provisional}
            basis={basis}
          />
        ) : (
          current.toLocaleString()
        )}
      </p>

      {/* The rank and percentile hit areas reach 14px past their 16px line
          (tooltip.css --fit). gap-y-7 keeps a wrapped line's area off the
          next line, and pb-3.5 keeps it off the bar's current-value marker
          (padding, because a margin would collapse into the bar's mt-8).
          Checked by e2e/kpi-rank-hit-areas.smoke.ts. */}
      <div className="mt-2 pb-3.5 flex flex-wrap items-center gap-x-1.5 gap-y-7 text-xs text-gray-600">
        <Tooltip content={worldRankTooltip} label={worldRankName}>
          <span data-testid="world-rank">{worldRankLabel}</span>
        </Tooltip>
        {!tied && (
          <>
            <DotSep />
            <Tooltip content={percentileTooltip} label={percentileName}>
              <span data-testid="world-percentile">
                {formatPercentile(rankings.worldPercentile)}
              </span>
            </Tooltip>
          </>
        )}
        {rankedBy && (
          <span data-testid="ranked-by" className="sr-only">
            ranked by {rankedBy}
          </span>
        )}
        {!tied && rankings.region && (
          <>
            <DotSep />
            <RegionRankChip
              region={rankings.region}
              regionRank={rankings.regionRank}
            />
          </>
        )}
      </div>

      {targets ? (
        <BulletBar
          current={current}
          targets={targets}
          title={title}
          ariaLabel={barAriaLabel}
          planTarget={plan}
        />
      ) : (
        <div
          data-testid="targets-unavailable"
          role="status"
          aria-label={`${title} — recognition targets unavailable`}
          className="mt-3 text-xs text-gray-500"
        >
          Targets unavailable
        </div>
      )}
      {plan !== null && <PlanLine current={current} planTarget={plan} />}
    </div>
  )
}

export default KpiBulletCard
