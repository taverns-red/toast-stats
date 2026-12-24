/** The correction changes published values and never the shape (#3650). */

import { describe, expect, it } from 'vitest'
import { Drift, patchDependent } from '../distinguishedPatch.js'

const patch = (published: unknown, before: unknown, after: unknown) =>
  patchDependent(published, before, after, { at: 'x' })

describe('patchDependent (#3650)', () => {
  it('refuses a change that would add a field', () => {
    expect(() => patch({ a: 1 }, { a: 1 }, { a: 1, b: 2 })).toThrow(Drift)
  })

  it('leaves out a field an older file never had', () => {
    expect(patch({ a: 1 }, { a: 1, b: 0 }, { a: 2, b: 5 })).toEqual({ a: 2 })
  })
})
