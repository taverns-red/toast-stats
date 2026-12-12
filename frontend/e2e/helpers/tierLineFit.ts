/* How many whole lines a wrapped text takes against the box reserved for it
 * (#3517).
 *
 * A Range over n wrapped lines is (n - 1) line pitches plus one glyph box tall,
 * a little under n * lineHeight, and that remainder is the font's, so it
 * differs by platform (94px for four 24px lines in CI). The reserve is
 * n * lineHeight. Comparing pixels therefore misreads a whole spare line as
 * more than a line; dividing by the line height and rounding does not.
 *
 * `spare` is box lines minus text lines: negative means the text overflows the
 * reserve (a real shift), 0 a snug fit, 1 the one line of slack the reserve
 * keeps for Linux text running wider than the macOS measurement.
 */

export interface TierLineFit {
  textLines: number
  boxLines: number
  spare: number
}

export function tierLineFit(m: {
  text: number
  box: number
  line: number
}): TierLineFit {
  const textLines = Math.round(m.text / m.line)
  const boxLines = Math.round(m.box / m.line)
  return { textLines, boxLines, spare: boxLines - textLines }
}
