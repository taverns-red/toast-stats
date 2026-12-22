/**
 * #3593: the gate and the post-restore census read the switch, not a copy of
 * it. The real value is null today, so a stand-in date shows both read it.
 */

import { describe, it, expect, vi } from 'vitest'
import { DEPS } from '../../restore-census.js'
import { currentGate } from '../streetRewrite.js'

vi.mock('../streetRewriteSwitch.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  POST_RESTORE_CHECK_SINCE: '2031-05-06',
}))

describe('scripts/restore-census.ts defaults (#3593)', () => {
  it('takes the go-live date from POST_RESTORE_CHECK_SINCE', () => {
    expect(DEPS.since).toBe('2031-05-06')
  })

  it('gates a prod write on the same date', () => {
    expect(currentGate().checkSince).toBe('2031-05-06')
  })
})
