import React from 'react'
import { HoverHint } from './HoverHint'

/* An area's "Provisional" is about club visit rounds, not April renewals
   (areaRecognitionState.ts), so it has its own explanation. */
const AREA_PROVISIONAL_TOOLTIP =
  'A provisional area is not confirmed yet. It meets the Distinguished targets, but a round of club visits is still open.'

const AREA_WORD = /(\bProvisional\b|\bprov\.)/

/** `children`, with the area sense of "Provisional" explained on hover. */
export const AreaProvisionalText: React.FC<{
  children: string
  /** Added after the base text, e.g. the badge's pending rounds. */
  detail?: string | undefined
}> = ({ children, detail }) => (
  <>
    {children.split(AREA_WORD).map((part, i) =>
      // Odd entries are the matched word.
      i % 2 ? (
        <HoverHint
          key={i}
          text={
            detail
              ? `${AREA_PROVISIONAL_TOOLTIP} ${detail}.`
              : AREA_PROVISIONAL_TOOLTIP
          }
        >
          {part}
        </HoverHint>
      ) : (
        part
      )
    )}
  </>
)
