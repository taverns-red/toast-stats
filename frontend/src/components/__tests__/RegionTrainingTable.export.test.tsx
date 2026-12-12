/**
 * Export CSV on the region Training table (#3568): the file is the table the
 * user is looking at, one row per district in the order the page sorted, with
 * each round's figures as numbers. A round that has not opened has no figure.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { MemoryRouter } from 'react-router-dom'
import { RegionTrainingTable } from '../RegionTrainingTable'
import type { RegionTrainingRow } from '../../utils/regionTraining'
import type { RoundFigures } from '../../utils/officerTraining'

const downloadCSV = vi.fn()

vi.mock('../../utils/csvExport', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/csvExport')>()),
  downloadCSV: (csv: string, filename: string) => downloadCSV(csv, filename),
}))

const fig = (
  pctDcp: number | null,
  pctAllSeven: number | null
): RoundFigures => ({
  clubs: 20,
  atThreshold: 0,
  shortOneToThree: 0,
  atZero: 0,
  pctAtThreshold: pctDcp,
  pctDcp,
  pctAllSeven,
})

const ROWS: RegionTrainingRow[] = [
  { districtId: '2', clubs: 40, rounds: [fig(75.4, 50), null] },
  { districtId: '1', clubs: 52, rounds: [fig(50, 25.6), null] },
]

const METRICS = [
  { metric: 'dcp' as const, label: '4+' },
  { metric: 'allSeven' as const, label: 'All 7' },
]

const renderTable = (
  o: {
    rows?: RegionTrainingRow[]
    asOfDate?: string | undefined
    opens?: (round: 1 | 2) => string | null
  } = {}
) =>
  render(
    <MemoryRouter>
      <RegionTrainingTable
        region="01"
        rows={o.rows ?? ROWS}
        metrics={METRICS}
        opens={o.opens ?? (round => (round === 2 ? 'opens Nov 1' : null))}
        sort={{ field: 'r1-dcp', direction: 'desc' }}
        onSort={() => {}}
        districtHref={id => `/district/${id}/training`}
        asOfDate={'asOfDate' in o ? o.asOfDate : '2026-10-25'}
      />
    </MemoryRouter>
  )

beforeEach(() => downloadCSV.mockClear())
afterEach(() => cleanup())

describe('RegionTrainingTable: Export CSV (#3568)', () => {
  it('offers an Export CSV button', () => {
    renderTable()
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeVisible()
  })

  it('exports one row per district in the table order, figures as numbers', () => {
    renderTable()
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))

    expect(downloadCSV).toHaveBeenCalledTimes(1)
    const [csv, filename] = downloadCSV.mock.calls[0]!
    expect(filename).toBe('region-01-officer-training-2026-10-25.csv')
    expect(csv.split('\n')).toEqual([
      'District,District name,Clubs,Round 1 (Jun–Aug): 4+,Round 1 (Jun–Aug): All 7,"Round 2 (Nov–Feb), opens Nov 1: 4+","Round 2 (Nov–Feb), opens Nov 1: All 7"',
      'D2,District 2,40,75,50,,',
      'D1,District 1,52,50,26,,',
    ])
  })

  it('exports a figure of 0 as 0, an unmeasured district as blank, and a round that has opened', () => {
    renderTable({
      opens: () => null,
      rows: [
        { districtId: '3', clubs: 10, rounds: [fig(0, 0), fig(40.2, 10)] },
        { districtId: '4', clubs: 12, rounds: [null, fig(60, 30)] },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    expect(downloadCSV.mock.calls[0]![0].split('\n')).toEqual([
      'District,District name,Clubs,Round 1 (Jun–Aug): 4+,Round 1 (Jun–Aug): All 7,Round 2 (Nov–Feb): 4+,Round 2 (Nov–Feb): All 7',
      'D3,District 3,10,0,0,40,10',
      'D4,District 4,12,,,60,30',
    ])
  })

  it('leaves the date out of the filename when the data has none', () => {
    renderTable({ asOfDate: undefined })
    fireEvent.click(screen.getByRole('button', { name: /Export CSV/ }))
    expect(downloadCSV.mock.calls[0]![1]).toBe('region-01-officer-training.csv')
  })

  it('disables the button when there are no districts', () => {
    renderTable({ rows: [] })
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeDisabled()
  })
})
