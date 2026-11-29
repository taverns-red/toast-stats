/* The year in progress is ranked at its newest point, which can differ
   from the cards when a reader picks an earlier date (#3288). The row says
   "latest" so the two don't read as a contradiction. */

import { describe, it, expect, afterEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import MultiYearComparisonTable from '../MultiYearComparisonTable'
import type { YearlyRankingSummary } from '../../hooks/useGlobalRankings'

const year = (
  programYear: string,
  isPartialYear: boolean
): YearlyRankingSummary => ({
  programYear,
  overallRank: 5,
  clubsRank: 5,
  paymentsRank: 5,
  distinguishedRank: 5,
  totalDistricts: 94,
  isPartialYear,
  yearOverYearChange: null,
})

describe('MultiYearComparisonTable year in progress (#3288)', () => {
  afterEach(() => cleanup())

  it('labels the year in progress "latest" in the table and on the phone card', () => {
    render(
      <MultiYearComparisonTable
        yearlyRankings={[year('2026-2027', true), year('2025-2026', false)]}
        isLoading={false}
      />
    )

    expect(screen.getAllByText('latest')).toHaveLength(2)
  })

  it('leaves an ended year unlabelled', () => {
    render(
      <MultiYearComparisonTable
        yearlyRankings={[year('2025-2026', false)]}
        isLoading={false}
      />
    )

    expect(screen.queryByText('latest')).not.toBeInTheDocument()
  })
})
