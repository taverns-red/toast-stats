/**
 * #3460: read-only census of published club `location` text. Stub: the
 * tests in __tests__/locationCensus.test.ts come first.
 */

export type Scope = 'targeted' | 'all'

export interface KeyCounts {
  location: number
  locationNonEmpty: number
  street: number
  streetNonEmpty: number
  streetNoDigit: number
}

export interface CensusObject {
  name: string
  size: number
  read: () => Promise<Buffer>
}

export interface FamilyTotals extends KeyCounts {
  objects: number
  bytes: number
  objectsWithLocation: number
  objectsWithLocationNonEmpty: number
  bytesWithLocationNonEmpty: number
  objectsWithStreet: number
  firstDateWithLocation: string | null
  lastDateWithLocation: string | null
  errors: number
}

export interface CensusSummary {
  bucket: string
  scope: Scope
  from: string | null
  to: string | null
  objectsInScope: number
  families: Record<string, FamilyTotals>
  errors: number
}

export interface CensusOptions {
  bucket: string
  scope: Scope
  from: string | null
  to: string | null
  concurrency: number
  log: (line: string) => void
}

export interface CensusResult {
  summary: CensusSummary
  markdown: string
  perDateCsv: string
  objectsCsv: string
}

export function familyOf(_name: string, _scope: Scope): string | null {
  throw new Error('not implemented (#3460)')
}

export function countKeys(_value: unknown): KeyCounts {
  throw new Error('not implemented (#3460)')
}

export async function runCensus(
  _objects: CensusObject[],
  _opts: CensusOptions
): Promise<CensusResult> {
  throw new Error('not implemented (#3460)')
}
