import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useOneTooltip } from '../hooks/useOneTooltip'
import { useViewportClampedTooltip } from '../hooks/useViewportClampedTooltip'
import { clipEdges, shouldPlaceBelow } from '../utils/tooltipViewportShift'

/** The look shared by this tooltip and HoverHint. */
export const TOOLTIP_PANEL_CLASSES =
  'tooltip-panel tooltip-panel--bordered px-3 py-2 text-sm text-left font-normal normal-case tracking-normal text-white bg-gray-900 rounded-lg shadow-lg whitespace-normal w-56 z-(--z-tooltip) leading-relaxed'

interface InfoTooltipProps {
  /** What the tooltip is about, e.g. "paid clubs". The trigger is named
   * "About <label>" so a screen reader does not hear "info" six times (#2644). */
  label?: string
  /** A word to use as the trigger in place of the icon. It names the button.
   *  Its panel is laid out in the nearest positioned ancestor, centred on
   *  the word but held inside that box, so it cannot leave the box or widen
   *  the page: give the text holding the word `position: relative`
   *  (provisional-tooltip.smoke.ts). */
  term?: string
  /** With `term`, centre the panel on the word and hold it inside the
   *  viewport instead of a positioned ancestor, for a word in a box too
   *  narrow to hold the panel (provisional-tooltip.smoke.ts). */
  floating?: boolean | undefined
  /** The tooltip text to display on hover/focus/tap */
  text: string
}

/**
 * A small info icon button that reveals a tooltip on hover, focus or tap.
 * Used next to table headers and KPI labels to explain methodology.
 *
 * It is a toggle button: hover and focus open it, a click or tap pins it open
 * (touch has no hover), a second click closes it, and Escape closes it from
 * anywhere (WCAG 1.4.13). The panel is tied to the trigger with
 * `aria-describedby` while it is open.
 *
 * The 14px icon opts out of the global 44px button floor
 * (`.info-tooltip__trigger`), so it adds no height to the line it sits in; the
 * 44px hit area is an `::after` that overflows the line box.
 */
const InfoTooltip: React.FC<InfoTooltipProps> = ({
  label,
  term,
  floating = false,
  text,
}) => {
  // A `term` panel laid out in its positioned ancestor, not on the trigger.
  const anchored = Boolean(term) && !floating
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [pinned, setPinned] = useState(false)
  // Set by Escape or a closing click; cleared by the next hover or focus.
  const [dismissed, setDismissed] = useState(false)
  const isVisible = (hovered || focused || pinned) && !dismissed
  const panelId = useId()
  const close = useCallback(() => {
    setDismissed(true)
    setPinned(false)
    setHovered(false)
  }, [])
  useOneTooltip(isVisible, close)
  const rootRef = useRef<HTMLSpanElement>(null)
  // Keeps the panel inside the viewport when the trigger sits near an edge
  // (#1405) — the rightmost table-header tooltip overflowed at every width.
  const { panelRef, style: clampStyle } =
    useViewportClampedTooltip<HTMLSpanElement>(isVisible && !anchored)
  // Opens above the trigger unless a scrolling ancestor (or the viewport)
  // would cut it off there, as on a table's first row (#3446). Measured
  // before paint, so a flipped panel never shows above first.
  const triggerRef = useRef<HTMLButtonElement>(null)
  const [below, setBelow] = useState(false)
  const [termLeft, setTermLeft] = useState(0)
  // The decision reads only the trigger, the panel's height and the clip
  // area, none of which depend on the current placement, so a re-open needs
  // no reset.
  useLayoutEffect(() => {
    if (!isVisible) return
    const place = () => {
      const trigger = triggerRef.current
      const panel = panelRef.current
      if (!trigger || !panel) return
      // A `term` panel hangs off its positioned ancestor, not the word, so
      // the room above and below is measured from that box.
      const anchor =
        (anchored && (panel.offsetParent as HTMLElement)) || trigger
      const t = anchor.getBoundingClientRect()
      const p = panel.getBoundingClientRect()
      // A layout-less environment (jsdom without stubs) reports a zero box.
      if (p.height === 0) return
      if (anchored) {
        const word = trigger.getBoundingClientRect()
        const centred =
          word.left + word.width / 2 - t.left - anchor.clientLeft - p.width / 2
        const max = Math.max(0, anchor.clientWidth - p.width)
        setTermLeft(Math.min(Math.max(0, centred), max))
      }
      const clip = clipEdges(trigger)
      setBelow(
        shouldPlaceBelow({
          triggerTop: t.top,
          triggerBottom: t.bottom,
          panelHeight: p.height,
          clipTop: clip.top,
          clipBottom: clip.bottom,
        })
      )
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [isVisible, panelRef, anchored])

  useEffect(() => {
    if (!isVisible) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Only the tooltip closes: a sheet or dialog around it stays open.
      e.stopPropagation()
      setDismissed(true)
      setPinned(false)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [isVisible])

  // Safari does not focus a button on click, so onBlur never fires and a
  // pinned tooltip would stay open: close it on any press outside it.
  useEffect(() => {
    if (!pinned) return
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current?.contains(e.target as Node)) return
      setPinned(false)
      setHovered(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [pinned])

  const handleClick = () => {
    if (isVisible && pinned) {
      setPinned(false)
      setDismissed(true)
    } else {
      setDismissed(false)
      setPinned(true)
    }
  }

  return (
    <span
      ref={rootRef}
      className={`inline-flex items-center${anchored ? '' : ' relative'}${term ? '' : ' ml-1'}`}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={term ? undefined : `About ${label}`}
        aria-expanded={isVisible}
        aria-describedby={isVisible ? panelId : undefined}
        className={`info-tooltip__trigger ${
          term
            ? 'info-tooltip__trigger--fit cursor-help underline decoration-dotted underline-offset-2'
            : 'text-[var(--ink-3)] hover:text-[var(--ink-2)] transition-colors'
        } focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]`}
        onMouseEnter={() => {
          setDismissed(false)
          setHovered(true)
        }}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => {
          setDismissed(false)
          setFocused(true)
        }}
        onBlur={() => {
          setFocused(false)
          setPinned(false)
        }}
        onClick={handleClick}
      >
        {term ?? (
          <svg
            className="w-3.5 h-3.5"
            fill="currentColor"
            viewBox="0 0 20 20"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
              clipRule="evenodd"
            />
          </svg>
        )}
      </button>
      {isVisible && (
        <span
          role="tooltip"
          id={panelId}
          ref={panelRef}
          style={anchored ? { left: termLeft } : clampStyle}
          data-placement={below ? 'below' : 'above'}
          className={`absolute ${below ? 'top-full mt-2' : 'bottom-full mb-2'} ${anchored ? 'max-w-full' : 'tooltip-panel--centered'} ${TOOLTIP_PANEL_CLASSES}`}
        >
          {text}
          {!term && (
            <span
              className={`absolute tooltip-arrow--centered border-4 border-transparent ${below ? 'bottom-full border-b-gray-900' : 'top-full border-t-gray-900'}`}
            />
          )}
        </span>
      )}
    </span>
  )
}

export default InfoTooltip
