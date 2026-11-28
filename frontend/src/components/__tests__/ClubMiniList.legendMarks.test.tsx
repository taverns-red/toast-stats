/**
 * The phone club list on the Division and Area pages sits under HealthLegend,
 * so every mark the list draws must be one the legend explains, and the other
 * way round (#3309). Marks are the health shapes (`svg[data-marker]`) and the
 * word "provisional".
 */
import type { ReactElement } from 'react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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

/* Line 2 is one nowrap line that ellipsizes (.mobile-row__meta). At 375 px,
   "23 members · Distinguished, provisional" needed 233 px of 216 and lost
   "provisional". The tier part must never shrink; only the count may. */
describe('the provisional tag survives a narrow row (#3309)', () => {
  const css = readFileSync(
    resolve(__dirname, '../../styles/components/mobile-row-list.css'),
    'utf-8'
  ).replace(/\/\*[\s\S]*?\*\//g, '')
  const ruleFor = (el: Element): string => {
    const cls = [...el.classList].find(c =>
      new RegExp(`\\.${c}\\s*\\{`).test(css)
    )
    if (!cls) throw new Error(`no CSS rule for <${el.className}>`)
    const m = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(css)
    return m?.[1] ?? ''
  }

  it('keeps the tier and "provisional" whole and lets the count ellipsize', () => {
    const list = render(
      <ClubMiniList clubs={CLUBS} clubTo={c => `/club/${c.clubId}`} />
    ).container
    const meta = list.querySelectorAll('.mobile-row__meta')[2] as HTMLElement
    const tier = [...meta.querySelectorAll('*')].find(
      el => el.children.length === 0 && /provisional/.test(el.textContent ?? '')
    )
    expect(tier, 'tier text in its own element').toBeDefined()
    expect(ruleFor(tier as Element)).toMatch(/flex:\s*none/)
    const count = [...meta.querySelectorAll('*')].find(
      el => el.children.length === 0 && /members/.test(el.textContent ?? '')
    )
    expect(count, 'member count in its own element').toBeDefined()
    expect(count).not.toBe(tier)
    const countRule = ruleFor(count as Element)
    expect(countRule).toMatch(/min-width:\s*0/)
    expect(countRule).toMatch(/text-overflow:\s*ellipsis/)
  })
})
