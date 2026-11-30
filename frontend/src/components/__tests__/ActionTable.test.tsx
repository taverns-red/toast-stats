/**
 * ActionTable (#1577) — the compact, aligned table the four Area Director
 * Actions sections render into.
 *
 * These assertions are deliberately about the RENDERED DOM, not about the
 * column spec handed in: a component that reordered, flattened or restyled
 * its output would still receive the same props (lesson "a mocked renderer
 * can only prove the input order, not the rendered one"). So every check here
 * reads real `<th>`/`<td>` elements back out of the document.
 */

import React from 'react'
import { describe, expect, it, afterEach } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import '@testing-library/jest-dom'
import { ActionTable, type ActionTableColumn } from '../ActionTable'

interface Row {
  id: string
  club: string
  area: string
  detail: string
}

const rows: Row[] = [
  { id: 'c1', club: 'Alpha Club', area: 'A/01', detail: 'first' },
  { id: 'c2', club: 'Beta Club', area: 'B/02', detail: 'second' },
]

const columns: ActionTableColumn<Row>[] = [
  { key: 'club', header: 'Club', cell: r => r.club },
  { key: 'area', header: 'Area', cell: r => r.area },
  { key: 'detail', header: 'Detail', cell: r => r.detail },
]

const renderTable = () =>
  render(
    <MemoryRouter>
      <ActionTable
        caption="Example clubs"
        columns={columns}
        rows={rows}
        rowKey={r => r.id}
        testId="example-table"
      />
    </MemoryRouter>
  )

describe('ActionTable (#1577)', () => {
  afterEach(() => cleanup())

  it('renders a real table with a caption naming the section', () => {
    renderTable()
    const table = screen.getByTestId('example-table')
    expect(table.tagName).toBe('TABLE')
    const caption = table.querySelector('caption')
    expect(caption).toHaveTextContent('Example clubs')
    // Visually hidden — the section heading already names it on screen.
    expect(caption).toHaveClass('action-table__caption')
  })

  it('exposes every column as a real <th scope="col">, in order', () => {
    renderTable()
    const headers = screen.getAllByRole('columnheader')
    expect(headers.map(h => h.textContent)).toEqual(['Club', 'Area', 'Detail'])
    for (const header of headers) {
      expect(header.tagName).toBe('TH')
      expect(header).toHaveAttribute('scope', 'col')
    }
    // The headers live in a <thead>, not as a styled first body row.
    const table = screen.getByTestId('example-table')
    expect(table.querySelector('thead')).toContainElement(headers[0]!)
  })

  it('renders one body row per item with cells in column order', () => {
    renderTable()
    const table = screen.getByTestId('example-table')
    const bodyRows = within(table.querySelector('tbody')!).getAllByRole('row')
    expect(bodyRows).toHaveLength(2)
    expect(Array.from(bodyRows[0]!.children).map(c => c.textContent)).toEqual([
      'Alpha Club',
      'A/01',
      'first',
    ])
    expect(Array.from(bodyRows[1]!.children).map(c => c.textContent)).toEqual([
      'Beta Club',
      'B/02',
      'second',
    ])
  })

  it('labels every cell with its column header for the <640px card rows', () => {
    // The mobile fallback is the pattern RaceTable established in #1562: the
    // header row is visually hidden and each cell prints `data-label` via a
    // ::before. A cell with no data-label renders an unlabelled value on a
    // phone, so the contract is asserted here rather than trusted to CSS.
    renderTable()
    // The first column is the row header (`th scope="row"`, #2701), the rest
    // are cells; both carry a data-label (the CSS prints it on cells only).
    const cells = Array.from(
      screen.getByTestId('example-table').querySelectorAll('tbody th, tbody td')
    )
    expect(cells).toHaveLength(6)
    expect(cells.map(c => c.getAttribute('data-label'))).toEqual([
      'Club',
      'Area',
      'Detail',
      'Club',
      'Area',
      'Detail',
    ])
  })

  // #3310: the phone card prints the label before the value, so a value that
  // already starts with the column's name would read "Stage Stage 3". Such a
  // cell is marked so the CSS skips its printed label; other cells keep it.
  it('marks a cell whose value already names its column, and only that cell', () => {
    interface StageRow {
      id: string
      name: string
      stage: number | null
    }
    const stageRows: StageRow[] = [
      { id: 's3', name: 'Charter', stage: 3 },
      { id: 'sx', name: 'Odd', stage: null },
    ]
    render(
      <ActionTable
        caption="Stages"
        columns={[
          { key: 'name', header: 'Name', cell: r => r.name },
          {
            key: 'stage',
            header: 'Stage',
            cell: r =>
              r.stage === null ? 'Not recognised' : `Stage ${r.stage}`,
          },
          { key: 'stages', header: 'Stages', cell: () => 'Stage 1' },
        ]}
        rows={stageRows}
        rowKey={r => r.id}
        testId="stage-table"
      />
    )
    const cells = Array.from(
      screen.getByTestId('stage-table').querySelectorAll('tbody td')
    )
    expect(
      cells.map(c => [c.textContent, c.hasAttribute('data-label-in-value')])
    ).toEqual([
      ['Stage 3', true],
      ['Stage 1', false],
      ['Not recognised', false],
      ['Stage 1', false],
    ])
    // The label itself stays on every cell (the contract above).
    expect(cells.map(c => c.getAttribute('data-label'))).toEqual([
      'Stage',
      'Stages',
      'Stage',
      'Stages',
    ])
  })

  it('wraps the table in its own scroll container so the page body never scrolls sideways', () => {
    renderTable()
    const table = screen.getByTestId('example-table')
    expect(table.parentElement).toHaveClass('action-table__scroll')
  })
})
