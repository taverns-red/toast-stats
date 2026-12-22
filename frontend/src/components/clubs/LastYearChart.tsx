/**
 * This year against last year, July to June (#3619). This year is the solid
 * line, last year the dashed one; a month with no figure leaves a gap. The
 * same numbers are in a table for screen readers.
 */
import { useLayoutEffect, useRef, useState } from 'react'

const MONTHS = 'Jul Aug Sep Oct Nov Dec Jan Feb Mar Apr May Jun'.split(' ')
const HEIGHT = 240
const LEFT = 30
const BOTTOM = 26
const TOP = 14

interface LastYearChartProps {
  /** What is counted, e.g. "Members". */
  label: string
  thisYear: (number | null)[]
  /** Null when there is nothing to compare with. */
  lastYear: (number | null)[] | null
}

export function LastYearChart({
  label,
  thisYear,
  lastYear,
}: LastYearChartProps) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(600)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const measure = () => setWidth(el.clientWidth || 600)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const narrow = width < 500
  const right = narrow ? 14 : 20
  const all = [...thisYear, ...(lastYear ?? [])].filter(v => v !== null)
  const top = Math.max(4, ...all) * 1.12
  const x = (i: number) => LEFT + ((width - LEFT - right) * i) / 11
  const y = (v: number) => HEIGHT - BOTTOM - ((HEIGHT - BOTTOM - TOP) * v) / top
  const step = Math.max(1, Math.ceil(top / 4))
  const ticks = Array.from(
    { length: Math.floor(top / step) + 1 },
    (_, i) => i * step
  )
  const path = (values: (number | null)[]) =>
    values
      .map((v, i) =>
        v === null
          ? ''
          : `${i && values[i - 1] !== null ? 'L' : 'M'}${x(i)} ${y(v)}`
      )
      .join('')
  const points = (values: (number | null)[], className: string, r: number) =>
    values.map((v, i) =>
      v === null ? null : (
        <circle key={i} className={className} cx={x(i)} cy={y(v)} r={r} />
      )
    )

  return (
    <div ref={box} className="club-last-year__chart">
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`${label} by month, this year${lastYear ? ' and last year' : ''}. The figures are in the table that follows.`}
      >
        {ticks.map(v => (
          <g key={v}>
            <line
              className="club-last-year__grid"
              x1={LEFT}
              x2={width - right}
              y1={y(v)}
              y2={y(v)}
            />
            <text x={LEFT - 6} y={y(v) + 4} textAnchor="end">
              {v}
            </text>
          </g>
        ))}
        {MONTHS.map((month, i) =>
          narrow && i % 2 ? null : (
            <text key={month} x={x(i)} y={HEIGHT - 6} textAnchor="middle">
              {month}
            </text>
          )
        )}
        {lastYear && (
          <>
            <path className="club-last-year__line--last" d={path(lastYear)} />
            {points(lastYear, 'club-last-year__dot--last', 2.5)}
          </>
        )}
        <path className="club-last-year__line--this" d={path(thisYear)} />
        {points(thisYear, 'club-last-year__dot--this', 4)}
      </svg>
      <table className="sr-only">
        <caption>{label} by month</caption>
        <thead>
          <tr>
            <th scope="col">Month</th>
            {lastYear && <th scope="col">Last year</th>}
            <th scope="col">This year</th>
          </tr>
        </thead>
        <tbody>
          {MONTHS.map((month, i) => (
            <tr key={month}>
              <th scope="row">{month}</th>
              {lastYear && <td>{lastYear[i] ?? 'No figure'}</td>}
              <td>{thisYear[i] ?? 'No figure'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
