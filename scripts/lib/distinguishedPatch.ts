/**
 * Move a published value from what the old rankings gave to what the
 * corrected rankings give, touching nothing that did not depend on them.
 *
 * `before` and `after` are what the current code computes from the published
 * and the corrected rankings. Where they agree the published value stays,
 * whatever it is. Where they differ the published value must be one of the
 * two, or something else wrote it and the date is refused. No field is added,
 * and only a field named in `removable` is removed
 * (distinguishedCorrection.test.ts, "older published shapes" and "refuses a
 * derived value it cannot account for").
 */

import { isDeepStrictEqual } from 'node:util'

export class Drift extends Error {
  constructor(at: string) {
    super(`published value at ${at} is not what the rankings give`)
    this.name = 'Drift'
  }
}

type Record_ = Record<string, unknown>

const isRecord = (v: unknown): v is Record_ =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** As the value reads once written: no undefined members. */
const asWritten = (v: unknown): unknown =>
  v === undefined ? v : (JSON.parse(JSON.stringify(v)) as unknown)

function walk(
  published: unknown,
  before: unknown,
  after: unknown,
  removable: readonly string[],
  at: string
): unknown {
  if (isDeepStrictEqual(before, after)) return published
  if (isDeepStrictEqual(published, after)) return published
  if (isRecord(published) && isRecord(before) && isRecord(after)) {
    const out: Record_ = { ...published }
    for (const key of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      if (isDeepStrictEqual(before[key], after[key])) continue
      const here = `${at}.${key}`
      if (!(key in published)) {
        // An older shape without the field, or a field already removed.
        if (key in before || !(key in after)) continue
        throw new Drift(here)
      }
      if (!(key in after)) {
        if (!removable.includes(key)) throw new Drift(here)
        if (!isDeepStrictEqual(published[key], before[key]))
          throw new Drift(here)
        delete out[key]
        continue
      }
      out[key] = walk(published[key], before[key], after[key], removable, here)
    }
    return out
  }
  if (isDeepStrictEqual(published, before)) return after
  throw new Drift(at)
}

export function patchDependent<T>(
  published: T,
  before: unknown,
  after: unknown,
  opts: { at: string; removable?: readonly string[] }
): T {
  return walk(
    published,
    asWritten(before),
    asWritten(after),
    opts.removable ?? [],
    opts.at
  ) as T
}
