import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PIPELINE_START_LOCAL,
  PIPELINE_START_TEXT,
  PIPELINE_START_UTC,
} from '../pipelineSchedule'

const page = (name: string) =>
  readFileSync(resolve(__dirname, '../../pages', name), 'utf8')

describe('pipeline schedule copy (#3463)', () => {
  it('pins the stated time', () => {
    expect(PIPELINE_START_LOCAL).toBe('5:00 a.m. Eastern time')
    expect(PIPELINE_START_UTC).toBe('10:00 UTC in winter, 09:00 UTC in summer')
    expect(PIPELINE_START_TEXT).toContain(PIPELINE_START_LOCAL)
    expect(PIPELINE_START_TEXT).toContain(PIPELINE_START_UTC)
  })

  it.each(['MethodologyPage.tsx', 'McpPage.tsx'])(
    '%s reads the shared constant and states no other time',
    name => {
      const src = page(name)
      expect(src).toContain('PIPELINE_START_TEXT')
      expect(src).not.toMatch(/\b08:00\b/)
      expect(src).not.toMatch(/\b11:00\b/)
      expect(src).not.toMatch(/backup run/i)
    }
  )
})
