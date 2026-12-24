import { useEffect } from 'react'

let closeOpen: (() => void) | null = null

/** While `open`, this is the only tooltip: opening one closes the last
 *  (ProvisionalReviewRound.test.tsx). `close` must be stable. */
export function useOneTooltip(open: boolean, close: () => void): void {
  useEffect(() => {
    if (!open) return
    closeOpen?.()
    closeOpen = close
    return () => {
      if (closeOpen === close) closeOpen = null
    }
  }, [open, close])
}
