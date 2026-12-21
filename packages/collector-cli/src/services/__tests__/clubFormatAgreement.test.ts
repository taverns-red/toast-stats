/**
 * #3458 — the club meeting-format rule shared with Red District. The fixture
 * and its wording file are vendored byte for byte from
 * taverns-red/red-district@93c6ccf (lib/clubs/fixtures/).
 *
 * Not compared: `virtualAttendance` and `mapped` (not parser outputs).
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { MeetingScheduleEntry } from '@taverns-red/shared-contracts'
import { parseMeetingSchedule } from '../FacMeetingSchedule.js'

const DIR = join(__dirname, 'fixtures/club-format')

/** Git blob SHAs at red-district 93c6ccf42bf53be1de4c115afcee24a77af3de29. */
const PINNED = {
  'club-format-cases.json': '0b6fb6870b76b07ac742c5e9d6e42649fdf2ac07',
  'club-format-wording.md': '8511703fa91cc453c8c637c6551f3bc3f3c1cc31',
}

type Mode = 'in-person' | 'online' | 'hybrid' | 'none'

interface FixtureEntry {
  mode: Mode
  weeksOfMonth?: number[]
  months?: number[]
  cadence?: 'weekly' | 'biweekly'
  label?: string
}

interface FixtureCase {
  id: string
  fac: {
    MeetingDay: string | null
    MeetingTime: string | null
    Location: string | null
    Street: string | null
    AllowsVirtualAttendance: boolean | null
  }
  expected: { entries: FixtureEntry[]; format: string }
}

const cases = JSON.parse(
  readFileSync(join(DIR, 'club-format-cases.json'), 'utf8')
) as FixtureCase[]

const parse = ({ fac }: FixtureCase): MeetingScheduleEntry[] =>
  parseMeetingSchedule({
    meetingDay: fac.MeetingDay,
    meetingTime: fac.MeetingTime,
    location: fac.Location,
    street: fac.Street,
    allowsVirtualAttendance: fac.AllowsVirtualAttendance,
  }) ?? []

/** Rule 3 of #3458: the club format from the per-entry modes. */
function clubFormat(modes: Mode[]): string {
  if (
    modes.includes('hybrid') ||
    (modes.includes('online') && modes.includes('in-person'))
  ) {
    return 'hybrid'
  }
  if (modes.length > 0 && modes.every(m => m === 'online')) return 'online'
  if (modes.length > 0 && modes.every(m => m === 'in-person')) {
    return 'in-person'
  }
  return 'unknown'
}

/** The fixture counts from the end with negative numbers: `lastWeek` is
 *  week -1, and `weeksFromEnd` holds any that go further back. */
const weeksOf = (entry: MeetingScheduleEntry): number[] => [
  ...new Set([
    ...(entry.weeksFromEnd ?? (entry.lastWeek ? [-1] : [])),
    ...(entry.weeksOfMonth ?? []),
  ]),
]

/** Sorted and de-duplicated: the fixture compares entries as a set. */
const asSet = (values: string[]): string[] => [...new Set(values)].sort()

const detail = (
  mode: Mode,
  weeks: number[],
  months: number[] | undefined,
  cadence: string | undefined,
  label: string | undefined
): string =>
  `${mode} weeks=${[...weeks].sort((a, b) => a - b).join(',')} ` +
  `months=${months?.join(',') ?? ''} cadence=${cadence ?? ''} label=${label ?? ''}`

describe('shared club-format fixture (#3458)', () => {
  it.each(Object.entries(PINNED))('%s matches the pinned copy', (file, sha) => {
    const content = readFileSync(join(DIR, file))
    const blob = createHash('sha1')
      .update(`blob ${content.length}\0`)
      .update(content)
      .digest('hex')
    expect(blob).toBe(sha)
  })

  describe.each(cases)('$id', testCase => {
    const { expected } = testCase

    it('modes and club format', () => {
      const modes = parse(testCase).map(e => e.mode ?? 'none')
      expect({ modes: asSet(modes), format: clubFormat(modes) }).toEqual({
        modes: asSet(expected.entries.map(e => e.mode)),
        format: expected.format,
      })
    })

    // Cadence is compared only when the fixture states one for the case: it
    // leaves it out for a bare day name, and never says "monthly".
    it('entries: mode, weeks, months, stated cadence, label', () => {
      const statesCadence = expected.entries.some(e => e.cadence)
      const ours = parse(testCase).map(e =>
        detail(
          e.mode ?? 'none',
          weeksOf(e),
          e.months,
          statesCadence && e.cadence !== 'monthly' ? e.cadence : undefined,
          e.label
        )
      )
      const theirs = expected.entries.map(e =>
        detail(e.mode, e.weeksOfMonth ?? [], e.months, e.cadence, e.label)
      )
      expect(asSet(ours)).toEqual(asSet(theirs))
    })
  })
})
