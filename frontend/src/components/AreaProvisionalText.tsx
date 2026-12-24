import React from 'react'
import { HoverHint } from './HoverHint'
import { ProvisionalWord } from './DistinguishedCount'
import {
  AREA_PROVISIONAL_TOOLTIP,
  type TextPart,
} from '../utils/provisionalText'

const AREA_WORD = /(\bProvisional\b|\bprov\.)/

/** A label about an area, with its "Provisional" explained on hover. */
export const AreaProvisionalText: React.FC<{
  children: string
  /** The explanation, where there is more to say than the meaning. */
  text?: string | undefined
}> = ({ children, text = AREA_PROVISIONAL_TOOLTIP }) => (
  <>
    {children.split(AREA_WORD).map((part, i) =>
      // Odd entries are the matched word.
      i % 2 ? (
        <HoverHint key={i} text={text}>
          {part}
        </HoverHint>
      ) : (
        part
      )
    )}
  </>
)

/** A progress narrative, each "provisional" explained in the sense its
 *  builder marked. */
export const ProvisionalNarrative: React.FC<{ parts: TextPart[] }> = ({
  parts,
}) => (
  <>
    {parts.map(({ text, sense }, i) =>
      sense === 'area' ? (
        <AreaProvisionalText key={i}>{text}</AreaProvisionalText>
      ) : sense === 'club' ? (
        <ProvisionalWord key={i} note={false} />
      ) : (
        text
      )
    )}
  </>
)
