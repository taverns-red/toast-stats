import { describe, it, expect } from 'vitest'
import { formatFreshnessLine } from '../contextBar'

// #3381 — the phone sheet's line follows the desktop pill (DataControlsBar):
// only the newest snapshot earns "Data fresh".
describe('formatFreshnessLine', () => {
  it('says "Data fresh" on the latest snapshot', () => {
    expect(
      formatFreshnessLine({
        asOfDate: undefined,
        snapshotDate: '2026-04-26',
        isLatest: true,
      })
    ).toBe('Data fresh · Apr 26, 2026')
  })

  it('says "Data as of" on a date that is not the latest', () => {
    expect(
      formatFreshnessLine({
        asOfDate: undefined,
        snapshotDate: '2026-03-15',
        isLatest: false,
      })
    ).toBe('Data as of · Mar 15, 2026')
  })

  it('lets the newest-snapshot flag override isLatest, as the pill does', () => {
    expect(
      formatFreshnessLine({
        asOfDate: undefined,
        snapshotDate: '2026-04-26',
        isLatest: false,
        isNewestSnapshot: true,
      })
    ).toBe('Data fresh · Apr 26, 2026')
    expect(
      formatFreshnessLine({
        asOfDate: undefined,
        snapshotDate: '2025-06-30',
        isLatest: true,
        isNewestSnapshot: false,
      })
    ).toBe('Data as of · Jun 30, 2025')
  })
})
