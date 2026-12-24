/* The wording of "provisional" in its three meanings, and the marks the text
   builders use to say which one a word has (ProvisionalReviewRound.test.tsx). */

/** A count of clubs ("+2 provisional"). */
export const PROVISIONAL_TOOLTIP =
  'A provisional club is not fully Distinguished yet. It meets every requirement except the April renewals.'

/** One club's level: a lower level may already be confirmed. */
export const CLUB_LEVEL_PROVISIONAL_TOOLTIP =
  'This level is not confirmed yet. The club meets every requirement for it except the April renewals.'

/** An area: club visit rounds, not April renewals. */
export const AREA_PROVISIONAL_TOOLTIP =
  'A provisional area is not confirmed, because a round of club visits is not finished yet.'

/** The short form read out beside a count (no digits, so it never reads as a
 *  second count). */
export const PROVISIONAL_NOTE = 'meets everything except the April renewals'

/** The short form read out beside one club's level. */
export const CLUB_LEVEL_PROVISIONAL_NOTE =
  'this level is not confirmed by April renewals yet'

export type ProvisionalSense = 'club' | 'area'

export interface TextPart {
  text: string
  sense?: ProvisionalSense
}

// Private-use characters: never in real text, and `\s+` leaves them alone.
const MARKED = /\uE000(club|area)\uE001(.*?)\uE002/g

export const markProvisional = (sense: ProvisionalSense, word: string) =>
  `\uE000${sense}\uE001${word}\uE002`

/** Marked text as plain text plus the same text split at the marked words. */
export function readMarked(marked: string): {
  text: string
  parts: TextPart[]
} {
  const pieces = marked.split(MARKED)
  const parts: TextPart[] = []
  // split() yields text, sense, word, text, sense, word, …, text.
  for (let i = 0; i < pieces.length; i += 3) {
    if (pieces[i]) parts.push({ text: pieces[i]! })
    const sense = pieces[i + 1] as ProvisionalSense | undefined
    if (sense) parts.push({ text: pieces[i + 2]!, sense })
  }
  return { text: parts.map(p => p.text).join(''), parts }
}
