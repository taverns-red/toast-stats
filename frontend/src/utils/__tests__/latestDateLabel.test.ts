import { describe, it, expect } from 'vitest'
import { latestDateLabel } from '../latestDateLabel'

describe('latestDateLabel (#3288)', () => {
  it('names the current year’s newest date as the latest', () => {
    expect(latestDateLabel('2026-11-27')).toBe('Nov 27, 2026 · latest')
  })

  it('names an ended year’s last date as its year end', () => {
    expect(latestDateLabel('2025-06-30', { yearEnded: true })).toBe(
      'Jun 30, 2025 · year end'
    )
  })

  it('falls back to "Latest in PY" with no date', () => {
    expect(latestDateLabel(undefined)).toBe('Latest in PY')
    expect(latestDateLabel(undefined, { yearEnded: true })).toBe('Latest in PY')
  })
})
