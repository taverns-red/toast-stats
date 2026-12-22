import { describe, expect, it } from 'vitest'

import { createCLI } from '../cli.js'

/** #3619 — the education-comparison workflow runs this command. */
describe('CLI: collect-education-comparison command', () => {
  const command = createCLI().commands.find(
    c => c.name() === 'collect-education-comparison'
  )

  it('is registered, with a required program year', () => {
    expect(command).toBeDefined()
    const opt = command!.options.find(o => o.long === '--program-year')
    expect(opt?.mandatory).toBe(true)
  })

  it('defaults to the daily collector’s request spacing and cannot re-fetch', () => {
    const rate = command!.options.find(o => o.long === '--rate-ms')
    expect(rate?.defaultValue).toBe(1100)
    expect(command!.options.map(o => o.long)).not.toContain('--force')
  })
})
