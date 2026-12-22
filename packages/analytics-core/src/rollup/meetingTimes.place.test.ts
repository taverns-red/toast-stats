import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildMeetingTimes } from './meetingTimes.js'
import { readMeetingTimesInput } from './snapshotReaders.js'

const root = mkdtempSync(join(tmpdir(), 'meeting-place-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const run = (extra: Record<string, unknown>) => {
  const dir = mkdtempSync(join(root, 's-'))
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'all-districts-rankings.json'),
    JSON.stringify({ rankings: [{ districtId: '61' }] })
  )
  writeFileSync(
    join(dir, 'district_61.json'),
    JSON.stringify({
      data: {
        clubs: [
          {
            clubId: '1',
            allowsVirtualAttendance: true,
            meetingSchedule: [{ day: 'Monday', startTime: '19:00' }],
            ...extra,
          },
        ],
      },
    })
  )
  return buildMeetingTimes({
    snapshotDate: '2026-12-20',
    ...readMeetingTimesInput(dir),
    regionHistory: null,
    generatedAt: 'x',
  }).meetingTimes.districts['61']!
}

describe('meeting-times: a meeting place, may also meet online (#3458)', () => {
  it('publishes a separate count and cells and keeps inPerson', () => {
    const district = run({ namesMeetingPlace: true })
    expect(district.inPerson).toBe(0)
    expect(district.modes['in-person'].modeNotStated).toBe(1)
    expect(district.placeMaybeOnline).toMatchObject({
      clubs: 1,
      modeNotStated: 1,
    })
    expect(district.placeMaybeOnline?.counts[0]?.[19]).toBe(1)
  })

  it.each([
    { namesMeetingPlace: false },
    { namesMeetingPlace: true, allowsVirtualAttendance: false },
  ])('counts nothing for %j', extra => {
    expect(run(extra)).not.toHaveProperty('placeMaybeOnline')
  })

  it('writes what it wrote before for a file without the field', () => {
    expect(run({})).not.toHaveProperty('placeMaybeOnline')
  })
})
