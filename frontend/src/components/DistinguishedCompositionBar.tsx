/* DistinguishedCompositionBar (#360 redesign) — single stacked bar
   showing the breakdown of clubs in each Distinguished tier vs
   not-yet-distinguished, with a legend. Replaces the legacy stack of
   per-tier badges; same data, denser visual. */

import React from 'react'

interface DistinguishedCompositionBarProps {
  smedley: number
  presidents: number
  select: number
  distinguished: number
  totalClubs: number
  /** Confirmed clubs when no per-level confirmed counts exist: one segment,
   *  and the tier props are ignored. */
  unsplit?: number | undefined
  /** No confirmed count exists for the date: say so and draw no bar. */
  unavailable?: boolean | undefined
}

interface Segment {
  key: string
  label: string
  count: number
  /** Tailwind/inline background class for the bar segment. */
  bgClassName: string
  /** Display swatch in the legend (must visually match bg). */
  swatchClassName: string
  /** #1636 — dark-mode hook: dark-mode.css remaps `.tier-fill--*` to the
   *  `--tier-chart-*` tokens (the light Tailwind fills are ~1.6–3:1 on the
   *  dark surface). Absent on the neutral "Not yet" segment. */
  tierClassName?: string
}

const DistinguishedCompositionBar: React.FC<
  DistinguishedCompositionBarProps
> = ({
  smedley,
  presidents,
  select,
  distinguished,
  totalClubs,
  unsplit,
  unavailable = false,
}) => {
  if (totalClubs <= 0) return null

  const distinguishedTotal =
    unsplit ?? smedley + presidents + select + distinguished
  const notYet = Math.max(0, totalClubs - distinguishedTotal)

  const tierSegments: Segment[] = [
    {
      key: 'smedley',
      tierClassName: 'tier-fill--smedley',
      label: 'Smedley',
      count: smedley,
      bgClassName: 'bg-tm-true-maroon',
      swatchClassName: 'bg-tm-true-maroon',
    },
    {
      key: 'presidents',
      tierClassName: 'tier-fill--presidents',
      label: "President's",
      count: presidents,
      bgClassName: 'bg-tm-loyal-blue',
      swatchClassName: 'bg-tm-loyal-blue',
    },
    {
      key: 'select',
      tierClassName: 'tier-fill--select',
      label: 'Select',
      count: select,
      bgClassName: 'bg-tm-loyal-blue-80',
      swatchClassName: 'bg-tm-loyal-blue-80',
    },
    {
      key: 'distinguished',
      tierClassName: 'tier-fill--distinguished',
      label: 'Distinguished',
      count: distinguished,
      bgClassName: 'bg-green-600',
      swatchClassName: 'bg-green-600',
    },
  ]

  const segments: Segment[] = [
    ...(unsplit === undefined
      ? tierSegments
      : [
          {
            key: 'distinguished',
            tierClassName: 'tier-fill--distinguished',
            label: 'Distinguished, any level',
            count: unsplit,
            bgClassName: 'bg-green-600',
            swatchClassName: 'bg-green-600',
          },
        ]),
    {
      key: 'notYet',
      tierClassName: 'composition-fill--not-yet',
      label: 'Not yet',
      count: notYet,
      bgClassName: 'bg-gray-200',
      swatchClassName: 'bg-gray-200 border border-gray-300',
    },
  ]

  const distinguishedPct =
    totalClubs > 0 ? Math.round((distinguishedTotal / totalClubs) * 100) : 0

  return (
    <section
      className="redesign-panel"
      aria-labelledby="distinguished-composition-heading"
      data-testid="distinguished-composition"
    >
      <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
        <h2
          id="distinguished-composition-heading"
          className="text-lg font-semibold text-gray-900 font-tm-headline"
        >
          Distinguished Clubs · Composition
        </h2>
        {/* #1107 — `totalClubs` is the district's full club roster, the same
            denominator every segment divides by, so the caption reads "of N
            clubs", not "paid". */}
        {!unavailable && (
          <span className="text-sm text-gray-600 font-tm-body">
            {distinguishedTotal} of {totalClubs} clubs ({distinguishedPct}%)
          </span>
        )}
      </div>

      {unavailable ? (
        <p className="text-sm font-tm-body text-[var(--ink-2)]">
          No confirmed count is available for this date.
        </p>
      ) : (
        <>
          <div
            className="flex w-full h-7 rounded-md overflow-hidden border border-gray-200"
            role="img"
            aria-label={`Confirmed Distinguished club composition: ${segments
              .map(seg => `${seg.label} ${seg.count}`)
              .join(', ')}, total ${totalClubs}`}
          >
            {segments.map(seg => {
              if (seg.count === 0) return null
              const widthPct = (seg.count / totalClubs) * 100
              return (
                <div
                  key={seg.key}
                  className={`${seg.bgClassName} ${seg.tierClassName ?? ''} flex items-center justify-center text-xs font-medium text-white`}
                  style={{ width: `${widthPct}%`, minWidth: 0 }}
                  title={`${seg.label}: ${seg.count}`}
                >
                  {widthPct >= 4 ? seg.count : ''}
                </div>
              )
            })}
          </div>

          <p
            data-testid="distinguished-composition-basis"
            className="mt-2 text-xs font-tm-body text-gray-600"
          >
            Confirmed Distinguished clubs only.
            {unsplit !== undefined &&
              ' Counts by level are not available for this date.'}
          </p>

          <ul className="mt-3 flex flex-wrap gap-3 list-none text-xs font-tm-body text-gray-700">
            {segments.map(seg => (
              <li key={seg.key} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className={`inline-block w-3 h-3 rounded-sm ${seg.swatchClassName} ${seg.tierClassName ?? ''}`}
                />
                <span>
                  {seg.label} · {seg.count}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

export default DistinguishedCompositionBar
