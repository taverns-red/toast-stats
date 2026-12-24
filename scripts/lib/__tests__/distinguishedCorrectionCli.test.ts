/**
 * The command writes nothing: the correction gets a dry run and a write that
 * refuses, whatever the connection could do.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { main } from '../../correct-distinguished.js'
import * as correction from '../distinguishedCorrection.js'
import {
  OLD_WORLD,
  publishedBucket,
  runPipeline,
} from './distinguishedCorrectionWorld.js'

vi.mock('../distinguishedCorrection.js', async original => {
  const actual = await original<typeof correction>()
  return {
    ...actual,
    runDistinguishedCorrection: vi.fn(actual.runDistinguishedCorrection),
  }
})

describe('correct-distinguished main (#3650)', () => {
  afterEach(() => {
    process.exitCode = undefined
    vi.restoreAllMocks()
  })

  it('plans a date and can write nothing', async () => {
    const bucket = publishedBucket(
      OLD_WORLD,
      await runPipeline(OLD_WORLD, false)
    )
    const before = bucket.dump()
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-3650-'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    try {
      await main(
        ['--out-dir', outDir, '--from', '2025-03-31', '--to', '2025-03-31'],
        () => ({
          bucket: bucket.bucket,
          list: bucket.list.bind(bucket),
          read: bucket.read.bind(bucket),
          write: bucket.write.bind(bucket),
        })
      )
      const report = JSON.parse(
        await fs.readFile(
          path.join(outDir, 'correct-distinguished.json'),
          'utf-8'
        )
      ) as { dates: Array<{ status: string }> }
      expect(report.dates.map(d => d.status)).toEqual(['planned'])
      expect(process.exitCode).toBeUndefined()

      const [io, opts] = vi.mocked(correction.runDistinguishedCorrection).mock
        .calls[0]!
      expect(opts.dryRun).toBe(true)
      const name = 'v1/rank-history/91.json'
      const [meta] = await bucket.list(name)
      await expect(
        Promise.resolve().then(() =>
          io.write(name, Buffer.from('x'), {} as never, meta!.generation)
        )
      ).rejects.toThrow(correction.WRITES_BLOCKED)
      expect(bucket.writes).toEqual([])
      expect(bucket.dump()).toEqual(before)
    } finally {
      await fs.rm(outDir, { recursive: true, force: true })
    }
  }, 60000)
})
