/* The composition counts confirmed Distinguished clubs only, so its tiers add
   up to the Distinguished card's headline. Provisional clubs are "Not yet". */
import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { DistrictOverview } from '../DistrictOverview'
import { snap } from '../../test-utils/snapshotDate'

const analytics = vi.hoisted(() => ({ current: {} as object }))

vi.mock('../../hooks/useDistrictAnalytics', () => ({
  useDistrictAnalytics: () => ({
    data: analytics.current,
    isLoading: false,
    error: null,
  }),
}))
vi.mock('../../hooks/useDistrictRanking', () => ({
  useDistrictRanking: () => ({ ranking: undefined }),
}))
vi.mock('../PaymentComposition', () => ({ default: () => null }))

afterEach(() => cleanup())

const base = {
  allClubs: Array.from({ length: 20 }, (_, i) => ({ clubId: String(i) })),
  totalMembership: 400,
  // Qualifying today: confirmed and provisional together.
  distinguishedClubs: {
    smedley: 0,
    presidents: 1,
    select: 2,
    distinguished: 3,
    total: 6,
  },
}

const tier = (confirmed: number, provisional: number) => ({
  confirmed,
  provisional,
})

function renderOverview(
  data: object,
  distinguished?: {
    current: number
    basis?: 'confirmed' | 'qualifying-today'
  }
) {
  analytics.current = data
  return render(
    <MemoryRouter>
      <DistrictOverview
        districtId="61"
        programYear="2026-2027"
        selectedDate={snap('2026-11-30')}
        distinguished={distinguished}
      />
    </MemoryRouter>
  )
}

const panel = () => screen.getByTestId('distinguished-composition')

describe('District composition counts confirmed clubs only', () => {
  it('uses the confirmed tiers and leaves provisional clubs in Not yet', () => {
    renderOverview({
      ...base,
      distinguishedCounts: {
        confirmed: 1,
        provisional: 5,
        byTier: {
          smedley: tier(0, 0),
          presidents: tier(0, 1),
          select: tier(1, 1),
          distinguished: tier(0, 3),
        },
      },
    })
    expect(panel()).toHaveTextContent('1 of 20 clubs (5%)')
    expect(panel()).toHaveTextContent('Select · 1')
    expect(panel()).toHaveTextContent("President's · 0")
    expect(panel()).toHaveTextContent('Distinguished · 0')
    expect(panel()).toHaveTextContent('Not yet · 19')
    expect(panel()).toHaveTextContent('Confirmed Distinguished clubs only.')
    expect(panel()).not.toHaveTextContent(/qualifying today/i)
    expect(screen.getByRole('img')).toHaveAccessibleName(/^Confirmed/)
  })

  it('shows one confirmed segment when the file has no levels and the counts differ', () => {
    renderOverview(base, { current: 2, basis: 'confirmed' })
    expect(panel()).toHaveTextContent('2 of 20 clubs (10%)')
    expect(panel()).toHaveTextContent('Distinguished, any level · 2')
    expect(panel()).toHaveTextContent('Not yet · 18')
    expect(panel()).not.toHaveTextContent('Select ·')
  })

  it('keeps the tiers when the file has no levels and nothing is provisional', () => {
    renderOverview(base, { current: 6, basis: 'confirmed' })
    expect(panel()).toHaveTextContent('6 of 20 clubs (30%)')
    expect(panel()).toHaveTextContent('Select · 2')
  })

  it('says so when no confirmed count exists', () => {
    renderOverview(base, { current: 6, basis: 'qualifying-today' })
    expect(panel()).toHaveTextContent(
      'No confirmed count is available for this date.'
    )
    expect(screen.queryByRole('img')).toBeNull()
  })

  it('draws nothing provisional while the confirmed count is loading', () => {
    renderOverview(base)
    // Only the invisible placeholder that holds the panel's height.
    expect(screen.getByRole('img').closest('[inert]')).not.toBeNull()
    expect(screen.queryByText(/6 of 20/)).toBeNull()
  })
})
