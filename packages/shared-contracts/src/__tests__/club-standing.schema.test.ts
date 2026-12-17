import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ZodType } from 'zod'

import {
  CLUB_STANDING_FORMAT,
  CLUB_STANDING_SCHEMA_VERSION,
  ClubStandingReaderSchema,
  ClubStandingSchema,
} from '../index.js'
import { CLUB_STANDING } from './__fixtures__/reader-payloads.js'

/**
 * #3595: the club-standing file is read by tools we do not control (Free
 * Toast Host pulls it weekly). Its contract is additive only: a published
 * field is never removed, renamed or retyped, and `schemaVersion` goes up
 * with every addition.
 */

interface Def {
  type: string
  shape?: Record<string, ZodType>
  element?: ZodType
  valueType?: ZodType
  innerType?: ZodType
  values?: unknown[]
  entries?: Record<string, unknown>
}

const defOf = (schema: ZodType): Def =>
  (schema as unknown as { _zod: { def: Def } })._zod.def

/** Every path in a schema and its type: `clubs.*.clubName` -> `string`. */
function shapeOf(
  schema: ZodType,
  path = '',
  out: Record<string, string> = {}
): Record<string, string> {
  const def = defOf(schema)
  const here = path === '' ? '<root>' : path
  switch (def.type) {
    case 'object':
      out[here] = 'object'
      for (const [key, child] of Object.entries(def.shape ?? {})) {
        shapeOf(child, path === '' ? key : `${path}.${key}`, out)
      }
      return out
    case 'record':
      out[here] = 'record'
      shapeOf(def.valueType!, `${path}.*`, out)
      return out
    case 'array':
      out[here] = 'array'
      shapeOf(def.element!, `${path}[]`, out)
      return out
    case 'nullable': {
      const inner = shapeOf(def.innerType!, path, {})
      for (const [k, v] of Object.entries(inner)) {
        out[k] = k === here ? `${v}|null` : v
      }
      return out
    }
    case 'optional': {
      const inner = shapeOf(def.innerType!, path, {})
      for (const [k, v] of Object.entries(inner)) {
        out[k] = k === here ? `${v}|undefined` : v
      }
      return out
    }
    case 'literal':
      out[here] = `literal:${JSON.stringify(def.values)}`
      return out
    case 'enum':
      out[here] = `enum:${Object.keys(def.entries ?? {}).join(',')}`
      return out
    default:
      out[here] = def.type
      return out
  }
}

/**
 * Paths a later version added to an earlier one that readers must have
 * been able to skip: the topmost added path of each branch, when it is not
 * optional. A child of an added object rides on its parent being optional.
 */
function requiredAdditions(
  earlier: Record<string, string>,
  later: Record<string, string>
): string[] {
  const added = Object.keys(later).filter(p => !(p in earlier))
  return added.filter(
    p =>
      !added.some(
        q => q !== p && p.startsWith(q) && '.['.includes(p[q.length]!)
      ) && !later[p]!.endsWith('|undefined')
  )
}

interface Baseline {
  versions: Record<string, Record<string, string>>
}

const baseline = JSON.parse(
  readFileSync(
    new URL('./__fixtures__/club-standing-contract.json', import.meta.url),
    'utf-8'
  )
) as Baseline

describe('ClubStandingSchema (#3595)', () => {
  it('accepts the published shape', () => {
    expect(ClubStandingSchema.safeParse(CLUB_STANDING).error?.issues).toBe(
      undefined
    )
    expect(CLUB_STANDING._format).toEqual(CLUB_STANDING_FORMAT)
    expect(CLUB_STANDING.schemaVersion).toBe(CLUB_STANDING_SCHEMA_VERSION)
  })

  it('refuses a field it does not list, at the top and on a club', () => {
    const top = { ...CLUB_STANDING, extra: 1 }
    expect(ClubStandingSchema.safeParse(top).success).toBe(false)
    const club = structuredClone(CLUB_STANDING) as typeof CLUB_STANDING & {
      clubs: Record<string, Record<string, unknown>>
    }
    club.clubs['3045']!['address'] = '1 Main St'
    expect(ClubStandingSchema.safeParse(club).success).toBe(false)
  })

  it('refuses a rank place below 1', () => {
    const bad = structuredClone(CLUB_STANDING)
    bad.clubs['3045'].standing.members.area = { rank: 0, of: 6, tied: false }
    expect(ClubStandingSchema.safeParse(bad).success).toBe(false)
  })

  it('the reader drops an added field instead of failing', () => {
    const newer = structuredClone(CLUB_STANDING) as Record<string, unknown>
    newer['addedLater'] = true
    const parsed = ClubStandingReaderSchema.safeParse(newer)
    expect(parsed.success).toBe(true)
    expect(parsed.data).not.toHaveProperty('addedLater')
  })
})

