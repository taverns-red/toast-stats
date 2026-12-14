// Same case list as Red District (taverns-red/red-district#2773, PR #2802):
// lib/clubs/meeting-place.test.ts and lib/clubs/fixtures/meeting-place-cases.json.
// DRAFT case file: swapped for a byte-for-byte copy once #2802 merges (#3505).
/**
 * Red tests for the meeting-place street rule (#3505). A club's meeting place
 * is its Find a Club `Address.Street`, published only when it looks like an
 * address and cut at the first contact word, colon or bracket. The free-text
 * `Location` is never published. Never edit a case to make a test pass.
 * Case data is synthetic.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { meetingPlaceStreet } from '../meetingPlaceStreet.js'
import { normaliseTiClub, type TiClub } from '../FindAClubService.js'

interface Case {
  id: string
  lang: 'en' | 'fr'
  street: string | null
  location?: string
  expected: string | null
}

const here = dirname(fileURLToPath(import.meta.url))
const cases: Case[] = JSON.parse(
  readFileSync(join(here, 'fixtures', 'meeting-place-cases.json'), 'utf8')
)

function tiClub(c: Case): TiClub {
  return {
    Identification: { Id: { Value: '00000001' }, Name: 'Fixture Club' },
    MeetingDay: 'Tuesday',
    MeetingTime: '7:00 PM',
    Location: c.location,
    Address: { Street: c.street, City: 'Ottawa' },
  } as TiClub
}

describe('meetingPlaceStreet: the shared case list', () => {
  it('covers English and French', () => {
    expect(cases.some(c => c.lang === 'en')).toBe(true)
    expect(cases.some(c => c.lang === 'fr')).toBe(true)
  })

  it.each(cases.map(c => [c.id, c] as const))('%s', (_id, c) => {
    expect(meetingPlaceStreet(c.street)).toBe(c.expected)
  })
})

describe('published club record (normaliseTiClub)', () => {
  it('never carries Location text (guard, passes today since #3460)', () => {
    for (const c of cases.filter(x => x.location)) {
      const out = JSON.stringify(normaliseTiClub(tiClub(c)))
      expect(out).not.toContain(c.location as string)
    }
  })

  it.each(cases.map(c => [c.id, c] as const))(
    'publishes address.street per the rule: %s',
    (_id, c) => {
      const out = normaliseTiClub(tiClub(c))
      expect(out?.address?.street ?? null).toBe(c.expected)
    }
  )
})
