/**
 * #3593: the post-restore census takes its switch from the library. The real
 * value is null today, so a stand-in date shows the script reads it.
 */

import { describe, it, expect, vi } from 'vitest'
import { DEPS } from '../../restore-census.js'

vi.mock('../streetRewrite.js', async importOriginal => ({
  ...(await importOriginal<object>()),
  POST_RESTORE_CHECK_SINCE: '2026-12-01',
}))

describe('scripts/restore-census.ts defaults (#3593)', () => {
  it('takes the go-live date from POST_RESTORE_CHECK_SINCE', () => {
    expect(DEPS.since).toBe('2026-12-01')
  })
})
