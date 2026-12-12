import { describe, it, expect } from 'vitest'
import { missingPostCloseFiles } from '../smokeFixturePostClose'

const rankings = (d: string) => `snapshots/${d}/all-districts-rankings.json`

// 2026-03-31 closed 2026-04-07; the window is 04-08 and 04-09.
const march = { date: '2026-03-31', closeDate: '2026-04-07' }

describe('missingPostCloseFiles (#3561)', () => {
  it('fails, naming the path, when a daily inside the window is not in the manifest', () => {
    const missing = missingPostCloseFiles(
      [march],
      ['2026-03-31', '2026-04-08', '2026-04-10'],
      new Set([rankings('2026-03-31')])
    )
    expect(missing).toEqual([rankings('2026-04-08')])
  })

  it('passes when the daily is outside the window', () => {
    expect(
      missingPostCloseFiles(
        [march],
        ['2026-03-31', '2026-04-10'],
        new Set([rankings('2026-03-31')])
      )
    ).toEqual([])
  })

  it('passes when the manifest lists the post-close file', () => {
    expect(
      missingPostCloseFiles(
        [march],
        ['2026-03-31', '2026-04-08'],
        new Set([rankings('2026-03-31'), rankings('2026-04-08')])
      )
    ).toEqual([])
  })

  it('names each checkpoint that lacks its file', () => {
    const sept = { date: '2025-09-30', closeDate: '2025-10-10' }
    expect(
      missingPostCloseFiles(
        [sept, march],
        ['2025-09-30', '2025-10-11', '2026-03-31', '2026-04-08'],
        new Set()
      )
    ).toEqual([rankings('2025-10-11'), rankings('2026-04-08')])
  })
})
