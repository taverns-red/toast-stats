/**
 * #3080: ADR 0025 in taverns-red/ops counts a drill that hasn't passed in
 * 95 days as failed. Before the first pass, the clock starts when the drill
 * was built, so the monitor doesn't alert before the grants are applied.
 */

import { describe, it, expect } from 'vitest'
import {
  DRILL_STALE_DAYS,
  DRILL_TRACKING_SINCE,
  drillStaleness,
} from '../restoreDrillStaleness.js'

const day = 86_400_000

describe('drillStaleness (#3080)', () => {
  it('uses 95 days', () => {
    expect(DRILL_STALE_DAYS).toBe(95)
  })

  it('is fresh within 95 days of the last pass', () => {
    const r = drillStaleness({
      lastPassAt: '2027-01-15T16:00:00Z',
      now: new Date(Date.parse('2027-01-15T16:00:00Z') + 95 * day),
    })
    expect(r).toMatchObject({
      stale: false,
      ageDays: 95,
      reference: 'last-pass',
    })
  })

  it('is stale after 95 days', () => {
    const r = drillStaleness({
      lastPassAt: '2027-01-15T16:00:00Z',
      now: new Date(Date.parse('2027-01-15T16:00:00Z') + 96 * day),
    })
    expect(r.stale).toBe(true)
    expect(r.ageDays).toBe(96)
    expect(r.title).toMatch(/restore drill/i)
    expect(r.body).toMatch(/96 days/)
    expect(r.body).toMatch(/#3080/)
  })

  it('counts from the tracking start when no drill has passed', () => {
    const since = Date.parse(DRILL_TRACKING_SINCE)
    expect(
      drillStaleness({ lastPassAt: null, now: new Date(since + 10 * day) })
    ).toMatchObject({ stale: false, reference: 'tracking-start' })
    const late = drillStaleness({
      lastPassAt: null,
      now: new Date(since + 100 * day),
    })
    expect(late).toMatchObject({ stale: true, reference: 'tracking-start' })
    expect(late.body).toMatch(/no drill has passed/i)
  })

  it('treats an unreadable timestamp as no pass', () => {
    const since = Date.parse(DRILL_TRACKING_SINCE)
    expect(
      drillStaleness({ lastPassAt: 'garbage', now: new Date(since + day) })
    ).toMatchObject({ reference: 'tracking-start' })
  })
})
