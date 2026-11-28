/**
 * The phone club list on the Division and Area pages sits under HealthLegend,
 * so every mark the list draws must be one the legend explains, and the other
 * way round (#3309). Marks are the health shapes (`svg[data-marker]`) and the
 * word "provisional".
 */
import type { ReactElement } from 'react'
import { describe, it, expect, afterEach } from 'vitest'
import { render as rtlRender, cleanup } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import '@testing-library/jest-dom'
import { ClubMiniList } from '../ClubMiniList'
import { HealthLegend } from '../dataTable/cells/HealthLegend'
import type { ClubTrend } from '../../hooks/useDistrictAnalytics'

afterEach(cleanup)

const render = (ui: ReactElement) =>
  rtlRender(<MemoryRouter>{ui}</MemoryRouter>)

const club = (
  id: string,
  currentStatus: ClubTrend['currentStatus'],
  extra: Partial<ClubTrend> = {}
): ClubTrend => ({
  clubId: id,
  clubName: `Club ${id}`,
  divisionId: 'A',
  divisionName: 'Division A',
  areaId: '01',
  areaName: 'Area 01',
  distinguishedLevel: 'NotDistinguished',
  currentStatus,
  riskFactors: [],
  membershipTrend: [{ date: '2026-03-15', count: 20 }],
  dcpGoalsTrend: [{ date: '2026-03-15', goalsAchieved: 5 }],
  ...extra,
})

const CLUBS: ClubTrend[] = [
  club('c1', 'intervention-required'),
  club('c2', 'vulnerable'),
  club('c3', 'thriving', {
    distinguishedLevel: 'Select',
    isProvisionallyDistinguished: true,
  }),
]

const markers = (root: Element) =>
  new Set(
    [...root.querySelectorAll('svg[data-marker]')].map(m =>
      m.getAttribute('data-marker')
    )
  )

describe('ClubMiniList marks match HealthLegend (#3309)', () => {
  it('draws the same health shapes as the legend, and no others', () => {
    const legend = render(<HealthLegend />).container
    const list = render(
      <ClubMiniList clubs={CLUBS} clubTo={c => `/club/${c.clubId}`} />
    ).container
    expect(markers(list)).toEqual(markers(legend))
    // No Unicode glyphs, which the legend never shows.
    expect(list.textContent).not.toMatch(/[✗⚠✓]/)
  })

  it('tags a provisional tier with the word the legend explains', () => {
    const legend = render(<HealthLegend />).container
    expect(legend.textContent).toMatch(/provisional/i)
    const list = render(
      <ClubMiniList clubs={CLUBS} clubTo={c => `/club/${c.clubId}`} />
    ).container
    const rows = [...list.querySelectorAll('.mobile-row')]
    expect(rows[2]).toHaveTextContent(/provisional/)
    expect(rows[0]).not.toHaveTextContent(/provisional/)
  })
})
