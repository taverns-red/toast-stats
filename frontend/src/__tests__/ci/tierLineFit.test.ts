import { describe, it, expect } from 'vitest'
import { tierLineFit } from '../../../e2e/helpers/tierLineFit'

/* #3517: the tier-line smoke compares whole lines, not pixels. A selection
   range's height over n wrapped lines is (n - 1) line pitches plus one glyph
   box, so it runs a little under n * lineHeight (CI measured 94px for four
   24px lines, 70px for three). The reserve is n * lineHeight. A raw-pixel
   "spare <= line + 1" bound read one spare line (120 - 94 = 26px) as too much.
   Counting lines does not depend on the platform's glyph height. */

describe('tierLineFit', () => {
  it('counts four 24px lines from the 94px CI measured', () => {
    expect(tierLineFit({ text: 94, box: 96, line: 24 })).toEqual({
      textLines: 4,
      boxLines: 4,
      spare: 0,
    })
  })

  it('reads one spare line in a 120px box over 94px of text as one, not 26px', () => {
    expect(tierLineFit({ text: 94, box: 120, line: 24 }).spare).toBe(1)
  })

  it('reads 70px of text in a 96px box as one spare line', () => {
    expect(tierLineFit({ text: 70, box: 96, line: 24 }).spare).toBe(1)
  })

  it('reports a box one line short as negative spare', () => {
    expect(tierLineFit({ text: 94, box: 72, line: 24 }).spare).toBe(-1)
  })

  it('throws when the glyph remainder is under half a line, where rounding would hide a short box', () => {
    // 3 lines + 10px: round() reads 3, though the text is on a fourth line.
    expect(() => tierLineFit({ text: 82, box: 72, line: 24 })).toThrow(/glyph/)
    expect(() => tierLineFit({ text: 72, box: 72, line: 24 })).toThrow(/glyph/)
  })

  it('reports a box two lines too tall as two spare lines', () => {
    expect(tierLineFit({ text: 94, box: 144, line: 24 }).spare).toBe(2)
  })
})
