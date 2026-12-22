import { describe, expect, it } from 'vitest'
import {
  monthDates,
  monthIndex,
  monthlyValues,
  parseClubNumber,
} from '../clubMonthSeries'

describe('monthIndex', () => {
  it('counts from July', () => {
    expect(monthIndex('2026-07-31')).toBe(0)
    expect(monthIndex('2026-12-20')).toBe(5)
    expect(monthIndex('2027-06-30')).toBe(11)
  })
})

describe('monthlyValues', () => {
  it('takes each month’s last point in the program year, gaps as null', () => {
    expect(
      monthlyValues(
        [
          { date: '2025-06-30', value: 9 },
          { date: '2025-07-31', value: 12 },
          { date: '2025-09-15', value: 13 },
          { date: '2025-09-30', value: 14 },
          { date: '2026-07-31', value: 20 },
        ],
        2025
      )
    ).toEqual([12, null, 14, ...Array(9).fill(null)])
  })

  it('stops at the date being viewed', () => {
    const points = [
      { date: '2026-07-31', value: 1 },
      { date: '2026-08-31', value: 2 },
    ]
    expect(monthlyValues(points, 2026, '2026-07-31')[1]).toBeNull()
  })
})

describe('monthDates', () => {
  it('names one snapshot a month', () => {
    expect(
      monthDates(
        ['2026-07-30', '2026-07-31', '2026-08-12', '2027-07-31'],
        2026,
        '2026-12-20'
      )
    ).toEqual(['2026-07-31', '2026-08-12'])
  })
})

describe('parseClubNumber', () => {
  it('accepts digits only', () => {
    expect(parseClubNumber('7634790')).toBe('7634790')
    expect(parseClubNumber('00009472')).toBe('00009472')
  })

  it.each([
    null,
    '',
    '0',
    'abc',
    '12a',
    '-5',
    '1.5',
    '<b>1</b>',
    '1'.repeat(11),
  ])('rejects %s', raw => {
    expect(parseClubNumber(raw)).toBeNull()
  })
})
