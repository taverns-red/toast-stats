import React, { useEffect, useRef, useState } from 'react'
import type { DistrictKpiStripData } from './DistrictKpiStrip'
import { formatCompact, formatSignedCompact } from '../utils/formatCompact'
import { HUB_NET_CAPTION } from './districtHubTileMeta'
import { ProvisionalWord } from './DistinguishedCount'

/* #2708 (D4) — the KPI block (strip or phone hub) is tall, so it scrolls away.
   Once it has, this one opaque line of the four headline figures pins under
   the top bar (district-narrative.css). It takes no layout space (a zero-height
   sticky wrapper), so showing or hiding it cannot shift the page. It is
   aria-hidden: the same figures are in the block above. */

const PIN_FALLBACK_PX = 56
const ROOT_BELOW_PX = 100_000

/** True once `sentinel` has scrolled above the wrapper's pin line. */
function useStuck(
  sentinel: React.RefObject<HTMLDivElement | null>,
  wrapper: React.RefObject<HTMLDivElement | null>,
  enabled: boolean
): boolean {
  const [stuck, setStuck] = useState(false)
  const [pin, setPin] = useState(PIN_FALLBACK_PX)

  // The pin line moves below 768 (the phone context bar); follow resizes.
  useEffect(() => {
    if (!enabled) return
    const read = () => {
      const top = parseFloat(
        wrapper.current ? getComputedStyle(wrapper.current).top : ''
      )
      setPin(Number.isFinite(top) ? top : PIN_FALLBACK_PX)
    }
    read()
    window.addEventListener('resize', read)
    return () => window.removeEventListener('resize', read)
  }, [enabled, wrapper])

  useEffect(() => {
    const el = sentinel.current
    if (!enabled || !el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[entries.length - 1]
        if (!entry) return
        setStuck(!entry.isIntersecting && entry.boundingClientRect.top < pin)
      },
      /* The root runs far below the viewport, so a jump from below it to
         above the pin line still crosses an edge and reports (#2717).
         DistrictKpiStickyLine.test.tsx checks the margin. */
      { rootMargin: `-${pin}px 0px ${ROOT_BELOW_PX}px 0px` }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [enabled, pin, sentinel])

  return stuck
}

export interface DistrictKpiStickyLineProps {
  kpis: DistrictKpiStripData | null
}

export const DistrictKpiStickyLine: React.FC<DistrictKpiStickyLineProps> = ({
  kpis,
}) => {
  const sentinel = useRef<HTMLDivElement>(null)
  const wrapper = useRef<HTMLDivElement>(null)
  const stuck = useStuck(sentinel, wrapper, kpis !== null)

  if (!kpis) return null

  const provisional = kpis.distinguishedClubs.provisional ?? 0
  const qualifyingToday = kpis.distinguishedClubs.basis === 'qualifying-today'

  return (
    <>
      <div
        ref={sentinel}
        aria-hidden="true"
        className="district-kpi-stuck__sentinel"
      />
      <div
        ref={wrapper}
        className="district-kpi-stuck"
        data-testid="district-kpi-stuck"
        data-stuck={stuck ? 'true' : 'false'}
      >
        <div
          className="district-kpi-stuck__line"
          data-testid="district-kpi-stuck-line"
          aria-hidden="true"
        >
          <span className="district-kpi-stuck__item district-kpi-stuck__item--paid">
            <span className="district-kpi-stuck__label">Paid clubs</span>{' '}
            <strong>{formatCompact(kpis.paidClubs.current)}</strong>
          </span>
          <span className="district-kpi-stuck__item district-kpi-stuck__item--optional">
            <span className="district-kpi-stuck__label">Payments</span>{' '}
            <strong>{formatCompact(kpis.membershipPayments.current)}</strong>
          </span>
          <span className="district-kpi-stuck__item">
            <span className="district-kpi-stuck__label">Distinguished</span>{' '}
            <strong>{formatCompact(kpis.distinguishedClubs.current)}</strong>
            {/* The strip's own wording (#2554, #2580): the count is confirmed
                unless it says "qualifying today"; the extra is "+N
                provisional", never a bare "+N". The line is aria-hidden, so
                the word's tooltip is hover-only. */}
            {qualifyingToday ? (
              <span className="district-kpi-stuck__label district-kpi-stuck__basis">
                {' '}
                qualifying today
              </span>
            ) : (
              provisional > 0 && (
                <span className="district-kpi-stuck__label district-kpi-stuck__extra">
                  {' '}
                  +{formatCompact(provisional)} <ProvisionalWord note={false} />
                </span>
              )
            )}
          </span>
          <span className="district-kpi-stuck__item">
            <span className="district-kpi-stuck__label">Net</span>{' '}
            <strong>{formatSignedCompact(kpis.netMemberChange.current)}</strong>{' '}
            <span className="district-kpi-stuck__label">{HUB_NET_CAPTION}</span>
          </span>
        </div>
      </div>
    </>
  )
}
