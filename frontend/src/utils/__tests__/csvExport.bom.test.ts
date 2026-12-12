/**
 * #3572: Excel on Windows reads a CSV with no byte-order mark as the local
 * code page, so en dashes and accented club names turn to garbage. The
 * download must start with a UTF-8 BOM. The BOM belongs to the file, not to
 * `arrayToCSV`, whose string other callers use as text.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { arrayToCSV, downloadCSV } from '../csvExport'

const readBytes = (blob: Blob): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })

describe('downloadCSV UTF-8 BOM (#3572)', () => {
  let originalCreate: typeof URL.createObjectURL
  let originalRevoke: typeof URL.revokeObjectURL
  let createObjectURL: ReturnType<typeof vi.fn>

  beforeEach(() => {
    originalCreate = URL.createObjectURL
    originalRevoke = URL.revokeObjectURL
    createObjectURL = vi.fn(() => 'blob:mock-url')
    URL.createObjectURL =
      createObjectURL as unknown as typeof URL.createObjectURL
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })

  afterEach(() => {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    vi.restoreAllMocks()
  })

  it('writes EF BB BF first, then the UTF-8 content', async () => {
    downloadCSV('Jun–Aug,Café', 'test.csv')

    const blob = createObjectURL.mock.calls[0]![0] as Blob
    const bytes = await readBytes(blob)

    expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
    expect(new TextDecoder().decode(bytes.slice(3))).toBe('Jun–Aug,Café')
  })

  it('leaves arrayToCSV output without a BOM', () => {
    expect(arrayToCSV([['Jun–Aug']]).charCodeAt(0)).not.toBe(0xfeff)
  })
})
