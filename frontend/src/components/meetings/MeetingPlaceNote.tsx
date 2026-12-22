import React from 'react'

/** What a mode view did with the clubs that have a meeting place and may
 *  also meet online (#3458). */
export const MeetingPlaceNote: React.FC<{
  mode: 'all' | 'in-person' | 'online'
  /** Clubs inside the in-person count. */
  counted: number
  /** Clubs the Online view leaves out. */
  leftOut: number
}> = ({ mode, counted, leftOut }) => {
  if (mode === 'in-person' && counted > 0)
    return (
      <>
        {' '}
        The in-person count includes {counted.toLocaleString()}{' '}
        {counted === 1 ? 'club that has' : 'clubs that have'} a meeting place
        and may also meet online.
      </>
    )
  if (mode === 'online' && leftOut > 0)
    return (
      <>
        {' '}
        {leftOut.toLocaleString()} {leftOut === 1 ? 'club has' : 'clubs have'} a
        meeting place and may also meet online.{' '}
        {leftOut === 1
          ? 'Its listing doesn’t say how, so it is'
          : 'Their listings don’t say how, so they are'}{' '}
        left out of this view.
      </>
    )
  return null
}
