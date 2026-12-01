/* Viewport-collision arithmetic for the shared tooltip panels (#1405).
 *
 * Both tooltip components (`Tooltip`, `InfoTooltip`) render a fixed-width
 * panel centred on their trigger. Centred means `centre − width/2`, which is
 * negative for a trigger near the left viewport edge and past `innerWidth`
 * for one near the right — the panel renders half off-screen and the words
 * at that end are unreadable.
 *
 * The geometry lives here as pure functions so the arithmetic is testable
 * without a layout engine; `useViewportClampedTooltip` supplies the measured
 * box and the CSS in `styles/components/tooltip.css` applies the result.
 */

/** Gap kept between a tooltip panel and the viewport edge, in px. */
export const TOOLTIP_VIEWPORT_MARGIN_PX = 8

/** Minimum gap between the arrow and the panel's rounded corner, in px. */
export const TOOLTIP_ARROW_EDGE_INSET_PX = 14

/** The horizontal extent of a box, in viewport coordinates. */
export interface HorizontalExtent {
  left: number
  right: number
}

/**
 * How far right (positive) or left (negative) a centred tooltip panel must
 * move so its whole box sits inside the viewport.
 *
 * @param extent - the panel's UNSHIFTED horizontal extent
 * @param viewportWidth - the visible width to fit inside
 * @param margin - gap to keep from each edge
 */
export function computeTooltipShift(
  extent: HorizontalExtent,
  viewportWidth: number,
  margin: number = TOOLTIP_VIEWPORT_MARGIN_PX
): number {
  const overflowLeft = margin - extent.left
  const overflowRight = extent.right - (viewportWidth - margin)

  // Both edges overflow: the panel is wider than the space it has, so no shift
  // can satisfy them. Pin the LEFT edge — the opening words matter more than
  // the closing ones, and `.tooltip-panel`'s max-width normally prevents this.
  if (overflowLeft > 0 && overflowRight > 0) return overflowLeft

  if (overflowLeft > 0) return overflowLeft
  if (overflowRight > 0) return -overflowRight
  return 0
}

/**
 * The arrow's own horizontal offset. The panel moved by `shift`, so the arrow
 * moves back by the same amount to keep pointing at its trigger — clamped so
 * it can never detach from the panel it belongs to.
 */
export function computeArrowShift(shift: number, panelWidth: number): number {
  const room = Math.max(0, panelWidth / 2 - TOOLTIP_ARROW_EDGE_INSET_PX)
  const clamped = Math.max(-room, Math.min(room, -shift))
  // `Math.max(-0, -50)` is -0, which reads as a negative offset downstream.
  return clamped === 0 ? 0 : clamped
}

/** The vertical room around a trigger, in viewport coordinates (#3446). */
export interface VerticalRoom {
  /** Trigger's top and bottom edges. */
  triggerTop: number
  triggerBottom: number
  /** Height of the open panel. */
  panelHeight: number
  /** Top and bottom edges of the area the panel must stay inside. */
  clipTop: number
  clipBottom: number
}

/** Gap between the trigger and the panel (Tailwind `mb-2` / `mt-2`), in px. */
export const TOOLTIP_TRIGGER_GAP_PX = 8

/**
 * Should a panel that normally opens above its trigger open below instead?
 * Only when it doesn't fit above and there is more room below, so a panel
 * that fits above never moves.
 */
export function shouldPlaceBelow(room: VerticalRoom): boolean {
  const needed = room.panelHeight + TOOLTIP_TRIGGER_GAP_PX
  const above = room.triggerTop - room.clipTop
  const below = room.clipBottom - room.triggerBottom
  return above < needed && below > above
}

const CLIPPING_OVERFLOW = /(auto|scroll|hidden|clip)/

/**
 * The top and bottom edges of the visible area a panel must stay inside: the
 * nearest ancestor that clips overflow, cut to the viewport. `overflow-x:
 * auto` forces `overflow-y` to auto as well, so either axis counts.
 */
export function clipEdges(el: HTMLElement): { top: number; bottom: number } {
  const viewportBottom =
    document.documentElement.clientHeight || window.innerHeight
  for (let node = el.parentElement; node; node = node.parentElement) {
    const style = window.getComputedStyle(node)
    if (CLIPPING_OVERFLOW.test(`${style.overflowX} ${style.overflowY}`)) {
      const box = node.getBoundingClientRect()
      return {
        top: Math.max(box.top, 0),
        bottom: Math.min(box.bottom, viewportBottom),
      }
    }
  }
  return { top: 0, bottom: viewportBottom }
}
