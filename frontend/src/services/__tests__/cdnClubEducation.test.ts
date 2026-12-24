/**
 * The awards reads (#3619): null is a file we don't have or can't read, and a
 * failed request throws so the page can offer a retry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchCdnClubEducation, fetchCdnDistrictReportsOrThrow } from '../cdn'
import { toSnapshotDate } from '../../types/snapshotDate'

const reads = {
  'the club education file': () => fetchCdnClubEducation('2025-2026', '61'),
  'the district reports': () =>
    fetchCdnDistrictReportsOrThrow(toSnapshotDate('2026-12-20')!, '61'),
}

afterEach(() => vi.unstubAllGlobals())

const reply = (body: string, status: number) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body, { status }))
  )

describe.each(Object.entries(reads))('%s', (_name, read) => {
  it.each([
    ['a 404', '', 404],
    ['a 403', '', 403],
    ['a body that is not JSON', '<html>', 200],
    ['a body of another shape', '{}', 200],
  ])('is null for %s', async (_case, body, status) => {
    reply(body, status)
    await expect(read()).resolves.toBeNull()
  })

  it.each([500, 503])('throws on a %i', async status => {
    reply('', status)
    await expect(read()).rejects.toThrow(String(status))
  })

  it('throws on a network error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      })
    )
    await expect(read()).rejects.toThrow('Failed to fetch')
  })
})
