/**
 * exportDistrictAnalytics' first line names the district once, in the
 * site's spelling, and never as "District Analytics" (#3136).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { exportDistrictAnalytics } from '../csvExport'
import { fetchCdnDistrictSnapshot } from '../../services/cdn'
import { toSnapshotDate } from '../../types/snapshotDate'

vi.mock('../../services/cdn', () => ({
  fetchLatestSnapshotDate: vi.fn(async () => '2026-06-30'),
  fetchCdnDistrictSnapshot: vi.fn(),
}))

describe('exportDistrictAnalytics title line', () => {
  let captured: string | null = null
  let originalBlob: typeof Blob
  let originalCreate: typeof URL.createObjectURL
  let originalRevoke: typeof URL.revokeObjectURL

  beforeEach(() => {
    captured = null
    originalCreate = URL.createObjectURL
    originalRevoke = URL.revokeObjectURL
    URL.createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.revokeObjectURL = vi.fn()
    const realCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tagName: string) =>
      tagName === 'a'
        ? ({
            setAttribute: vi.fn(),
            click: vi.fn(),
            style: {},
          } as unknown as HTMLAnchorElement)
        : realCreate(tagName)
    )
    vi.spyOn(document.body, 'appendChild').mockImplementation(
      () => null as unknown as HTMLElement
    )
    vi.spyOn(document.body, 'removeChild').mockImplementation(
      () => null as unknown as HTMLElement
    )
    originalBlob = globalThis.Blob
    globalThis.Blob = class MockBlob {
      constructor(
        parts?: ConstructorParameters<typeof Blob>[0],
        options?: ConstructorParameters<typeof Blob>[1]
      ) {
        if (parts && parts.length > 0) captured = parts[0] as string
        return new originalBlob(parts, options)
      }
    } as typeof Blob
  })

  afterEach(() => {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    globalThis.Blob = originalBlob
    vi.restoreAllMocks()
  })

  async function firstLine(districtName: string): Promise<string> {
    vi.mocked(fetchCdnDistrictSnapshot).mockResolvedValue({
      districtId: '09',
      districtName,
      clubPerformance: [],
      metadata: { sourceCsvDate: '2026-06-30' },
    })
    await exportDistrictAnalytics('09', toSnapshotDate('2026-06-30'))
    expect(captured).not.toBeNull()
    // The download starts with a UTF-8 BOM (#3572); the title is what follows.
    return captured!.replace(String.fromCharCode(0xfeff), '').split('\n')[0]!
  }

  it('names a padded district once, as "District 9"', async () => {
    expect(await firstLine('District 09')).toBe('District 9 - Analytics')
  })

  it('does not run the "Analytics" fallback through the formatter', async () => {
    expect(await firstLine('')).toBe('District 9 - Analytics')
  })
})
