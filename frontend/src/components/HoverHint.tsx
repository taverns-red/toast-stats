import React, { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useViewportClampedTooltip } from '../hooks/useViewportClampedTooltip'
import {
  shouldPlaceBelow,
  TOOLTIP_TRIGGER_GAP_PX,
} from '../utils/tooltipViewportShift'

/* The panel is fixed and portalled to <body>, so a scrolling table or sticky
   cell cannot clip it, and it takes no pointer events, so it never swallows a
   row click (ProvisionalEverywhere.test.tsx). Mounted only while open. */
const HintPanel: React.FC<{
  anchor: DOMRect
  text: string
  onClose: () => void
}> = ({ anchor, text, onClose }) => {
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
      style={{
        ...style,
        left: anchor.left + anchor.width / 2,
        ...(below
          ? { top: anchor.bottom + TOOLTIP_TRIGGER_GAP_PX }
          : {
              bottom: viewportHeight - anchor.top + TOOLTIP_TRIGGER_GAP_PX,
            }),
      }}
      className="fixed pointer-events-none tooltip-panel tooltip-panel--centered tooltip-panel--bordered px-3 py-2 text-sm text-left font-normal normal-case tracking-normal text-white bg-gray-900 rounded-lg shadow-lg whitespace-normal w-56 z-(--z-tooltip) leading-relaxed"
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
  const close = useCallback(() => setAnchor(null), [])

  return (
    <>
      <span
        className="underline decoration-dotted underline-offset-2"
        onPointerEnter={e => {
          if (e.pointerType === 'touch') return
          setAnchor(e.currentTarget.getBoundingClientRect())
        }}
        onPointerLeave={close}
      >
        {children}
      </span>
      {anchor && <HintPanel anchor={anchor} text={text} onClose={close} />}
    </>
  )
}
