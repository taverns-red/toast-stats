/* Whole lines a wrapped text takes against its reserved box (#3517).
 * A Range over n lines is (n-1) line pitches plus a glyph box (94px for four
 * 24px lines), so raw pixels misread a spare line; round() fixes that only
 * while the glyph box is over half a line, hence the throw. `spare` is box
 * lines minus text lines. Cases: tierLineFit.test.ts. */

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
  if (!(m.text % m.line > m.line / 2)) {
    throw new Error(
      `glyph box ${m.text % m.line}px is not over half the ${m.line}px line, so rounding ${m.text}px could drop a line`
    )
  }
  const textLines = Math.round(m.text / m.line)
  const boxLines = Math.round(m.box / m.line)
  return { textLines, boxLines, spare: boxLines - textLines }
}
