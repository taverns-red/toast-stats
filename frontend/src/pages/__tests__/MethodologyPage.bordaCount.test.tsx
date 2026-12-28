/* The ranking section must describe the calculation the pipeline runs:
   calculateCategoryRanking in packages/analytics-core/src/rankings/bordaCount.ts
   ranks growth percentages, not club and payment totals. */

import { describe, it, expect } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import MethodologyPage from '../MethodologyPage'

const sectionText = (id = 'borda-count') => {
  const { container } = render(
    <MemoryRouter initialEntries={['/methodology']}>
      <MethodologyPage />
    </MemoryRouter>
  )
  const section = container.querySelector(`#${id}`)
  expect(section).not.toBeNull()
  return (section?.textContent ?? '').replace(/\s+/g, ' ')
}

describe('MethodologyPage — Borda count section', () => {
  it('names the three percentages districts are ranked by', () => {
    const text = sectionText()
    expect(text).toMatch(/paid club growth %/i)
    expect(text).toMatch(/payment growth %/i)
    expect(text).toMatch(/distinguished %/i)
    expect(text).not.toMatch(/total payments/i)
  })

  it('explains ties the way the calculation treats them', () => {
    const text = sectionText()
    expect(text).toMatch(/same percentage share a rank/i)
    expect(text).toMatch(/that category gives no points/i)
  })

  it('says regions do not share a rank when tied', () => {
    expect(sectionText('regions-borda')).toMatch(
      /regions with the same percentage do not share a rank/i
    )
  })

  it('names the same percentages in the glossary entry for the score', () => {
    expect(sectionText('glossary')).toMatch(
      /sum of borda points across paid club growth %, payment growth %, and distinguished %/i
    )
  })

  it('works its example from a made-up field size, with points that add up', () => {
    const text = sectionText()
    expect(text).not.toMatch(/117/)

    const example = text.match(
      /suppose (\d+) districts are ranked\. A district ranked #(\d+), #(\d+) and #(\d+) earns (\d+) \+ (\d+) \+ (\d+) = (\d+) points/i
    )
    expect(example).not.toBeNull()
    const [field, r1, r2, r3, p1, p2, p3, total] = (example ?? [])
      .slice(1)
      .map(Number) as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ]
    expect([p1, p2, p3]).toEqual([r1, r2, r3].map(rank => field - rank + 1))
    expect(total).toBe(p1 + p2 + p3)
  })
})
