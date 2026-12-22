/**
 * #3593 — no club street is published. Clubs type Find a Club's Street as free
 * text, and some type a home address, so no rule decides which ones are safe.
 * Meeting-mode detection still reads it (FacMeetingSchedule.test.ts). All
 * values are synthetic.
 */
import { describe, it, expect } from 'vitest'
import { normaliseTiClub, type TiClub } from '../FindAClubService.js'
import { mergeFacIntoSnapshot } from '../FindAClubMerger.js'
import { carryForwardFac } from '../FindAClubCarryForward.js'
import type { DistrictSnapshot } from '../../types/findAClub.js'

const STREETS = [
  '123 Example St',
  '12-345 Example St, Apt 4',
  'PO Box 99',
  '(Jane Example)',
  "Jane Example's home",
]

const facClub = (Street: string): TiClub =>
  ({
    Identification: { Id: { Value: '00000001' }, Name: 'Fixture Club' },
    MeetingDay: 'Tuesday',
    MeetingTime: '7:00 PM',
    Address: { Street, City: 'Ottawa' },
  }) as TiClub

const perfRow = { 'Club Number': '00000001', 'Club Name': 'Fixture Club' }
const clubRow = { clubId: '00000001', clubName: 'Fixture Club' }
const snapshot = (address?: Record<string, string>): DistrictSnapshot =>
  ({
    districtId: '61',
    data: {
      clubPerformance: [{ ...perfRow, ...(address && { address }) }],
      clubs: [{ ...clubRow, ...(address && { address }) }],
    },
  }) as DistrictSnapshot

/** An enrichment as raw-fac files written before #3593 hold it. */
const olderFac = {
  Clubs: [
    {
      ...facClub(STREETS[0]!),
      clubId: '00000001',
      address: { street: STREETS[0]!, city: 'Ottawa' },
    },
  ],
}

describe('no club street is published (#3593)', () => {
  it.each(STREETS)('normaliseTiClub keeps the city, not %j', street => {
    expect(normaliseTiClub(facClub(street))?.address).toEqual({
      city: 'Ottawa',
    })
  })

  it('omits address when the street was all TI had', () => {
    const club = facClub(STREETS[0]!)
    club.Address = { Street: STREETS[0]! }
    expect(normaliseTiClub(club)).not.toHaveProperty('address')
  })

  it('a merge drops a street already on a snapshot row', () => {
    const { snapshot: out } = mergeFacIntoSnapshot(
      snapshot({ street: STREETS[0]!, city: 'Ottawa' }),
      { Clubs: [] }
    )
    expect(JSON.stringify(out)).not.toContain('street')
    expect(JSON.stringify(out)).toContain('Ottawa')
  })

  it('a merge of an older persisted FAC record publishes no street', () => {
    const { snapshot: out } = mergeFacIntoSnapshot(
      snapshot(),
      olderFac as Parameters<typeof mergeFacIntoSnapshot>[1]
    )
    expect(JSON.stringify(out)).not.toContain(STREETS[0])
  })

  it('a rebuild does not carry a street forward', () => {
    const out = carryForwardFac(
      snapshot(),
      snapshot({ street: STREETS[0]!, city: 'Ottawa' })
    ).snapshot
    expect(JSON.stringify(out)).not.toContain('street')
    expect(JSON.stringify(out)).toContain('Ottawa')
  })
})
