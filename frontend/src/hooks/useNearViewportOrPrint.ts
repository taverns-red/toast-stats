import { useNearViewport } from './useNearViewport'
import { usePrintRequested } from './usePrintRequested'

/**
 * When a lazy card's read may start (#2759, #3448): once its slot comes near
 * the viewport, when the reader prints before scrolling (#2571), or at once in
 * a browser without IntersectionObserver, which never reports "near".
 */
export function useNearViewportOrPrint(el: Element | null): boolean {
  const isNearViewport = useNearViewport(el)
  const printRequested = usePrintRequested()
  const canObserve = typeof IntersectionObserver === 'function'
  return isNearViewport || printRequested || !canObserve
}
