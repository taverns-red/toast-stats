/**
 * #3458 — the one function that says how a club meets, and the guard that
 * nothing else decides it.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  canAttendOnline,
  clubMeetingFormat,
  meetsOnlyOnline,
} from '../index.js'

const entries = (...modes: ('in-person' | 'online' | 'hybrid' | undefined)[]) =>
  modes.map(mode => (mode ? { mode } : {}))

describe('clubMeetingFormat (#3458 rule 3)', () => {
  it.each([
    [['online', 'online'], 'online'],
    [['online', 'in-person'], 'hybrid'],
    [['hybrid'], 'hybrid'],
    [['in-person', 'hybrid'], 'hybrid'],
    [['in-person'], 'in-person'],
    [[undefined], 'unknown'],
    [['online', undefined], 'unknown'],
    [['in-person', undefined], 'unknown'],
    [[], 'unknown'],
  ] as const)('reads %j as %s', (modes, format) => {
    expect(clubMeetingFormat(entries(...modes))).toBe(format)
  })

  it('is unknown with no schedule at all', () => {
    expect(clubMeetingFormat(undefined)).toBe('unknown')
    expect(clubMeetingFormat(null)).toBe('unknown')
  })

  it.each([
    [['online'], false, true],
    [['hybrid'], undefined, true],
    [['in-person'], true, false],
    [[undefined], true, true],
    [[undefined], false, false],
  ] as const)(
    'can attend online: %j with flag %j is %j',
    (modes, flag, can) => {
      expect(
        canAttendOnline({
          meetingSchedule: entries(...modes),
          allowsVirtualAttendance: flag,
        })
      ).toBe(can)
    }
  )

  it('flags an online-only club whatever TI’s flag says', () => {
    const club = { clubId: '1', meetingSchedule: entries('online') }
    expect(meetsOnlyOnline({ ...club, allowsVirtualAttendance: false })).toBe(
      true
    )
    // The city alone is not the club's words about its meetings.
    expect(
      meetsOnlyOnline({
        clubId: '2',
        allowsVirtualAttendance: true,
        address: { city: 'Online' },
      })
    ).toBe(false)
  })
})

const ROOT = join(__dirname, '../../../..')
const SOURCES = [
  'frontend/src',
  'packages/analytics-core/src',
  'packages/collector-cli/src',
  'packages/mcp-server/src',
  'packages/shared-contracts/src',
]
/** Reading TI's flag to choose a format. Passing it along is fine. */
const READS_FLAG =
  /(?<!typeof [\w.?]*)allowsVirtualAttendance\s*(?:[!=]==\s*(?:true|false)|&&|\|\||\?(?![.:]))/
/** Readers that choose no format: the parser's bare-venue rule, the online
 *  filter and the wording of the unknown note. */
const ALLOWED = [
  'packages/collector-cli/src/services/FacMeetingSchedule.ts',
  'packages/shared-contracts/src/meeting/clubFormat.ts',
  'frontend/src/utils/clubMeetingInfo.ts',
]

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceFiles(path)
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : []
  })
}

describe('only clubFormat.ts decides a format from TI’s flag (#3458)', () => {
  it('finds no other reader of allowsVirtualAttendance', () => {
    const offenders = SOURCES.flatMap(dir => sourceFiles(join(ROOT, dir)))
      .filter(path => READS_FLAG.test(readFileSync(path, 'utf8')))
      .map(path => relative(ROOT, path))
      .filter(path => !ALLOWED.includes(path))
    expect(offenders).toEqual([])
  })
})