describe('the club-standing contract only grows (#3595)', () => {
  const current = shapeOf(ClubStandingSchema)
  const versions = Object.keys(baseline.versions)
    .map(Number)
    .sort((a, b) => a - b)

  it('records the current schemaVersion, with exactly the current shape', () => {
    // Adding a field changes the shape: bump CLUB_STANDING_SCHEMA_VERSION and
    // add the new version to __fixtures__/club-standing-contract.json.
    expect(versions.at(-1)).toBe(CLUB_STANDING_SCHEMA_VERSION)
    expect(baseline.versions[String(CLUB_STANDING_SCHEMA_VERSION)]).toEqual(
      current
    )
  })

  it.each(versions)(
    'version %i: every published field is still there, with the same type',
    version => {
      const published = baseline.versions[String(version)]!
      const missing = Object.keys(published).filter(p => !(p in current))
      const retyped = Object.keys(published).filter(
        p => p in current && current[p] !== published[p]
      )
      expect({ missing, retyped }).toEqual({ missing: [], retyped: [] })
    }
  )
})

describe('older club-standing files stay readable (#3595)', () => {
  // Files at older dates are still served after the schema grows, so the
  // current reader must parse every version's file, not just the newest.
  const v1 = JSON.parse(
    readFileSync(
      new URL('./__fixtures__/club-standing-v1.json', import.meta.url),
      'utf-8'
    )
  ) as unknown

  it('the current reader parses the pinned version 1 file', () => {
    const parsed = ClubStandingReaderSchema.safeParse(v1)
    expect(parsed.error?.issues).toBeUndefined()
  })

  it.each(Object.keys(baseline.versions).filter(v => v !== '1'))(
    'version %s: a field added after version 1 is optional',
    version => {
      expect(
        requiredAdditions(baseline.versions['1']!, baseline.versions[version]!)
      ).toEqual([])
    }
  )

  it('flags an added field that is required, but not one inside an optional object', () => {
    const v1 = { '<root>': 'object', a: 'string' }
    expect(
      requiredAdditions(v1, { ...v1, b: 'string', c: 'number|undefined' })
    ).toEqual(['b'])
    expect(
      requiredAdditions(v1, {
        ...v1,
        d: 'object|undefined',
        'd.e': 'string',
      })
    ).toEqual([])
    expect(
      requiredAdditions(v1, { ...v1, f: 'object', 'f.g': 'string' })
    ).toEqual(['f'])
  })
})

describe('the club-standing file lists no person or place field (#3593, #3595)', () => {
  const ALLOWED = [
    '<root>',
    '_format',
    '_format.version',
    '_format.type',
    'schemaVersion',
    'date',
    'generatedAt',
    'clubs',
  ]

  it('names only the allowlisted keys', () => {
    const club = Object.keys(shapeOf(ClubStandingSchema))
      .filter(p => p.startsWith('clubs.*.'))
      .map(p => p.slice('clubs.*.'.length))
      .sort()
    const measure = (m: string) => [
      `standing.${m}`,
      `standing.${m}.value`,
      `standing.${m}.area`,
      `standing.${m}.area.rank`,
      `standing.${m}.area.of`,
      `standing.${m}.area.tied`,
      `standing.${m}.division`,
      `standing.${m}.division.rank`,
      `standing.${m}.division.of`,
      `standing.${m}.division.tied`,
      `standing.${m}.district`,
      `standing.${m}.district.rank`,
      `standing.${m}.district.of`,
      `standing.${m}.district.tied`,
      `standing.${m}.worldwide`,
      `standing.${m}.worldwide.label`,
      `standing.${m}.worldwide.topPercent`,
      `standing.${m}.worldwide.aheadPercent`,
      `standing.${m}.worldwide.samePercent`,
      `standing.${m}.worldwide.clubsWithFigure`,
    ]
    expect(club).toEqual(
      [
        'clubNumber',
        'clubName',
        'districtId',
        'divisionId',
        'divisionLabel',
        'areaId',
        'areaLabel',
        'standing',
        ...['membershipKept', 'netGrowth', 'levelAwards', 'members'].flatMap(
          measure
        ),
      ].sort()
    )
    const top = Object.keys(shapeOf(ClubStandingSchema)).filter(
      p => !p.startsWith('clubs.*.')
    )
    expect(top.sort()).toEqual([...ALLOWED, 'clubs.*'].sort())
  })
})
