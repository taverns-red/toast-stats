import { describe, expect, it } from 'vitest'

import { MeetingScheduleEntrySchema } from '../index.js'

/**
 * #2627: the additive meetingSchedule[] fields (ADR 0019). Every one is
 * optional, so an entry written before them still validates.
 */
describe('MeetingScheduleEntrySchema (#2627) — additive fields', () => {
  it('still accepts an entry written before the new fields', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Wednesday',
        cadence: 'monthly',
        weeksOfMonth: [1, 3],
        startTime: '19:30',
        mode: 'in-person',
      }).success
    ).toBe(true)
  })

  it('says the last week with lastWeek; weeksOfMonth stays numbers 1-5', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Thursday',
        cadence: 'monthly',
        lastWeek: true,
      }).success
    ).toBe(true)
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Thursday',
        cadence: 'monthly',
        weeksOfMonth: [2],
        lastWeek: true,
      }).success
    ).toBe(true)
    // A 2.90.1 reader validates weeksOfMonth as 1-5 only (ADR 0019).
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Thursday',
        weeksOfMonth: ['last'],
      }).success
    ).toBe(false)
  })

  it.each([['first'], [0], [6], [-1]])(
    'rejects %j as a week of the month',
    week => {
      expect(
        MeetingScheduleEntrySchema.safeParse({
          day: 'Thursday',
          weeksOfMonth: [week],
        }).success
      ).toBe(false)
    }
  )

  it('accepts restricted and uncertain flags, and rejects non-booleans', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Tuesday',
        restricted: true,
        uncertain: true,
      }).success
    ).toBe(true)
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Tuesday',
        restricted: 'yes',
      }).success
    ).toBe(false)
  })

  it('accepts the months a club meets and an exceptHolidays flag', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Thursday',
        months: [1, 2, 3, 4, 5, 9, 10, 11, 12],
        exceptHolidays: true,
      }).success
    ).toBe(true)
  })

  it('never says exceptHolidays: false', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Thursday',
        exceptHolidays: false,
      }).success
    ).toBe(false)
  })

  it.each([[[0]], [[13]], [[1.5]], [['September']], [[9, 1]], [[3, 3]]])(
    'rejects %j as months',
    months => {
      expect(
        MeetingScheduleEntrySchema.safeParse({ day: 'Thursday', months })
          .success
      ).toBe(false)
    }
  )

  it('stays strict about unknown keys', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({ day: 'Tuesday', guests: 'no' })
        .success
    ).toBe(false)
  })
})

/** #3458: the additive fields for the shared club-format rule (ADR 0019). */
describe('MeetingScheduleEntrySchema (#3458) — additive fields', () => {
  it('accepts weeksFromEnd and label', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Tuesday',
        lastWeek: true,
        weeksFromEnd: [-2, -1],
        label: 'Online in summer',
      }).success
    ).toBe(true)
  })

  it.each([[[1]], [[0]], [[-6]]])('rejects %j as weeksFromEnd', weeks => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Tuesday',
        weeksFromEnd: weeks,
      }).success
    ).toBe(false)
  })

  it('rejects free text as a label', () => {
    expect(
      MeetingScheduleEntrySchema.safeParse({
        day: 'Tuesday',
        label: 'Ask Sam for the link',
      }).success
    ).toBe(false)
  })
})
