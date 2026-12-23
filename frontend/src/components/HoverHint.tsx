import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { useOneTooltip } from '../hooks/useOneTooltip'
import { useViewportClampedTooltip } from '../hooks/useViewportClampedTooltip'
import {
  shouldPlaceBelow,
  TOOLTIP_TRIGGER_GAP_PX,
} from '../utils/tooltipViewportShift'

const CLOSE_DELAY_MS = 150

/* The panel is fixed and portalled to <body>, so a scrolling table or sticky
   cell cannot clip it. The pointer can move onto it (WCAG 1.4.13), and it
   closes shortly after leaving both (ProvisionalReviewRound.test.tsx).
   Mounted only while open. */
const HintPanel: React.FC<{
  anchor: DOMRect
  text: string
  onClose: () => void
  onEnter: () => void
  onLeave: () => void
}> = ({ anchor, text, onClose, onEnter, onLeave }) => {
  const { panelRef, style } = useViewportClampedTooltip<HTMLSpanElement>(true)
  const [below, setBelow] = useState(false)
  const viewportHeight =
    document.documentElement.clientHeight || window.innerHeight

  useLayoutEffect(() => {
    const height = panelRef.current?.getBoundingClientRect().height
    if (!height) return
    setBelow(
      shouldPlaceBelow({
        triggerTop: anchor.top,
        triggerBottom: anchor.bottom,
        panelHeight: height,
        clipTop: 0,
        clipBottom: viewportHeight,
      })
    )
  }, [anchor, panelRef, viewportHeight])

  useOneTooltip(true, onClose)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Only the tooltip closes: a sheet or dialog around it stays open.
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown, true)
    // A fixed panel would stay put while its word scrolled away.
    window.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])

  return createPortal(
    <span
      role="tooltip"
      ref={panelRef}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      // React bubbles a portal's events to the row that drew the word.
      onClick={e => e.stopPropagation()}
      style={{
        ...style,
        left: anchor.left + anchor.width / 2,
        ...(below
          ? { top: anchor.bottom + TOOLTIP_TRIGGER_GAP_PX }
          : {
              bottom: viewportHeight - anchor.top + TOOLTIP_TRIGGER_GAP_PX,
            }),
      }}
      className="fixed tooltip-panel tooltip-panel--centered tooltip-panel--bordered px-3 py-2 text-sm text-left font-normal normal-case tracking-normal text-white bg-gray-900 rounded-lg shadow-lg whitespace-normal w-56 z-(--z-tooltip) leading-relaxed"
    >
      {text}
    </span>,
    document.body
  )
}

/**
 * A dotted-underlined word that shows its meaning on mouse hover, for rows
 * that repeat: no tab stop, no button, and a tap or click goes to whatever
 * holds it. Where the word appears once, use InfoTooltip `term` instead.
 */
export const HoverHint: React.FC<{
  text: string
  children: React.ReactNode
}> = ({ text, children }) => {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const stay = useCallback(() => window.clearTimeout(timer.current), [])
  const close = useCallback(() => {
    stay()
    setAnchor(null)
  }, [stay])
  // Time to cross the gap between the word and its panel.
  const closeSoon = useCallback(() => {
    stay()
    timer.current = window.setTimeout(close, CLOSE_DELAY_MS)
  }, [stay, close])
  useEffect(() => stay, [stay])

  return (
    <>
      <span
        className="underline decoration-dotted underline-offset-2"
        onPointerEnter={e => {
          if (e.pointerType === 'touch') return
          stay()
          setAnchor(e.currentTarget.getBoundingClientRect())
        }}
        onPointerLeave={closeSoon}
      >
        {children}
      </span>
      {anchor && (
        <HintPanel
          anchor={anchor}
          text={text}
          onClose={close}
          onEnter={stay}
          onLeave={closeSoon}
        />
      )}
    </>
  )
}
