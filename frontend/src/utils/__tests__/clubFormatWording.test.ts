import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  FORMAT_NOT_LISTED_NOTE,
  LISTED_WRONG,
  VIRTUAL_ATTENDANCE_NOTE,
} from '../clubFormatWording'

/** The vendored copy; its blob SHA is pinned by clubFormatAgreement.test.ts. */
const WORDING = readFileSync(
  join(
    __dirname,
    '../../../../packages/collector-cli/src/services/__tests__/fixtures/club-format/club-format-wording.md'
  ),
  'utf8'
)

/** Every blockquote of the file as one line, without the bold markers. */
const quotes = WORDING.split(/\n\s*\n/)
  .filter(block => block.startsWith('>'))
  .map(block =>
    block
      .split('\n')
      .map(line => line.replace(/^>\s?/, ''))
      .join(' ')
      .replace(/\*\*/g, '')
  )

describe('club format wording is Red District’s (#3458)', () => {
  it.each([
    [
      'listed wrong, English',
      `${LISTED_WRONG.en.title} ${LISTED_WRONG.en.body}`,
    ],
    [
      'listed wrong, French',
      `${LISTED_WRONG.fr.title} ${LISTED_WRONG.fr.body}`,
    ],
    ['format not listed', FORMAT_NOT_LISTED_NOTE],
    ['virtual attendance', VIRTUAL_ATTENDANCE_NOTE],
  ])('%s matches the vendored copy', (_name, text) => {
    expect(quotes).toContain(text)
  })
})
