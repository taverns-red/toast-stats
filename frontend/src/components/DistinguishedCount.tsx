import React from 'react'
import { HoverHint } from './HoverHint'
import InfoTooltip from './InfoTooltip'
import {
  CLUB_LEVEL_PROVISIONAL_NOTE,
  CLUB_LEVEL_PROVISIONAL_TOOLTIP,
  PROVISIONAL_NOTE,
  PROVISIONAL_TOOLTIP,
} from '../utils/provisionalText'

/* The one place a Distinguished-club count is drawn (#2554, epic #2555).

   Confirmed is the headline; the rest follows as "+N provisional" and is never
   added in. Every surface that shows the count goes through this, so they
   cannot drift apart again. Spans only, and no focus stop unless `tip`, so it
   sits inside a table row, a tile <button> or a row link.

   `provisional` absent or 0 draws the confirmed count alone, which is the
   landing KPI today (rankings carry no provisional figure). Legacy palette:
   the provisional part is the muted ink, never colour alone. */

/** The word "provisional" with its explanation (ProvisionalEverywhere.test.tsx).
 *  By default a hover-only tooltip: repeated rows get no tab stop or tap
 *  target. `tip` makes it the focusable, tappable tooltip, which needs room
 *  for a 44px hit area (provisional-tooltip.smoke.ts). */
export const ProvisionalWord: React.FC<{
  tip?: boolean | undefined
  /** The word is about one club's level, not a count of clubs. */
  level?: boolean | undefined
  word?: 'provisional' | 'Provisional' | undefined
  /** Added after the base text (`tip` only). */
  detail?: string | undefined
  /** See InfoTooltip `floating` (`tip` only). */
  floating?: boolean | undefined
  /** The screen-reader note; off where the sentence already reads whole. */
  note?: boolean | undefined
}> = ({
  tip = false,
  level = false,
  word = 'provisional',
  detail,
  floating,
  note = true,
}) => {
  const meaning = level ? CLUB_LEVEL_PROVISIONAL_TOOLTIP : PROVISIONAL_TOOLTIP
  return tip ? (
    <InfoTooltip
      term={word}
      floating={floating}
      text={detail ? `${meaning} ${detail}` : meaning}
    />
  ) : (
    // `relative` contains the sr-only note inside a scrolling table.
    <span className="relative">
      <HoverHint text={meaning}>{word}</HoverHint>
      {note && (
        <span data-testid="distinguished-provisional-note" className="sr-only">
          {' '}
          {level ? CLUB_LEVEL_PROVISIONAL_NOTE : PROVISIONAL_NOTE}
        </span>
      )}
    </span>
  )
}

/** Visible one-line key to the confirmed / provisional pair (#2580). */
export const DistinguishedBasisNote: React.FC<{ className?: string }> = ({
  className,
}) => (
  <p
    id="distinguished-basis-note"
    data-testid="distinguished-basis-note"
    className={`distinguished-basis-note${className ? ` ${className}` : ''}`}
  >
    Distinguished clubs: the headline is confirmed by April renewals, and rank
    and % use it. &quot;+N <ProvisionalWord tip />
    &quot; counts clubs that meet every requirement except the April renewals;
    it is never added in.
  </p>
)

/** The "+N provisional" extra beside a confirmed count: nothing when N is 0 or
 *  unknown. Shared by every surface that draws the pair itself (#2580). */
export const ProvisionalExtra: React.FC<{
  provisional?: number | null | undefined
  stacked?: boolean | undefined
  tip?: boolean | undefined
}> = ({ provisional, stacked = false, tip }) =>
  provisional != null && provisional > 0 ? (
    <>
      {' '}
      <span
        data-testid="distinguished-provisional"
        className={
          stacked
            ? 'distinguished-count__provisional distinguished-count__provisional--stacked'
            : 'distinguished-count__provisional'
        }
      >
        +{provisional.toLocaleString()} <ProvisionalWord tip={tip} />
      </span>
    </>
  ) : null

/** A placeholder for a value the published counts decide while they load
 *  (#2580): nothing is drawn on the qualifying-today basis first and then
 *  flipped. Its arrival must move nothing, so where the content can vary in
 *  length the size comes from a CSS rule the content shares (`className`, no
 *  width or height; countPlaceholderBox.test.tsx). Not read out (the page is
 *  loading). Same pulse as the list skeletons. */
export const CountPending: React.FC<{
  width?: string
  height?: string
  className?: string
}> = ({ width, height, className }) => (
  <span
    data-testid="distinguished-pending"
    aria-hidden="true"
    className={`animate-pulse bg-gray-200 rounded-sm inline-block align-middle ${className ?? ''}`}
    style={width || height ? { width, height } : undefined}
  />
)

export interface DistinguishedCountProps {
  confirmed: number
  provisional?: number | null | undefined
  /** `qualifying-today` when no confirmed source exists (#2580). */
  basis?: 'confirmed' | 'qualifying-today' | undefined
  /** Compact phone table (#2580): the extra sits on its own line under the
   *  confirmed count, at the 14px data size rather than the desktop 12px. */
  stacked?: boolean | undefined
}

export const DistinguishedCount: React.FC<DistinguishedCountProps> = ({
  confirmed,
  provisional,
  basis = 'confirmed',
  stacked = false,
}) => (
  <>
    <span
      data-testid="distinguished-confirmed"
      className="distinguished-count__confirmed"
    >
      {confirmed.toLocaleString()}
    </span>
    {basis === 'qualifying-today' && (
      <>
        {' '}
        {/* No confirmed source exists, so this is clubs qualifying today. Say
            so beside a rank that is on the confirmed basis (#2580). */}
        <span
          data-testid="distinguished-basis"
          className="distinguished-count__provisional"
        >
          qualifying today
        </span>
      </>
    )}
    {basis === 'confirmed' && (
      <ProvisionalExtra provisional={provisional} stacked={stacked} />
    )}
  </>
)
